import fs from 'node:fs';
import path from 'node:path';
import { overlayInit } from './overlay.mjs';
import { env } from './env.mjs';
import { CELLS } from './media.mjs';

export const STRIP = 16;
export const GAP_MS = 450;
const LEAD_S = 0.3;
// Words that mark a control as a write. Matched against the element's text, value, label, title, id and name.
const WRITE_WORDS = /\b(save|submit|delete|remove|update|confirm|send|post|publish|approve|pay|create|upload|import|archive|finali[sz]e|void|e-?sign)\b/i;

const words = s => String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
const hostOf = u => { try { return new URL(u).host; } catch { return '(bad url)'; } };

// Aborts navigations to hosts outside ALLOWED_HOSTS. A blocked main-frame navigation fails the scene.
async function guardHosts(ctx, allowed, state) {
    await ctx.route(u => /^https?:$/.test(u.protocol) && !allowed(u.hostname), route => {
        const r = route.request();
        if (!r.isNavigationRequest()) return route.continue();
        const main = r.frame() === r.frame().page().mainFrame();
        if (main) state.blocked = hostOf(r.url());
        else console.log(`  blocked a frame on ${hostOf(r.url())} (not in ALLOWED_HOSTS)`);
        return route.abort('blockedbyclient');
    });
}

export async function login(browser, story, { allowed, W, H }) {
    const sf = env('STATE_FILE');
    if (sf) {
        if (!fs.existsSync(sf)) throw new Error(`STATE_FILE ${sf} does not exist`);
        return JSON.parse(fs.readFileSync(sf, 'utf8'));
    }
    if (!story.login || story.login === 'none') return undefined;
    const L = story.login;
    const secrets = (L.steps || []).filter(s => 'fill' in s).map(s => s.value).filter(v => v && v.length >= 3);
    const redact = m => secrets.reduce((acc, s) => acc.split(s).join('***'), String(m));
    const ctx = await browser.newContext({ viewport: { width: W, height: H } });
    const st = {};
    await guardHosts(ctx, allowed, st);
    const page = await ctx.newPage();
    try {
        await page.goto(L.url, { waitUntil: 'domcontentloaded', timeout: 90000 });
        for (const [i, s] of (L.steps || []).entries()) {
            const t = s.timeout || 30000;
            try {
                if (s.goto) await page.goto(s.goto, { waitUntil: 'domcontentloaded', timeout: 90000 });
                if (s.waitFor) await page.locator(s.waitFor).first().waitFor({ state: 'visible', timeout: t });
                if ('fill' in s) await page.locator(s.fill).first().fill(s.value, { timeout: t });
                if (s.click) await page.locator(s.click).first().click({ timeout: t });
                if (s.press) await page.keyboard.press(s.press);
                if (s.pause) await page.waitForTimeout(s.pause);
            } catch (e) {
                throw new Error(`login step ${i + 1} failed: ${redact(e.message).split('\n')[0]}`);
            }
            if (st.blocked) throw new Error(`login was sent to ${st.blocked}, which is not in ALLOWED_HOSTS`);
        }
        try {
            await page.locator(L.success).first().waitFor({ state: 'visible', timeout: L.timeout || 45000 });
        } catch {
            throw new Error(`login did not reach "${L.success}" (page is now ${hostOf(page.url())}${new URL(page.url()).pathname}). Check the login steps or credentials`);
        }
        return await ctx.storageState();
    } finally {
        await ctx.close();
    }
}

// ---------------- step runner (browser scenes and screenshot "prepare") ----------------
function runner(page, { scene, fast, lines, durations, state, t0, said }) {
    const pause = ms => page.waitForTimeout(fast ? Math.min(ms, 400) : ms);
    let speechEnd = 0, seq = 0, cap = null, cur = null, zoomed = false;
    const waitSpeech = async () => { const ms = speechEnd - Date.now(); if (ms > 0) await page.waitForTimeout(ms); };
    const hold = async (min = 0) => {
        const until = Math.max(speechEnd, Date.now() + (fast ? Math.min(min, 400) : min));
        if (until > Date.now()) await page.waitForTimeout(until - Date.now());
    };

    page.on('domcontentloaded', () => {
        const c = cap && cap.until - Date.now() > 300 ? [cap.tag, cap.text, cap.until - Date.now()] : null;
        page.evaluate(([v, c, p]) => {
            window.__demoMark && window.__demoMark(v);
            if (c && window.__demoCaption) window.__demoCaption(...c);
            if (p && window.__demoCur) window.__demoCur(...p);
        }, [seq, c, cur]).catch(() => {});
    });

    const visibleLoc = async (sel, timeout = 20000) => {
        const loc = page.locator(sel).first();
        await loc.waitFor({ state: 'visible', timeout });
        return loc;
    };
    const cursorTo = async (x, y) => {
        cur = [x, y];
        await page.evaluate(([x, y]) => window.__demoCur && window.__demoCur(x, y), [x, y]).catch(() => {});
        await page.mouse.move(x, y, { steps: 25 });
    };
    const moveTo = async sel => {
        const loc = await visibleLoc(sel);
        await loc.scrollIntoViewIfNeeded({ timeout: 15000 });
        const b = await loc.boundingBox();
        if (!b) throw new Error(`"${sel}" has no size on screen`);
        await cursorTo(b.x + b.width / 2, b.y + b.height / 2);
        await pause(550);
        return loc;
    };
    const press = on => page.evaluate(on => window.__demoPress && window.__demoPress(on), on).catch(() => {});
    const guardWrite = async loc => {
        if (scene.readOnly === false) return;
        const { label, info, submits } = await loc.evaluate(e => ({
            label: (e.innerText || e.value || e.getAttribute('aria-label') || e.title || e.id || '').trim(),
            info: [e.innerText, e.value, e.getAttribute('aria-label'), e.title, e.id, e.name].filter(Boolean).join(' '),
            submits: (e.tagName === 'INPUT' || e.tagName === 'BUTTON') && e.type === 'submit' && !!e.form,
        }));
        if (WRITE_WORDS.test(words(info)) || submits) {
            throw new Error(`read-only scene: refusing to click "${label.replace(/\s+/g, ' ').slice(0, 60)}" (looks like a save or submit). If the demo must save, set "readOnly": false on the scene and record on test data only`);
        }
    };
    const click = async sel => {
        const loc = await moveTo(sel);
        await guardWrite(loc);
        await press(true);
        await loc.click({ timeout: 20000 });
        await press(false);
        return loc;
    };
    const tag = async (sel, attr, value, all = true) => {
        await visibleLoc(sel);
        const n = await page.locator(sel).evaluateAll((els, [a, v, all]) => {
            document.querySelectorAll(`[${a}]`).forEach(e => e.removeAttribute(a));
            (all ? els : els.slice(0, 1)).forEach(e => e.setAttribute(a, v));
            return els.length;
        }, [attr, value, all]);
        if (!n) throw new Error(`no element matches "${sel}"`);
    };
    const untag = attr => page.evaluate(a => document.querySelectorAll(`[${a}]`).forEach(e => e.removeAttribute(a)), attr);

    async function say(id) {
        await waitSpeech();
        const l = lines[id];
        const ms = Math.round(durations[id] * 1000 * (fast ? 0.15 : 1));
        seq += 1;
        cap = { tag: l.tag || '', text: l.text, until: Date.now() + ms + 250 };
        await page.evaluate(([v, tag, text, ms]) => { window.__demoMark(v); window.__demoCaption(tag, text, ms); }, [seq, cap.tag, cap.text, ms + 250]);
        said.push({ seq, id, t: (Date.now() - t0) / 1000 });
        speechEnd = Date.now() + ms + GAP_MS;
    }

    async function step(st) {
        if (st.say) await say(st.say);
        if (st.waitFor) await visibleLoc(st.waitFor, st.timeout || 30000);
        if (st.click) await click(st.click);
        if (st.hover) await moveTo(st.hover);
        if ('type' in st) {
            const loc = await click(st.type);
            if (st.clear !== false) {
                await loc.fill('').catch(async () => { await loc.press('ControlOrMeta+a'); await loc.press('Backspace'); });
            }
            await loc.pressSequentially(st.text, { delay: fast ? 15 : (st.delay ?? 140) });
            if (st.enter) await loc.press('Enter');
            await pause(400);
        }
        if (st.highlight) { await tag(st.highlight, 'data-demo-hl', st.color || '#ff2d55'); await page.evaluate(() => window.__demoTrack()); }
        if (st.spotlight) {
            await tag(st.spotlight, 'data-demo-spot', '1');
            await page.evaluate(c => window.__demoSpot(c), { padding: st.padding ?? 12, dim: st.dim ?? 0.6 });
            await pause(450);
        }
        if (st.zoom) {
            if (zoomed) { await page.evaluate(() => window.__demoZoom(1, 400)); await page.waitForTimeout(450); }
            await tag(st.zoom, 'data-demo-zoom', '1', false);
            const ms = st.ms ?? 800;
            const land = await page.evaluate(([s, ms]) => window.__demoZoom(s, ms), [st.scale ?? 1.8, ms]);
            if (land?.skipped) console.log(`  note: "${st.zoom}" already fills the screen, so the zoom was skipped`);
            else {
                await page.waitForTimeout(ms + 150);
                zoomed = true;
                if (land && cur) await cursorTo(land.x, land.y);
            }
        }
        if (st.scroll) await (await visibleLoc(st.scroll)).scrollIntoViewIfNeeded({ timeout: 15000 });
        if (st.pause) await pause(st.pause);
        if ('hold' in st) await hold(st.hold);
        if (st.goto) { await page.goto(st.goto, { waitUntil: 'domcontentloaded', timeout: 90000 }); zoomed = false; await pause(st.waitMs ?? 2000); }
        if (st.eval) await page.evaluate(st.eval);
        if (st.caption) await page.evaluate(c => window.__demoCaption(c.tag || '', c.text, c.ms || 0), st.caption);
        // Clean-up actions run last, so {"hold": 1000, "zoomOut": true} holds first.
        if (st.clearHighlight) await untag('data-demo-hl');
        if (st.clearSpotlight) { await untag('data-demo-spot'); await page.evaluate(() => window.__demoSpot(null)); await pause(350); }
        if (st.zoomOut) {
            const ms = st.ms ?? 700;
            await page.evaluate(ms => window.__demoZoom(1, ms), ms);
            await page.waitForTimeout(ms + 150);
            zoomed = false;
        }
        if (st.hideCaptions) await page.evaluate(() => window.__demoCaption('', ''));
        if (state.blocked) throw new Error(`the page went to ${state.blocked}, which is not in ALLOWED_HOSTS`);
    }

    return { step, hold, caption: (tag, text) => page.evaluate(([t, x]) => window.__demoCaption(t, x, 0), [tag, text]) };
}

async function sceneContext(browser, { scene, W, H, strip, mask, storageState, allowed, video }) {
    const vw = scene.viewport?.width || W, vh = scene.viewport?.height || H;
    const size = { width: vw, height: vh + strip };
    const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 1, storageState, ...(video ? { recordVideo: { dir: video, size } } : {}) });
    await ctx.addInitScript(overlayInit, { ...mask, strip, cells: CELLS, ui: true });
    const state = {};
    await guardHosts(ctx, allowed, state);
    const page = await ctx.newPage();
    page.on('dialog', d => d.dismiss().catch(() => {}));
    return { ctx, page, state };
}

// Records one browser scene to a WebM. Returns { webm, said: [{seq, id, t}], tReady }.
export async function recordBrowserScene(browser, o) {
    const { scene, workDir, label } = o;
    const tmp = fs.mkdtempSync(path.join(workDir, 'rec-'));
    const { ctx, page, state } = await sceneContext(browser, { ...o, strip: STRIP, video: tmp });
    const t0 = Date.now();
    const said = [];
    const r = runner(page, { ...o, state, t0, said });
    let ok = false, tReady = 0;
    try {
        await page.goto(scene.url, { waitUntil: 'domcontentloaded', timeout: 90000 });
        if (state.blocked) throw new Error(`the page went to ${state.blocked}, which is not in ALLOWED_HOSTS`);
        await page.waitForTimeout(o.fast ? 400 : (scene.waitMs ?? 2000));
        tReady = (Date.now() - t0) / 1000;
        for (const [i, st] of scene.steps.entries()) {
            try { await r.step(st); }
            catch (e) { throw new Error(`${label}, step ${i + 1}: ${e.message.split('\n')[0]}`); }
        }
        await r.hold(300);
        ok = true;
    } catch (e) {
        const shot = path.join(o.outDir, `error-${scene.id || 'scene'}.png`);
        await page.screenshot({ path: shot }).catch(() => {});
        e.message += `\n  screenshot (masked): ${shot}`;
        throw e;
    } finally {
        const vid = page.video();
        await ctx.close();
        const src = vid ? await vid.path() : null;
        if (ok && src) fs.renameSync(src, path.join(workDir, 'scene.webm'));
        fs.rmSync(tmp, { recursive: true, force: true });
    }
    return { webm: path.join(workDir, 'scene.webm'), said, tReady };
}

// ---------------- stills: cards and screenshots ----------------
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function cardHtml(scene, caption, W, H) {
    const bullets = scene.bullets || [];
    const li = bullets.map(b => Array.isArray(b)
        ? `<li>${b[0] ? `<span class="tag">${esc(b[0])}</span>` : ''}<span class="tx">${esc(b[1] ?? '')}</span>${b[2] ? `<span class="st ${/pass|ready|done/i.test(b[2]) ? 'ok' : 'wip'}">${esc(b[2])}</span>` : ''}</li>`
        : `<li><span class="tx">${esc(b)}</span></li>`).join('');
    const c = !!scene.compact;
    let img = '';
    if (scene.image) {
        const ext = path.extname(scene.image).slice(1).toLowerCase().replace('jpg', 'jpeg');
        img = `<img src="data:image/${ext === 'svg' ? 'svg+xml' : ext};base64,${fs.readFileSync(scene.image).toString('base64')}">`;
    }
    const body = img && li ? `<div class="two"><ul>${li}</ul><div class="pic">${img}</div></div>`
        : img ? `<div class="pic solo">${img}</div>` : li ? `<ul>${li}</ul>` : '';
    const capHtml = caption ? `<div class="cap">${caption.tag ? `<span class="ctag">${esc(caption.tag)}</span>` : ''}${esc(caption.text)}</div>` : '';
    return `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden}
      body{background:linear-gradient(135deg,#0b2a4a,#0072c6);color:#fff;font-family:"Segoe UI",Arial,sans-serif;display:flex;justify-content:center;align-items:${li || img ? 'flex-start' : 'center'}}
      .w{width:${W - 180}px;${li || img ? `padding-top:${c ? 34 : img ? 44 : 70}px` : 'margin-bottom:80px'}}
      .k{font-size:21px;letter-spacing:.12em;text-transform:uppercase;color:#ffd166;font-weight:700}
      h1{font-size:${c ? 38 : img ? 42 : 50}px;margin:.2em 0 .25em;line-height:1.15} .s{font-size:24px;opacity:.9;margin-bottom:24px}
      ul{list-style:none;padding:0;margin:0;font-size:${c ? 20 : 24}px;line-height:1.35}
      li{margin:${c ? 7 : 12}px 0;padding:${c ? '7px 16px' : '12px 18px'};background:rgba(255,255,255,.09);border-radius:10px;display:flex;gap:16px;align-items:baseline}
      .tag{flex:none;min-width:96px;background:#ffd166;color:#111;font-weight:700;border-radius:6px;padding:0 10px;text-align:center;font-size:${c ? 18 : 20}px}
      .tx{flex:1} .st{flex:none;font-size:${c ? 18 : 21}px;border-radius:6px;padding:0 10px;font-weight:600} .ok{background:#2e7d32} .wip{background:#b26a00}
      .two{display:grid;grid-template-columns:2fr 3fr;gap:32px;align-items:start}
      .pic img{display:block;max-width:100%;max-height:${H - 330}px;border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.35);background:#fff}
      .pic.solo{display:flex;justify-content:center}
      .cap{position:fixed;left:50%;bottom:26px;transform:translateX(-50%);max-width:min(1400px,calc(100vw - 80px));width:max-content;padding:12px 22px;
        border-radius:10px;background:rgba(16,24,40,.92);color:#fff;font:500 21px/1.42 "Segoe UI",Arial,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.35)}
      .ctag{background:#f5b400;color:#111;border-radius:6px;padding:2px 10px;margin-right:14px;font-weight:700;font-size:19px}
    </style></head><body><div class="w">${scene.kicker ? `<div class="k">${esc(scene.kicker)}</div>` : ''}${scene.title ? `<h1>${esc(scene.title)}</h1>` : ''}${scene.sub ? `<div class="s">${esc(scene.sub)}</div>` : ''}${body}</div>${capHtml}</body></html>`;
}

// Turns a scene's lines into still frames: a short lead-in, one frame per line (held for the clip plus a gap),
// then a tail so the scene lasts at least holdMs. Returns { stills, lines: [{id, start, dur}] }.
function timeStills(says, durations, holdMs, fast, shoot) {
    return (async () => {
        const k = fast ? 0.15 : 1;
        const blank = await shoot(null);
        const stills = [{ png: blank, dur: LEAD_S * k }];
        const lines = [];
        let t = LEAD_S * k;
        for (const id of says) {
            const dur = durations[id] * k;
            stills.push({ png: await shoot(id), dur: dur + GAP_MS / 1000 * k });
            lines.push({ id, start: +t.toFixed(3), dur: durations[id] });
            t += dur + GAP_MS / 1000 * k;
        }
        const tail = Math.max(0.2, (holdMs ?? 2500) / 1000 * k - (t - LEAD_S * k));
        stills.push({ png: blank, dur: tail });
        return { stills, lines };
    })();
}

export async function renderCard(page, scene, o) {
    const { W, H, durations, lines, workDir, fast } = o;
    await page.setViewportSize({ width: W, height: H });
    let n = 0;
    const shoot = async id => {
        const png = path.join(workDir, `card-${n++}.png`);
        await page.setContent(cardHtml(scene, id ? { tag: lines[id].tag, text: lines[id].text } : null, W, H), { waitUntil: 'load' });
        await page.screenshot({ path: png });
        return png;
    };
    return timeStills([].concat(scene.say || []), durations, scene.holdMs, fast, shoot);
}

export async function renderScreenshot(browser, scene, o) {
    const { workDir, label, lines } = o;
    const { ctx, page, state } = await sceneContext(browser, { ...o, strip: 0 });
    try {
        const r = runner(page, { ...o, state, t0: Date.now(), said: [] });
        await page.goto(scene.url, { waitUntil: 'domcontentloaded', timeout: 90000 });
        if (state.blocked) throw new Error(`the page went to ${state.blocked}, which is not in ALLOWED_HOSTS`);
        if (scene.waitFor) await page.locator(scene.waitFor).first().waitFor({ state: 'visible', timeout: 30000 });
        await page.waitForTimeout(scene.waitMs ?? 1500);
        for (const [i, st] of (scene.prepare || []).entries()) {
            try { await r.step(st); }
            catch (e) { throw new Error(`${label}, prepare ${i + 1}: ${e.message.split('\n')[0]}`); }
        }
        let n = 0;
        const shoot = async id => {
            await r.caption(id ? lines[id].tag || '' : '', id ? lines[id].text : '');
            await page.waitForTimeout(80);
            const png = path.join(workDir, `shot-${n++}.png`);
            await page.screenshot({ path: png });
            return png;
        };
        return await timeStills([].concat(scene.say || []), o.durations, scene.holdMs, o.fast, shoot);
    } catch (e) {
        const shot = path.join(o.outDir, `error-${scene.id || 'scene'}.png`);
        await page.screenshot({ path: shot }).catch(() => {});
        e.message += `\n  screenshot (masked): ${shot}`;
        throw e;
    } finally {
        await ctx.close();
    }
}

// Contact sheet: one frame per line, 3 x 3 per page, labelled. Rendered with Playwright so no font files are needed.
export async function contactSheets(page, frames, outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    const files = [];
    for (let p = 0; p * 9 < frames.length; p++) {
        const cells = frames.slice(p * 9, p * 9 + 9).map(f => `<figure><img src="data:image/jpeg;base64,${fs.readFileSync(f.jpg).toString('base64')}"><figcaption><b>${esc(f.id)}</b> ${esc(f.at)} ${esc(f.scene || '')}</figcaption></figure>`).join('');
        await page.setViewportSize({ width: 1960, height: Math.ceil(Math.min(9, frames.length - p * 9) / 3) * 394 + 16 });
        await page.setContent(`<!doctype html><style>body{margin:0;padding:8px;background:#222;font:14px Arial;color:#eee;display:grid;grid-template-columns:repeat(3,640px);gap:8px}
          figure{margin:0}img{display:block;width:640px}figcaption{padding:4px 2px}b{color:#ffd166}</style>${cells}`);
        const file = path.join(outDir, `sheet_${String(p + 1).padStart(2, '0')}.png`);
        await page.screenshot({ path: file, fullPage: true });
        files.push(file);
    }
    return files;
}

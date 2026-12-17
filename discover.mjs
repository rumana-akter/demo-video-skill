// Opens a page the way the recorder would (allowed hosts, login, redaction) and saves a masked screenshot plus a
// list of interactive elements with suggested selectors. Credentials stay inside this process.
// Usage: node discover.mjs <url> [--story storyboard.json] [--out discover/<name>] [--full]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, expand, hostAllowList, env } from './lib/env.mjs';
import { loadStory, maskConfig } from './lib/story.mjs';
import { overlayInit } from './lib/overlay.mjs';
import { login } from './lib/record.mjs';

const KIT = path.dirname(fileURLToPath(import.meta.url));
loadEnv([process.cwd(), KIT]);
const argv = process.argv.slice(2);
const opt = k => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const target = argv.find((a, i) => !a.startsWith('--') && !['--story', '--out'].includes(argv[i - 1]));
if (!target) { console.log('Usage: node discover.mjs <url> [--story storyboard.json] [--out dir] [--full]'); process.exit(1); }

const url = expand(target);
let story = { login: 'none', privacy: {} };
if (opt('story')) {
    const r = loadStory(path.resolve(opt('story')));
    if (!r.story) { console.error(r.errors.join('\n')); process.exit(1); }
    story = r.story;
}
const { allowed, list } = hostAllowList();
const host = new URL(url).hostname;
if (!list.length || !allowed(host)) { console.error(`${host} is not in ALLOWED_HOSTS (.env). Add Dev/QA/staging hosts only.`); process.exit(1); }

const mask = maskConfig(story);
const rx = mask.patterns.map(p => new RegExp(p, 'gi'));
const words = mask.text.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
if (words.length) rx.push(new RegExp(words.join('|'), 'gi'));
const redact = s => rx.reduce((acc, r) => acc.replace(r, '[redacted]'), String(s || ''));

const outDir = path.resolve(opt('out') || path.join('discover', host.replace(/[^\w.-]/g, '_')));
fs.mkdirSync(outDir, { recursive: true });
const W = parseInt(env('VIDEO_WIDTH'), 10) || 1600, H = parseInt(env('VIDEO_HEIGHT'), 10) || 900;
const { chromium } = await import('playwright');
const browser = await chromium.launch({ headless: true });
try {
    const storageState = await login(browser, story, { allowed, W, H });
    const ctx = await browser.newContext({ viewport: { width: W, height: H }, storageState });
    await ctx.addInitScript(overlayInit, { ...mask, strip: 0, cells: 16, ui: false });
    await ctx.route(u => /^https?:$/.test(u.protocol) && !allowed(u.hostname), r => (r.request().isNavigationRequest() ? r.abort('blockedbyclient') : r.continue()));
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await page.waitForTimeout(2500);
    const shot = path.join(outDir, 'page.png');
    await page.screenshot({ path: shot, fullPage: argv.includes('--full') });

    const els = [];
    for (const frame of page.frames()) {
        const found = await frame.evaluate(() => {
            const q = 'button,a[href],input,select,textarea,[role=button],[role=tab],[role=link],[role=menuitem],[role=checkbox],[role=combobox],h1,h2,h3,[data-testid]';
            return [...document.querySelectorAll(q)].filter(e => e.checkVisibility ? e.checkVisibility() : e.offsetParent).slice(0, 300).map(e => ({
                tag: e.tagName.toLowerCase(), role: e.getAttribute('role') || '', id: e.id || '', name: e.getAttribute('name') || '',
                testid: e.getAttribute('data-testid') || '', type: e.getAttribute('type') || '', placeholder: e.getAttribute('placeholder') || '',
                label: (e.getAttribute('aria-label') || e.innerText || e.value || '').trim().replace(/\s+/g, ' ').slice(0, 60),
            }));
        }).catch(() => []);
        const where = frame === page.mainFrame() ? '' : `frame ${frame.name() || frame.url().split('?')[0]}`;
        for (const e of found) {
            const label = redact(e.label);
            const selector = e.testid ? `[data-testid="${e.testid}"]` : e.id && /^[A-Za-z][\w-]*$/.test(e.id) ? `#${e.id}`
                : e.name ? `${e.tag}[name="${e.name}"]` : label && !label.includes('[redacted]') && /^(button|a|h[1-3])$/.test(e.tag) ? `${e.tag}:has-text("${label.slice(0, 40).replace(/"/g, '\\"')}")` : '';
            els.push({ frame: where, tag: e.tag, type: e.type, role: e.role, label, placeholder: redact(e.placeholder), selector });
        }
    }
    fs.writeFileSync(path.join(outDir, 'elements.json'), JSON.stringify(els, null, 1));
    console.log(`page: ${new URL(page.url()).pathname}  title: ${redact(await page.title())}`);
    console.log(`screenshot (masked): ${shot}`);
    console.log(`elements: ${path.join(outDir, 'elements.json')} (${els.length}; elements inside frames are marked, the recorder cannot target them)`);
    await ctx.close();
} catch (e) {
    console.error(`FAILED: ${e.message}`);
    process.exitCode = 2;
} finally {
    await browser.close();
}

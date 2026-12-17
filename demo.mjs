// Demo Video Kit: storyboard JSON -> narrated MP4 with subtitles. Run `node demo.mjs --help`.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadEnv, env, hostAllowList } from './lib/env.mjs';
import { loadStory, maskConfig, sceneLabel, sceneSays, needsBrowser } from './lib/story.mjs';
import { FPS, stillSegment, browserSegment, decodeMarkers, frameCount, assemble, writeSrt, writeTalkTrack, grabFrame } from './lib/media.mjs';
import { STRIP, login, recordBrowserScene, renderCard, renderScreenshot, contactSheets } from './lib/record.mjs';

const KIT = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(fs.readFileSync(path.join(KIT, 'package.json'), 'utf8')).version;
const MODELS = { 'kokoro-v1.0.onnx': 325532387, 'voices-v1.0.bin': 28214398 };
const SERVE_PORT = 4791;

const HELP = `Demo Video Kit ${VERSION}

  npm run demo -- <storyboard.json> [options]     make the video
  npm run doctor                                  check Node, Chromium, ffmpeg, Python, voice models

Options
  --out <dir>        output folder (default out/<storyboard name>)
  --name <name>      file name for the outputs (default: storyboard file name)
  --check            validate the storyboard and stop
  --fast             quick silent preview: short waits, no voice, writes <name>-preview.mp4
  --scene <n|id,..>  re-record these scenes even if nothing changed (1-based number or scene id)
  --fresh            ignore every cached scene
  --voice <name>     af_heart (default), af_bella, bf_emma
  --speed <x>        voice speed (default 1.0)
  --serve <dir>      serve <dir> on 127.0.0.1 and use it as \${APP_URL} (for the bundled example app)
  --no-sheets        skip the contact sheets

Only scenes that changed are recorded again; the rest come from <out>/.segments.`;

function parseArgs(argv) {
    const BOOL = new Set(['fast', 'fresh', 'check', 'no-sheets', 'help']);
    const o = { _: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith('--')) { o._.push(a); continue; }
        const [k, v] = a.slice(2).split(/=(.*)/s);
        if (BOOL.has(k)) o[k] = true;
        else o[k] = v ?? argv[++i];
    }
    return o;
}

function findPython() {
    const cands = [env('PYTHON'), path.join(KIT, '.venv', 'Scripts', 'python.exe'), path.join(KIT, '.venv', 'bin', 'python'), 'python3', 'python'];
    for (const c of cands.filter(Boolean)) {
        const r = spawnSync(c, ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)'], { windowsHide: true });
        if (r.status === 0) return c;
    }
    return null;
}

function serve(dir) {
    const root = path.resolve(dir);
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
        '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
    const server = http.createServer((req, res) => {
        let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (p.endsWith('/')) p += 'index.html';
        const file = path.resolve(root, '.' + p);
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
        res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
        fs.createReadStream(file).pipe(res);
    });
    return new Promise((resolve, reject) => {
        server.once('error', e => (e.code === 'EADDRINUSE' ? server.listen(0, '127.0.0.1', () => resolve(server)) : reject(e)));
        server.listen(SERVE_PORT, '127.0.0.1', () => resolve(server));
    });
}

async function doctor(envFiles) {
    const rows = [];
    let bad = 0;
    const ok = (n, d) => rows.push(['OK  ', n, d]);
    const no = (n, d) => { rows.push(['FAIL', n, d]); bad++; };
    const warn = (n, d) => rows.push(['WARN', n, d]);

    const major = +process.versions.node.split('.')[0];
    major >= 18 ? ok('Node.js', process.version) : no('Node.js', `${process.version}; need 18 or newer`);
    try {
        const { chromium } = await import('playwright');
        const exe = chromium.executablePath();
        fs.existsSync(exe) ? ok('Chromium', 'installed') : no('Chromium', 'run: npx playwright install chromium');
    } catch { no('Playwright', 'run: npm install'); }
    for (const t of ['ffmpeg', 'ffprobe']) {
        const r = spawnSync(t, ['-version'], { windowsHide: true });
        r.status === 0 ? ok(t, String(r.stdout).split('\n')[0].split(' ').slice(0, 3).join(' ')) : no(t, 'install from https://ffmpeg.org and add it to PATH');
    }
    const py = findPython();
    if (!py) no('Python', 'install Python 3.10+ or set PYTHON in .env');
    else {
        const r = spawnSync(py, ['-c', 'import kokoro_onnx, soundfile'], { windowsHide: true });
        r.status === 0 ? ok('Python packages', py) : no('Python packages', `${py}: run  ${py} -m pip install -r requirements.txt`);
    }
    const md = env('KOKORO_MODELS') || path.join(KIT, 'models');
    for (const [f, size] of Object.entries(MODELS)) {
        const p = path.join(md, f);
        const s = fs.existsSync(p) ? fs.statSync(p).size : -1;
        s === size ? ok(f, md) : no(f, s < 0 ? 'missing: run  npm run models' : `wrong size (${s}); run  npm run models`);
    }
    envFiles.length ? ok('.env', envFiles.join(', ')) : warn('.env', 'none found (fine for cards-only videos); copy .env.example');
    const hosts = hostAllowList().list;
    hosts.length ? ok('ALLOWED_HOSTS', hosts.join(', ')) : warn('ALLOWED_HOSTS', 'not set; needed before recording an app');
    if (/pw:(api|\*)|^\*$/.test(env('DEBUG'))) warn('DEBUG', 'Playwright API logging prints typed values, passwords included. Unset DEBUG');
    for (const [s, n, d] of rows) console.log(`${s}  ${n.padEnd(18)} ${d}`);
    console.log(bad ? `\n${bad} problem(s) to fix.` : '\nReady.');
    process.exitCode = bad ? 1 : 0;
}

const sha = v => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);
const rel = p => { const r = path.relative(process.cwd(), p); return !r ? '.' : r.startsWith('..') ? p : r; };

async function make(a) {
    const storyPath = path.resolve(a._[0]);
    const extraHosts = [];
    let server = null;
    if (a.serve) {
        server = await serve(a.serve);
        process.env.APP_URL = `http://127.0.0.1:${server.address().port}`;
        extraHosts.push('127.0.0.1');
    }
    let browser = null;
    try {
        const { story, errors, warnings } = loadStory(storyPath, { extraHosts });
        for (const w of warnings) console.log(`warn: ${w}`);
        if (errors.length) {
            console.error(`The storyboard has ${errors.length} problem(s):`);
            for (const e of errors) console.error(`  - ${e}`);
            process.exitCode = 1;
            return;
        }
        console.log(`Storyboard OK: ${story.scenes.length} scenes, ${story.narration.length} narration lines.`);
        if (a.check) return;

        const started = Date.now();
        const fast = !!a.fast;
        const W = parseInt(env('VIDEO_WIDTH'), 10) || 1600, H = parseInt(env('VIDEO_HEIGHT'), 10) || 900;
        const name = a.name || path.basename(storyPath, '.json').replace(/[-_]?storyboard$/i, '') || 'demo';
        const outDir = path.resolve(a.out || path.join('out', name));
        const segDir = path.join(outDir, '.segments', name + (fast ? '-fast' : ''));
        const voiceDir = path.join(outDir, '.voice', name);
        fs.mkdirSync(segDir, { recursive: true });
        const LINES = Object.fromEntries(story.narration.map(l => [l.id, l]));

        // ---- voice ----
        let manifest = {};
        if (!fast) {
            const py = findPython();
            if (!py) throw new Error('Python 3.10+ not found. Run: npm run doctor');
            console.log('Voice:');
            const r = spawnSync(py, [path.join(KIT, 'tts.py'), storyPath, voiceDir, '--voice', a.voice || 'af_heart', '--speed', String(a.speed || 1)], { stdio: 'inherit', windowsHide: true });
            if (r.status !== 0) throw new Error('voice generation failed (see above). Run: npm run doctor');
            manifest = JSON.parse(fs.readFileSync(path.join(voiceDir, 'manifest.json'), 'utf8'));
        }
        const durations = Object.fromEntries(story.narration.map(l => [l.id, fast ? Math.max(1.2, l.text.split(/\s+/).length / 2.6) : manifest[l.id].dur]));

        // ---- plan: reuse every scene whose inputs did not change ----
        const mask = maskConfig(story);
        const { allowed } = hostAllowList(extraHosts);
        const forced = new Set(String(a.scene || '').split(',').map(s => s.trim()).filter(Boolean));
        const plan = story.scenes.map((scene, i) => {
            const ids = sceneSays(scene);
            const key = sha({ v: VERSION, scene, lines: ids.map(id => [id, LINES[id].text, LINES[id].tag || '', manifest[id]?.key || durations[id]]), W, H, mask, fast });
            const base = path.join(segDir, `${String(i + 1).padStart(2, '0')}-${key}`);
            const force = a.fresh || forced.has(String(i + 1)) || (scene.id && forced.has(scene.id));
            return { scene, i, base, label: sceneLabel(scene, i), cached: !force && fs.existsSync(base + '.json') && fs.existsSync(base + '.mp4') };
        });
        for (const f of forced) if (!plan.some(p => String(p.i + 1) === f || p.scene.id === f)) throw new Error(`--scene ${f}: no such scene`);

        const { chromium } = await import('playwright');
        browser = await chromium.launch({ headless: true });
        const stillCtx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
        const stillPage = await stillCtx.newPage();

        let storageState;
        if (plan.some(p => !p.cached && needsBrowser(p.scene))) {
            process.stdout.write('Login: ');
            storageState = await login(browser, story, { allowed, W, H });
            console.log(storageState ? 'done' : 'not needed');
        }

        // ---- record ----
        const segs = [];
        let synced = 0, estimated = [];
        for (const p of plan) {
            const head = `[${p.i + 1}/${plan.length}] ${p.scene.type.padEnd(10)} ${p.label}`;
            if (p.cached) {
                segs.push({ ...JSON.parse(fs.readFileSync(p.base + '.json', 'utf8')), mp4: p.base + '.mp4' });
                console.log(`${head}  (unchanged, reused)`);
                continue;
            }
            const t = Date.now();
            const workDir = p.base + '.work';
            fs.rmSync(workDir, { recursive: true, force: true });
            fs.mkdirSync(workDir, { recursive: true });
            const o = { scene: p.scene, label: p.label, W, H, mask, storageState, allowed, fast, durations, lines: LINES, workDir, outDir };
            const mp4 = p.base + '.mp4';
            let lines, note;
            if (p.scene.type === 'browser') {
                const rec = await recordBrowserScene(browser, o);
                const marks = decodeMarkers(rec.webm, STRIP);
                const lags = rec.said.map(s => (marks.has(s.seq) ? marks.get(s.seq) - s.t : null));
                const known = lags.map((l, i) => [l, i]).filter(([l]) => l != null);
                const filled = lags.map((l, i) => l ?? (known.length ? known.reduce((b, k) => (Math.abs(k[1] - i) < Math.abs(b[1] - i) ? k : b))[0] : 0));
                const trim = Math.max(0, rec.tReady + (known.length ? known[0][0] : 0) - 0.4);
                browserSegment(rec.webm, mp4, { trim, strip: STRIP, W, H });
                lines = rec.said.map((s, i) => ({ id: s.id, start: +(s.t + filled[i] - trim).toFixed(3), dur: durations[s.id], sync: lags[i] != null ? 'marker' : 'estimate' }));
                const miss = lines.filter(l => l.sync === 'estimate').map(l => l.id);
                note = `${lines.length - miss.length}/${lines.length} lines synced by marker`;
                if (miss.length) note += `; estimated: ${miss.join(', ')}`;
            } else {
                const r = p.scene.type === 'card' ? await renderCard(stillPage, p.scene, o) : await renderScreenshot(browser, p.scene, { ...o, storageState });
                stillSegment(r.stills, mp4, W, H);
                lines = r.lines.map(l => ({ ...l, sync: 'exact' }));
                note = `${lines.length} line(s)`;
            }
            const seg = { frames: frameCount(mp4), lines, scene: p.label };
            fs.writeFileSync(p.base + '.json', JSON.stringify(seg, null, 1));
            fs.rmSync(workDir, { recursive: true, force: true });
            segs.push({ ...seg, mp4 });
            console.log(`${head}  ${(seg.frames / FPS).toFixed(1)}s, ${note} (${((Date.now() - t) / 1000).toFixed(0)}s)`);
        }
        for (const s of segs) for (const l of s.lines) l.sync === 'marker' ? synced++ : l.sync === 'estimate' && estimated.push(l.id);

        // Drop segments no scene uses any more.
        const keep = new Set(plan.flatMap(p => [p.base + '.mp4', p.base + '.json']));
        for (const f of fs.readdirSync(segDir)) if (!keep.has(path.join(segDir, f))) fs.rmSync(path.join(segDir, f), { recursive: true, force: true });

        // ---- assemble ----
        const segments = segs.map(s => ({ ...s, lines: s.lines.map(l => ({ ...l, tag: LINES[l.id].tag || '', text: LINES[l.id].text })) }));
        const outBase = path.join(outDir, name);
        const res = assemble({ segments, voiceDir, outBase, silent: fast });
        const out = [['video', `${rel(res.mp4)} (${Math.floor(res.duration / 60)}:${String(Math.round(res.duration % 60)).padStart(2, '0')}, ${W}x${H}${fast ? ', silent preview' : ''})`]];
        if (!fast) {
            writeSrt(outBase + '.srt', res.timeline, res.duration);
            writeTalkTrack(outBase + '-talk-track.md', story, res.timeline, res.duration, path.basename(res.mp4));
            fs.writeFileSync(outBase + '-timeline.json', JSON.stringify({ duration: +res.duration.toFixed(2), lines: res.timeline }, null, 1));
            fs.rmSync(res.wav, { force: true });
            out.push(['subtitles', rel(outBase + '.srt')], ['talk track', rel(outBase + '-talk-track.md')], ['timeline', rel(outBase + '-timeline.json')]);
        }
        if (!a['no-sheets']) {
            const sheetDir = path.join(outDir, 'sheets');
            fs.rmSync(sheetDir, { recursive: true, force: true });
            fs.mkdirSync(path.join(sheetDir, '.frames'), { recursive: true });
            const frames = res.timeline.map((t, i) => {
                const at = Math.min(t.start + 0.8, res.duration - 0.1);
                const jpg = path.join(sheetDir, '.frames', `${String(i + 1).padStart(3, '0')}.jpg`);
                grabFrame(res.mp4, at, jpg);
                return { jpg, id: t.id, at: `${at.toFixed(1)}s`, scene: t.scene };
            });
            const files = frames.length ? await contactSheets(stillPage, frames, sheetDir) : [];
            fs.rmSync(path.join(sheetDir, '.frames'), { recursive: true, force: true });
            out.push(['sheets', `${rel(sheetDir)} (${files.length} page${files.length === 1 ? '' : 's'})`]);
        }
        const exact = segments.reduce((n, s) => n + s.lines.filter(l => l.sync === 'exact').length, 0);
        out.push(['sync', `${exact} exact (cards/screenshots), ${synced} by marker, ${estimated.length} estimated${estimated.length ? ': ' + estimated.join(', ') : ''}`]);
        console.log(`\nDone in ${((Date.now() - started) / 1000).toFixed(0)}s`);
        for (const [k, v] of out) console.log(`  ${k.padEnd(11)}${v}`);
    } finally {
        if (browser) await browser.close();
        if (server) server.close();
    }
}

const a = parseArgs(process.argv.slice(2));
const envFiles = loadEnv([process.cwd(), KIT]);
if (a.help || !a._.length) console.log(HELP);
else if (a._[0] === 'doctor') await doctor(envFiles);
else {
    try { await make(a); }
    catch (e) {
        console.error(`\nFAILED: ${e.message}`);
        console.error('Nothing was assembled. Fix the problem and run again; finished scenes are reused.');
        process.exitCode = 2;
    }
}

// One-time setup for the demo-video skill. Node built-ins only, so it runs before `npm install`.
// Usage: node setup.mjs [--install-ffmpeg] [--here]
// Run from anywhere else (e.g. Downloads), it first installs the skill into ~/.claude/skills/demo-video and continues
// there; --here sets it up in place. Running a newer copy the same way updates the skill and keeps .env and models.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const KIT = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === 'win32';
const args = new Set(process.argv.slice(2));
const sh = (cmd, a, opts = {}) => spawnSync(cmd, a, { cwd: KIT, stdio: 'inherit', shell: WIN && /^(npm|npx)$/.test(cmd), windowsHide: true, ...opts });
const quiet = (cmd, a) => spawnSync(cmd, a, { cwd: KIT, windowsHide: true });
const todo = [];
const step = t => console.log(`\n== ${t}`);

step('Node.js');
const major = +process.versions.node.split('.')[0];
if (major < 18) { console.log(`Node ${process.version} is too old; install Node 18+ from https://nodejs.org`); process.exit(1); }
console.log(`ok ${process.version}`);

const inSkills = path.basename(path.dirname(KIT)) === 'skills' && path.basename(path.dirname(path.dirname(KIT))) === '.claude';
if (!inSkills && !args.has('--here')) {
    const target = path.join(os.homedir(), '.claude', 'skills', 'demo-video');
    step('Install the skill for Claude Code');
    const fresh = !fs.existsSync(target);
    const keep = new Set(['.env', '.venv', 'node_modules', '.cache', 'out', 'discover']);
    fs.cpSync(KIT, target, {
        recursive: true,
        filter: src => {
            const rel = path.relative(KIT, src);
            if (!rel) return true;
            if (keep.has(rel.split(path.sep)[0])) return false;
            return !(/^models[\\/].+\.(onnx|bin|part)$/.test(rel) && fs.existsSync(path.join(target, rel)));
        },
    });
    console.log(`${fresh ? 'installed to' : 'updated'} ${target}`);
    const r = spawnSync(process.execPath, [path.join(target, 'setup.mjs'), ...process.argv.slice(2)], { cwd: target, stdio: 'inherit' });
    if (r.status === 0) console.log('\nThe skill now lives in the folder above. You can delete the folder you unzipped.');
    process.exit(r.status ?? 1);
}

step('ffmpeg');
const FFMPEG = WIN ? ['winget', ['install', '--id', 'Gyan.FFmpeg', '-e', '--accept-source-agreements', '--accept-package-agreements']]
    : process.platform === 'darwin' ? ['brew', ['install', 'ffmpeg']] : ['sudo', ['apt-get', 'install', '-y', 'ffmpeg']];
if (quiet('ffmpeg', ['-version']).status === 0 && quiet('ffprobe', ['-version']).status === 0) console.log('ok');
else if (args.has('--install-ffmpeg')) {
    console.log(`installing: ${FFMPEG[0]} ${FFMPEG[1].join(' ')}`);
    const r = sh(FFMPEG[0], FFMPEG[1]);
    // winget puts its command links here; this process started before they were on PATH.
    if (WIN && process.env.LOCALAPPDATA) process.env.PATH = `${path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links')};${process.env.PATH}`;
    if (r.status !== 0) todo.push(`install ffmpeg yourself: ${FFMPEG[0]} ${FFMPEG[1].join(' ')}`);
    else if (quiet('ffmpeg', ['-version']).status !== 0) todo.push('ffmpeg is installed; open a new terminal so PATH picks it up, then run: npm run doctor');
} else {
    console.log('missing');
    todo.push(`install ffmpeg: ${FFMPEG[0]} ${FFMPEG[1].join(' ')}   (or rerun: node setup.mjs --install-ffmpeg)`);
}

step('Node packages and Chromium');
if (!fs.existsSync(path.join(KIT, 'node_modules', 'playwright'))) {
    if (sh('npm', ['install', '--no-fund', '--no-audit']).status !== 0) { console.log('npm install failed'); process.exit(1); }
} else console.log('packages ok');
if (sh('npx', ['playwright', 'install', 'chromium']).status !== 0) todo.push('run: npx playwright install chromium');

step('Python environment');
const venvPy = path.join(KIT, '.venv', WIN ? 'Scripts/python.exe' : 'bin/python');
if (!fs.existsSync(venvPy)) {
    const cands = [[process.env.PYTHON, []], ['py', ['-3']], ['python3', []], ['python', []]].filter(([c]) => c);
    const base = cands.find(([c, pre]) => quiet(c, [...pre, '-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)']).status === 0);
    if (!base) { console.log('Python 3.10+ not found. Install it from https://python.org, then run this again.'); process.exit(1); }
    console.log(`creating .venv with ${base[0]} ${base[1].join(' ')}`);
    if (sh(base[0], [...base[1], '-m', 'venv', '.venv']).status !== 0) process.exit(1);
}
if (quiet(venvPy, ['-c', 'import kokoro_onnx, soundfile']).status === 0) console.log('packages ok');
else if (sh(venvPy, ['-m', 'pip', 'install', '--disable-pip-version-check', '-r', 'requirements.txt']).status !== 0) {
    todo.push(`pip install failed: ${venvPy} -m pip install -r requirements.txt`);
}

step('Voice models (about 350 MB, checked by SHA-256)');
if (sh(venvPy, ['download_models.py']).status !== 0) todo.push('model download failed: rerun  npm run models');

step('.env');
if (fs.existsSync(path.join(KIT, '.env'))) console.log('exists, left as is');
else { fs.copyFileSync(path.join(KIT, '.env.example'), path.join(KIT, '.env')); console.log('created from .env.example (only needed to record an app)'); }

step('Check');
sh(process.execPath, ['demo.mjs', 'doctor']);
if (todo.length) {
    console.log('\nStill to do:');
    for (const t of todo) console.log(`  - ${t}`);
    process.exit(1);
}
console.log(`\nSetup complete. In Claude Code, say "create a demo video for <ticket>". To try it now: cd "${KIT}" and run  npm run example:cards`);

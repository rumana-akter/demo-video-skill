import fs from 'node:fs';
import path from 'node:path';
import { expandDeep, hostAllowList } from './env.mjs';

export const MAX_LINE_CHARS = 200;

const TOP_KEYS = ['title', 'meta', 'narration', 'scenes', 'login', 'privacy', 'pronounce'];
const LINE_KEYS = ['id', 'text', 'tag', 'speak'];
const SCENE_KEYS = {
    card: ['type', 'id', 'title', 'kicker', 'sub', 'bullets', 'image', 'say', 'holdMs', 'compact'],
    screenshot: ['type', 'id', 'title', 'url', 'waitFor', 'waitMs', 'viewport', 'prepare', 'say', 'holdMs'],
    browser: ['type', 'id', 'title', 'url', 'waitMs', 'viewport', 'readOnly', 'steps'],
};
const STEP_KEYS = ['say', 'waitFor', 'timeout', 'click', 'hover', 'type', 'text', 'delay', 'clear', 'enter',
    'highlight', 'color', 'clearHighlight', 'spotlight', 'padding', 'dim', 'clearSpotlight', 'zoom', 'scale', 'zoomOut', 'ms',
    'scroll', 'pause', 'hold', 'goto', 'waitMs', 'eval', 'caption', 'hideCaptions'];
// Keys that only mean something next to another key.
const STEP_NEEDS = { text: 'type', delay: 'type', clear: 'type', enter: 'type', color: 'highlight', padding: 'spotlight',
    dim: 'spotlight', scale: 'zoom', waitMs: 'goto', timeout: 'waitFor' };
const PREPARE_BANNED = ['say', 'hold', 'caption', 'hideCaptions'];
const LOGIN_KEYS = ['url', 'steps', 'success', 'timeout'];
const LOGIN_STEP_KEYS = ['fill', 'value', 'secret', 'click', 'press', 'waitFor', 'pause', 'goto', 'timeout'];
const PRIVACY_KEYS = ['maskSelectors', 'maskText', 'maskPatterns', 'maskDates'];
const SECRET_VAR = /\$\{[A-Z0-9_]*(PASS|SECRET|TOKEN|KEY)[A-Z0-9_]*\}/i;

// Always redacted: email addresses, US-style phone numbers, SSNs.
export const DEFAULT_PATTERNS = [
    '[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+',
    '(\\+?1[ .-]?)?\\(?\\b\\d{3}\\)?[ .-]\\d{3}[ .-]\\d{4}\\b',
    '\\b\\d{3}-\\d{2}-\\d{4}\\b',
];
export const DATE_PATTERNS = ['\\b\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}\\b', '\\b\\d{4}-\\d{2}-\\d{2}\\b'];

function suggest(key, allowed) {
    const dist = (a, b) => {
        const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
        for (let j = 1; j <= b.length; j++) d[0][j] = j;
        for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
            d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1].toLowerCase() === b[j - 1].toLowerCase() ? 0 : 1));
        return d[a.length][b.length];
    };
    const best = allowed.map(k => [k, dist(key, k)]).sort((a, b) => a[1] - b[1])[0];
    return best && best[1] <= 2 ? ` (did you mean "${best[0]}"?)` : '';
}

export function sceneLabel(scene, i) {
    return `scene ${i + 1}${scene.id ? ` "${scene.id}"` : scene.title ? ` "${scene.title}"` : ''}`;
}

export const sceneSays = scene => (scene.type === 'browser'
    ? (scene.steps || []).map(s => s.say).filter(Boolean)
    : [].concat(scene.say || []));

export const needsBrowser = scene => scene.type === 'browser' || scene.type === 'screenshot';

// Reads and checks a storyboard. Returns { story, errors, warnings, missingVars }. `story.scenes` and `story.login`
// come back with ${VAR} placeholders filled in from the environment; narration text is left as written.
export function loadStory(storyPath, { extraHosts = [] } = {}) {
    const errors = [], warnings = [];
    let raw;
    try { raw = JSON.parse(fs.readFileSync(storyPath, 'utf8')); }
    catch (e) { return { errors: [`Cannot read ${storyPath}: ${e.message}`], warnings }; }
    if (Array.isArray(raw) || !raw || typeof raw !== 'object') return { errors: ['The storyboard must be an object with "narration" and "scenes"'], warnings };

    const unknown = (obj, allowed, where) => {
        for (const k of Object.keys(obj)) if (!allowed.includes(k)) errors.push(`${where}: unknown key "${k}"${suggest(k, allowed)}`);
    };
    unknown(raw, TOP_KEYS, 'storyboard');

    // ---- narration ----
    const narration = Array.isArray(raw.narration) ? raw.narration : [];
    if (!Array.isArray(raw.narration)) errors.push('storyboard: "narration" must be a list of lines');
    const ids = new Map();
    narration.forEach((l, i) => {
        const where = `narration line ${i + 1}${l && l.id ? ` "${l.id}"` : ''}`;
        if (!l || typeof l !== 'object') { errors.push(`${where}: must be an object`); return; }
        unknown(l, LINE_KEYS, where);
        if (!l.id || typeof l.id !== 'string') errors.push(`${where}: "id" is required`);
        else if (!/^[A-Za-z0-9_-]+$/.test(l.id)) errors.push(`${where}: "id" may only use letters, digits, - and _`);
        else if (ids.has(l.id)) errors.push(`${where}: duplicate id (also line ${ids.get(l.id) + 1})`);
        else ids.set(l.id, i);
        if (!l.text || typeof l.text !== 'string') errors.push(`${where}: "text" is required`);
        else if (l.text.length > MAX_LINE_CHARS) errors.push(`${where}: text is ${l.text.length} characters; keep subtitles under ${MAX_LINE_CHARS} (split the line)`);
        if (l.tag && String(l.tag).length > 24) warnings.push(`${where}: tag "${l.tag}" is long for the badge`);
    });

    // ---- privacy ----
    const privacy = raw.privacy || {};
    if (raw.privacy) {
        unknown(privacy, PRIVACY_KEYS, 'privacy');
        for (const k of ['maskSelectors', 'maskText', 'maskPatterns']) if (privacy[k] && !Array.isArray(privacy[k])) errors.push(`privacy.${k} must be a list`);
        for (const p of privacy.maskPatterns || []) { try { new RegExp(p, 'i'); } catch (e) { errors.push(`privacy.maskPatterns: bad pattern ${JSON.stringify(p)}: ${e.message}`); } }
    }

    // ---- scenes ----
    const missing = new Set();
    const scenes = Array.isArray(raw.scenes) ? raw.scenes : [];
    if (!scenes.length) errors.push('storyboard: "scenes" must be a non-empty list');
    const used = new Map();
    const useLine = (id, where) => {
        if (typeof id !== 'string' || !ids.has(id)) { errors.push(`${where}: "say": "${id}" is not a narration id${suggest(String(id), [...ids.keys()])}`); return; }
        used.set(id, (used.get(id) || 0) + 1);
    };
    const sceneIds = new Set();
    const expanded = scenes.map((scene, i) => {
        if (!scene || typeof scene !== 'object') { errors.push(`scene ${i + 1}: must be an object`); return scene; }
        const type = scene.type || (scene.url ? 'browser' : 'card');
        const s = { ...scene, type };
        const where = sceneLabel(s, i);
        if (!SCENE_KEYS[type]) { errors.push(`${where}: unknown type "${type}" (card, screenshot or browser)`); return s; }
        unknown(scene, SCENE_KEYS[type], where);
        if (s.id) { if (sceneIds.has(s.id)) errors.push(`${where}: duplicate scene id`); sceneIds.add(s.id); }
        if (s.viewport && !(s.viewport.width > 0 && s.viewport.height > 0)) errors.push(`${where}: "viewport" needs width and height`);

        if (type === 'card') {
            if (!s.title && !s.image) errors.push(`${where}: a card needs a "title" or an "image"`);
            for (const id of [].concat(s.say || [])) useLine(id, where);
            if (s.image) {
                const img = path.resolve(path.dirname(storyPath), s.image);
                if (!fs.existsSync(img)) errors.push(`${where}: image not found: ${s.image}`);
                else s.image = img;
            }
            return s;
        }

        if (!s.url) errors.push(`${where}: "url" is required (each ${type} scene starts from its own URL)`);
        const checkSteps = (steps, key) => (steps || []).forEach((st, j) => {
            const sw = `${where}, ${key} ${j + 1}`;
            if (!st || typeof st !== 'object') { errors.push(`${sw}: must be an object`); return; }
            unknown(st, [...STEP_KEYS, 'viewport'], sw);
            if ('viewport' in st) errors.push(`${sw}: "viewport" moved to the scene ("viewport": {"width", "height"})`);
            for (const [k, need] of Object.entries(STEP_NEEDS)) if (k in st && !(need in st)) errors.push(`${sw}: "${k}" only works together with "${need}"`);
            if ('ms' in st && !('zoom' in st || 'zoomOut' in st)) errors.push(`${sw}: "ms" only works with "zoom" or "zoomOut"`);
            if (key === 'prepare') for (const k of PREPARE_BANNED) if (k in st) errors.push(`${sw}: "${k}" is not allowed in "prepare" (narrate with the scene's "say")`);
            if (st.say) useLine(st.say, sw);
            if ('type' in st && typeof st.text !== 'string') errors.push(`${sw}: "type" needs a "text" to type`);
            if (typeof st.text === 'string' && SECRET_VAR.test(st.text)) errors.push(`${sw}: do not type secrets on screen (${st.text.match(SECRET_VAR)[0]})`);
            if ('scale' in st && !(st.scale >= 1.1 && st.scale <= 4)) errors.push(`${sw}: "scale" must be between 1.1 and 4`);
            if ('dim' in st && !(st.dim >= 0.2 && st.dim <= 0.9)) errors.push(`${sw}: "dim" must be between 0.2 and 0.9`);
            if (st.eval && s.readOnly !== false) errors.push(`${sw}: "eval" can change data, so it needs "readOnly": false on the scene`);
            if (st.caption && (typeof st.caption !== 'object' || !st.caption.text)) errors.push(`${sw}: "caption" needs {"text": ...}`);
            if (st.caption && st.caption.text && st.caption.text.length > MAX_LINE_CHARS) errors.push(`${sw}: caption text is over ${MAX_LINE_CHARS} characters`);
        });
        if (type === 'browser') {
            if (!Array.isArray(s.steps) || !s.steps.length) errors.push(`${where}: "steps" must be a non-empty list`);
            checkSteps(s.steps, 'step');
        } else {
            checkSteps(s.prepare, 'prepare');
            for (const id of [].concat(s.say || [])) useLine(id, where);
        }
        return expandDeep(s, missing);
    });

    for (const id of ids.keys()) if (!used.has(id)) warnings.push(`narration "${id}" is never said`);
    for (const [id, n] of used) if (n > 1) warnings.push(`narration "${id}" is said ${n} times`);

    // ---- login ----
    const browserScenes = expanded.filter(s => s && needsBrowser(s));
    let login = raw.login;
    if (login && login !== 'none') {
        if (typeof login !== 'object') errors.push('login: must be an object or "none"');
        else {
            unknown(login, LOGIN_KEYS, 'login');
            if (!login.url) errors.push('login: "url" is required');
            if (!login.success) errors.push('login: "success" is required (a selector that only shows after a good login)');
            (login.steps || []).forEach((st, j) => {
                const lw = `login step ${j + 1}`;
                unknown(st, LOGIN_STEP_KEYS, lw);
                if ('fill' in st && typeof st.value !== 'string') errors.push(`${lw}: "fill" needs a "value"`);
                const looksSecret = st.secret || /pass/i.test(st.fill || '');
                if ('fill' in st && looksSecret && !/\$\{[A-Za-z0-9_]+\}/.test(st.value || '')) errors.push(`${lw}: secrets must come from .env, e.g. "value": "\${APP_PASSWORD}"`);
            });
            login = expandDeep(login, missing);
        }
    } else if (browserScenes.length && login !== 'none' && !process.env.STATE_FILE) {
        errors.push('login: the storyboard records the app but has no "login" block. Add one (see README), set "login": "none" for an app without login, or set STATE_FILE');
    }

    // ---- hosts ----
    if (browserScenes.length) {
        const { list, allowed } = hostAllowList(extraHosts);
        if (!list.length) errors.push('ALLOWED_HOSTS is not set. Add the Dev/QA/staging hosts (and login/SSO hosts) the kit may open to .env. Never add a production host');
        const urls = [];
        if (login && typeof login === 'object') urls.push(['login.url', login.url], ...(login.steps || []).filter(st => st.goto).map((st, j) => [`login step ${j + 1} goto`, st.goto]));
        expanded.forEach((s, i) => {
            if (!s || !needsBrowser(s)) return;
            urls.push([sceneLabel(s, i), s.url]);
            for (const st of [...(s.steps || []), ...(s.prepare || [])]) if (st && st.goto) urls.push([`${sceneLabel(s, i)} goto`, st.goto]);
        });
        for (const [where, u] of urls) {
            if (!u) continue;
            let parsed;
            try { parsed = new URL(u); } catch { errors.push(`${where}: not a full URL after filling placeholders: ${JSON.stringify(u)}`); continue; }
            if (!/^https?:$/.test(parsed.protocol)) errors.push(`${where}: only http(s) URLs can be recorded`);
            else if (list.length && !allowed(parsed.hostname)) errors.push(`${where}: host ${parsed.hostname} is not in ALLOWED_HOSTS`);
        }
    }

    if (missing.size) errors.push(`These placeholders are empty or not set in .env: ${[...missing].map(k => '${' + k + '}').join(', ')}`);

    const story = { ...raw, narration, scenes: expanded, login, privacy };
    return { story, errors, warnings };
}

// Patterns, literal values and selectors the overlay redacts.
export function maskConfig(story) {
    const p = story.privacy || {};
    const text = [process.env.APP_USERNAME, ...(process.env.MASK_TEXT || '').split(','), ...(p.maskText || [])]
        .map(t => (t || '').trim()).filter(t => t.length >= 2);
    return {
        patterns: [...DEFAULT_PATTERNS, ...(p.maskDates ? DATE_PATTERNS : []), ...(p.maskPatterns || [])],
        text,
        selectors: p.maskSelectors || [],
    };
}

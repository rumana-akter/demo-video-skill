import fs from 'node:fs';
import path from 'node:path';

// KEY=value per line. Unquoted values end at " #" (an inline comment); quoted values keep everything inside the quotes.
export function parseEnv(text) {
    const out = {};
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.replace(/^\s*export\s+/, '');
        if (/^\s*(#|$)/.test(line)) continue;
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/);
        if (!m) continue;
        let v = m[2].trim();
        if (v[0] === '"' || v[0] === "'") {
            const end = v.indexOf(v[0], 1);
            v = end > 0 ? v.slice(1, end) : v.slice(1);
        } else {
            v = (' ' + v).replace(/\s#.*$/, '').trim();
        }
        out[m[1]] = v;
    }
    return out;
}

// Earlier directories win; real environment variables win over every .env file.
export function loadEnv(dirs) {
    const loaded = [];
    for (const d of dirs) {
        const p = path.resolve(d, '.env');
        if (!fs.existsSync(p) || loaded.includes(p)) continue;
        for (const [k, v] of Object.entries(parseEnv(fs.readFileSync(p, 'utf8')))) {
            if (process.env[k] === undefined || process.env[k] === '') process.env[k] = v;
        }
        loaded.push(p);
    }
    return loaded;
}

export const env = k => (process.env[k] || '').trim();

export function expand(str, missing) {
    return String(str).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, k) => {
        const v = env(k);
        if (!v) missing?.add(k);
        return v;
    });
}

export function expandDeep(value, missing) {
    if (typeof value === 'string') return expand(value, missing);
    if (Array.isArray(value)) return value.map(v => expandDeep(v, missing));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandDeep(v, missing)]));
    return value;
}

// ALLOWED_HOSTS: comma-separated host names; "*.example.com" matches any subdomain. Ports are ignored.
export function hostAllowList(extra = []) {
    const list = [...env('ALLOWED_HOSTS').split(','), ...extra].map(h => h.trim().toLowerCase().replace(/:\d+$/, '')).filter(Boolean);
    const allowed = host => {
        host = String(host).toLowerCase();
        return list.some(p => p.startsWith('*.') ? host.endsWith(p.slice(1)) && host.length > p.length - 1 : host === p);
    };
    return { list, allowed };
}

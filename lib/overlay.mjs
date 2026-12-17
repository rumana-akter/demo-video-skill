// Injected into every frame with context.addInitScript(overlayInit, cfg). Must stay self-contained.
// cfg: { patterns: [regex source], text: [literal], selectors: [css], strip: px (0 = no sync strip), cells, ui: bool }
export function overlayInit(cfg) {
    if (window.__demoOverlay) return;
    window.__demoOverlay = true;
    const top = window === window.top;
    const ui = top && cfg.ui;
    const S = ui ? cfg.strip : 0;

    // ---------- privacy: solid boxes over anything that matches ----------
    const rx = [];
    for (const p of cfg.patterns || []) { try { rx.push(new RegExp(p, 'gi')); } catch { /* validated in node */ } }
    const words = (cfg.text || []).map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (words.length) rx.push(new RegExp(words.join('|'), 'gi'));
    const sel = (cfg.selectors || []).join(',');
    const SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, HEAD: 1, TITLE: 1 };
    const matches = s => { for (const r of rx) { r.lastIndex = 0; if (r.test(s)) return true; } return false; };

    let host = null, sh = null, maskLayer = null;
    const observed = new WeakSet();
    let mo = null;

    function scan() {
        if (!maskLayer) return;
        const W = innerWidth, H = innerHeight;
        const boxes = [];
        const clips = new Map();
        const clipOf = el => {
            if (!el || el === document.documentElement || el === document.body) return [0, 0, W, H];
            if (clips.has(el)) return clips.get(el);
            const cs = getComputedStyle(el);
            let c = cs.position === 'fixed' ? [0, 0, W, H] : clipOf(el.parentElement || (el.getRootNode && el.getRootNode().host));
            if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
                const r = el.getBoundingClientRect();
                c = [Math.max(c[0], r.left), Math.max(c[1], r.top), Math.min(c[2], r.right), Math.min(c[3], r.bottom)];
            }
            clips.set(el, c);
            return c;
        };
        const visible = el => !el.checkVisibility || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true });
        const add = (r, el) => {
            const c = clipOf(el);
            const l = Math.max(r.left - 2, c[0]), t = Math.max(r.top - 2, c[1]), rr = Math.min(r.right + 2, c[2]), b = Math.min(r.bottom + 2, c[3]);
            if (rr - l > 1 && b - t > 1) boxes.push([l, t, rr - l, b - t]);
        };
        const walk = rootNode => {
            if (rootNode !== document && !observed.has(rootNode) && mo) { mo.observe(rootNode, MO_OPTS); observed.add(rootNode); }
            if (sel) for (const el of rootNode.querySelectorAll(sel)) if (visible(el)) add(el.getBoundingClientRect(), el);
            const w = document.createTreeWalker(rootNode, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
                acceptNode: n => (n === host || SKIP[n.nodeName] ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
            });
            for (let n = w.nextNode(); n; n = w.nextNode()) {
                if (n.nodeType === 1) {
                    if (n.shadowRoot) walk(n.shadowRoot);
                    const t = n.getAttribute('title');
                    if (t && matches(t)) n.setAttribute('title', '');
                    if (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT') {
                        const v = n.tagName === 'SELECT' ? Array.from(n.selectedOptions || []).map(o => o.text).join(' ') : n.value;
                        if (v && matches(v) && visible(n)) add(n.getBoundingClientRect(), n);
                    }
                    continue;
                }
                const v = n.nodeValue;
                if (!v || v.length < 2 || !n.parentElement) continue;
                for (const r of rx) {
                    r.lastIndex = 0;
                    let m;
                    while ((m = r.exec(v))) {
                        if (!m[0]) { r.lastIndex++; continue; }
                        if (!visible(n.parentElement)) break;
                        const range = document.createRange();
                        range.setStart(n, m.index);
                        range.setEnd(n, m.index + m[0].length);
                        for (const cr of range.getClientRects()) add(cr, n.parentElement);
                    }
                }
            }
        };
        walk(document);
        const kids = maskLayer.children;
        for (let i = 0; i < boxes.length; i++) {
            let d = kids[i];
            if (!d) { d = document.createElement('div'); d.className = 'mask'; maskLayer.appendChild(d); }
            const [l, t, w, h] = boxes[i];
            d.style.cssText = `left:${l}px;top:${t}px;width:${w}px;height:${h}px;display:block`;
        }
        for (let i = boxes.length; i < kids.length; i++) kids[i].style.display = 'none';
    }

    let pending = false;
    const scanNow = () => { pending = false; try { scan(); } catch { /* keep the page usable */ } };
    const later = () => { if (!pending) { pending = true; requestAnimationFrame(scanNow); } };
    const MO_OPTS = { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['value', 'title', 'class', 'style', 'hidden', 'open'] };

    // ---------- demo UI (top frame): caption, cursor, highlights, spotlight, sync strip ----------
    let cap, cur, hlLayer, spot, cells = [];
    const CSS = `
      .mask{position:fixed;background:#3a4150;border-radius:3px}
      #cap{position:fixed;left:50%;bottom:${26 + S}px;transform:translateX(-50%);max-width:min(1400px,calc(100vw - 80px));width:max-content;
        padding:12px 22px;border-radius:10px;background:rgba(16,24,40,.92);color:#fff;font:500 21px/1.42 "Segoe UI",Arial,sans-serif;
        box-shadow:0 6px 24px rgba(0,0,0,.35);text-align:left;display:none}
      #cap .tag{background:#f5b400;color:#111;border-radius:6px;padding:2px 10px;margin-right:14px;font-weight:700;font-size:19px}
      #cur{position:fixed;width:22px;height:22px;border-radius:50%;background:rgba(255,196,0,.55);border:2px solid #c98a00;left:-50px;top:-50px;
        transform:translate(-50%,-50%);transition:width .12s,height .12s,left .5s ease,top .5s ease}
      .hl{position:fixed;box-sizing:border-box;border:4px solid #ff2d55;border-radius:8px}
      #spot{position:fixed;border-radius:12px;opacity:0;outline:3px solid rgba(255,209,102,.95);outline-offset:0;
        transition:opacity .35s ease,left .3s ease,top .3s ease,width .3s ease,height .3s ease}
      #strip{position:fixed;left:0;right:0;bottom:0;height:${S}px;display:${S ? 'flex' : 'none'};background:#000}
      #strip i{flex:1 1 0;display:block}`;

    function build() {
        if (host || !document.documentElement) return;
        host = document.createElement('demo-overlay');
        host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;visibility:visible;display:block';
        sh = host.attachShadow({ mode: 'closed' });
        sh.innerHTML = `<style>${CSS}</style><div id="m"></div><div id="h"></div><div id="spot"></div><div id="cap"></div><div id="cur"></div><div id="strip"></div>`;
        maskLayer = sh.getElementById('m');
        if (ui) {
            cap = sh.getElementById('cap'); cur = sh.getElementById('cur'); hlLayer = sh.getElementById('h'); spot = sh.getElementById('spot');
            const strip = sh.getElementById('strip');
            for (let i = 0; i < cfg.cells; i++) { const c = document.createElement('i'); strip.appendChild(c); cells.push(c); }
            mark(0);
        }
        document.documentElement.appendChild(host);
    }

    // Sync strip: [white, black, 12 bits of the line number, white, black]. Decoded by lib/media.mjs.
    function mark(v) {
        const bits = cfg.cells - 4;
        cells.forEach((c, i) => {
            let on;
            if (i === 0 || i === cfg.cells - 2) on = true;
            else if (i === 1 || i === cfg.cells - 1) on = false;
            else on = ((v >> (bits - 1 - (i - 2))) & 1) === 1;
            c.style.background = on ? '#fff' : '#000';
        });
    }

    let raf = 0, spotCfg = null;
    function track() {
        raf = 0;
        const hls = document.querySelectorAll('[data-demo-hl]');
        const kids = hlLayer.children;
        let i = 0;
        for (const el of hls) {
            const r = el.getBoundingClientRect();
            if (!r.width && !r.height) continue;
            let d = kids[i];
            if (!d) { d = document.createElement('div'); d.className = 'hl'; hlLayer.appendChild(d); }
            d.style.cssText = `display:block;left:${r.left - 6}px;top:${r.top - 6}px;width:${r.width + 12}px;height:${r.height + 12}px;border-color:${el.getAttribute('data-demo-hl') || '#ff2d55'}`;
            i++;
        }
        for (let k = i; k < kids.length; k++) kids[k].style.display = 'none';
        const sp = spotCfg ? document.querySelectorAll('[data-demo-spot]') : [];
        if (sp.length) {
            let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
            for (const el of sp) { const x = el.getBoundingClientRect(); l = Math.min(l, x.left); t = Math.min(t, x.top); r = Math.max(r, x.right); b = Math.max(b, x.bottom); }
            const p = spotCfg.padding;
            Object.assign(spot.style, { left: l - p + 'px', top: t - p + 'px', width: r - l + 2 * p + 'px', height: b - t + 2 * p + 'px',
                boxShadow: `0 0 0 200vmax rgba(8,12,20,${spotCfg.dim})`, opacity: '1' });
        } else spot.style.opacity = '0';
        if (i || sp.length) raf = requestAnimationFrame(track);
    }

    if (ui) {
        window.__demoMark = v => mark(v);
        window.__demoCaption = (tag, text, ms) => {
            clearTimeout(window.__demoCapT);
            cap.textContent = '';
            if (!text) { cap.style.display = 'none'; return; }
            if (tag) { const t = document.createElement('span'); t.className = 'tag'; t.textContent = tag; cap.appendChild(t); }
            cap.appendChild(document.createTextNode(text));
            cap.style.display = 'block';
            if (ms) window.__demoCapT = setTimeout(() => { cap.style.display = 'none'; }, ms);
        };
        window.__demoCur = (x, y) => { cur.style.left = x + 'px'; cur.style.top = y + 'px'; };
        window.__demoPress = on => { cur.style.width = cur.style.height = on ? '34px' : '22px'; };
        window.__demoTrack = () => { if (!raf) raf = requestAnimationFrame(track); };
        window.__demoSpot = c => { spotCfg = c; if (!c) spot.style.opacity = '0'; window.__demoTrack(); };
        // Zoom scales <body> (the overlay lives outside it, so captions and the strip stay put). It is animated frame by
        // frame here, not with a CSS transition, so the redaction boxes are recomputed in the same frame as the content.
        let zs = { s: 1, tx: 0, ty: 0 }, zAnim = 0;
        const zoomTo = (to, ms) => {
            const b = document.body, from = { ...zs }, t0 = performance.now();
            const ease = p => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);
            cancelAnimationFrame(zAnim);
            b.style.transition = 'none';
            b.style.transformOrigin = '0 0';
            const frame = now => {
                const p = ms > 0 ? Math.min(1, (now - t0) / ms) : 1, e = ease(p);
                zs = { s: from.s + (to.s - from.s) * e, tx: from.tx + (to.tx - from.tx) * e, ty: from.ty + (to.ty - from.ty) * e };
                b.style.transform = p === 1 && to.s === 1 ? '' : `translate(${zs.tx}px, ${zs.ty}px) scale(${zs.s})`;
                scanNow();
                if (raf) { cancelAnimationFrame(raf); track(); }
                if (p < 1) zAnim = requestAnimationFrame(frame);
            };
            zAnim = requestAnimationFrame(frame);
        };
        window.__demoZoom = (scale, ms) => {
            const b = document.body;
            if (!b) return null;
            if (scale <= 1) { zoomTo({ s: 1, tx: 0, ty: 0 }, ms); return null; }
            const el = document.querySelector('[data-demo-zoom]');
            if (!el) return null;
            const W = innerWidth, H = innerHeight - S;
            const r = el.getBoundingClientRect();
            // Never zoom so far that the target no longer fits.
            scale = Math.min(scale, (W * 0.94) / r.width, (H * 0.94) / r.height);
            if (scale < 1.05) return { skipped: true };
            const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
            const hw = W / (2 * scale), hh = H / (2 * scale);
            const zx = Math.min(Math.max(cx, hw), W - hw), zy = Math.min(Math.max(cy, hh), H - hh);
            const br = b.getBoundingClientRect();
            zoomTo({ s: scale, tx: W / 2 - br.left - scale * (zx - br.left), ty: H / 2 - br.top - scale * (zy - br.top) }, ms);
            return { x: W / 2 + scale * (cx - zx), y: H / 2 + scale * (cy - zy), scale };
        };
    }

    // ---------- start: hide the page until the first scan so nothing paints unmasked ----------
    let hide = null;
    function start() {
        build();
        hide = document.createElement('style');
        hide.textContent = 'html{visibility:hidden !important}';
        document.documentElement.insertBefore(hide, document.documentElement.firstChild);
        mo = new MutationObserver(muts => {
            if (host && !host.isConnected) document.documentElement.appendChild(host);
            for (const m of muts) if (m.type !== 'attributes') { scanNow(); return; }
            later();
        });
        mo.observe(document.documentElement, MO_OPTS);
        const reveal = () => { scanNow(); if (hide) { hide.remove(); hide = null; } };
        document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', reveal, { once: true }) : reveal();
        setTimeout(reveal, 4000);
        addEventListener('scroll', scanNow, { capture: true, passive: true });
        addEventListener('input', scanNow, true);
        addEventListener('change', scanNow, true);
        addEventListener('resize', later);
        setInterval(later, 200);
        // CSS animations and transitions move content without DOM mutations: re-mask every frame while one runs.
        const anim = () => {
            try { if (document.getAnimations().some(a => a.playState === 'running')) scanNow(); } catch { /* old browsers */ }
            requestAnimationFrame(anim);
        };
        requestAnimationFrame(anim);
    }
    if (document.documentElement) start();
    else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); start(); } }).observe(document, { childList: true });
}

'use strict';
/**
 * pages.js - what the Fault Scanner's own pages look like (kit/look.js: open rows, a blade of light, no boxes). Each is a
 * pure draw(cv, G, v, act): v what to show, act what its buttons and rows run. The top right corner stays free: the HMI
 * has the time and its status icons there. The colours of the blade and the buttons are the theme's; red is a fault that
 * is there now, orange a stored one, green all right, in every theme.
 */
const L = require('./kit/look');
const { RED, DIM, SOFT, GREEN, ORANGE, WHITE, white, hair, glow, fill } = L;

const X0 = 40, X1 = 1560, WW = X1 - X0;
const TOP = 130, ROW = 47;               // the lists: the first row's top, a row
const UROW = 52, UCOLS = 5;              // control units: a row, side by side
const lit = { lit: true };

const T = (cv, s, x, y, size, colour, o) => L.text(cv, s, x, y, size, colour, Object.assign({}, lit, o));
const btn = (cv, G, x, y, w, label, run, key, o) => L.button(cv, G, x, y, w, (o && o.h) || 48, label, run, key, o);

/** s cut with "…" to max px at that size; kept, a list draws the same ones again and again while it scrolls */
const cuts = new Map();
function cut(cv, s, size, max, bold) {
    s = String(s);
    const key = size + '|' + Math.round(max) + '|' + (bold ? 1 : 0) + '|' + s;
    let out = cuts.get(key);
    if (out !== undefined) return out;
    const q = { font: bold ? 'bold' : 'label', literal: true }, w = (x) => cv.textWidth(x, size, q);
    out = s;
    if (w(s) > max) {
        let a = 0, b = s.length;
        while (a < b) { const m = (a + b + 1) >> 1; if (w(s.slice(0, m).trim() + '…') <= max) a = m; else b = m - 1; }
        out = s.slice(0, a).trim() + '…';
    }
    if (cuts.size > 600) cuts.clear();
    cuts.set(key, out);
    return out;
}
/** s over at most n lines of max px, the last one cut */
function wrap(cv, s, size, max, n, bold) {
    const q = { font: bold ? 'bold' : 'label', literal: true }, words = String(s).split(' '), out = [];
    let line = '';
    while (words.length && out.length < n - 1) {
        const next = line ? line + ' ' + words[0] : words[0];
        if (line && cv.textWidth(next, size, q) > max) { out.push(line); line = ''; } else { line = next; words.shift(); }
    }
    const rest = [line].concat(words).filter(Boolean).join(' ');
    if (rest) out.push(cut(cv, rest, size, max, bold));
    return out;
}

/** the row's place inside the list's window: [y, h], or null where too little of it shows */
function inside(y, h, win) { const a = Math.max(y, win[0]), b = Math.min(y + h, win[1]); return b - a >= 20 ? [a, b - a] : null; }
/**
 * A list from y TOP: draw(sy, window) draws it moved up by sy. s = { y (where it is), max, bottom, on } or null (a page
 * of its own: nothing scrolls); s.glide: still on its way there.
 */
function list(cv, G, s, height, draw) {
    if (!s || !s.on) { draw(0, [0, 2000]); return; }
    s.max = Math.max(0, height - (s.bottom - TOP));
    s.y = G.clamp(s.y, 0, s.max);
    let sy = G.smooth('dtcScroll:' + s.key, s.y, 22);
    if (Math.abs(sy - s.y) < 0.3) sy = s.y;             // (there, as far as the eye can tell)
    s.glide = sy !== s.y;
    cv.clip(0, TOP - 2, L.W, s.bottom - TOP + 4);
    draw(sy, [TOP, s.bottom]);
    cv.noclip();
    if (!s.max) return;
    const vis = s.bottom - TOP - 8, h = Math.max(40, vis * vis / (vis + s.max)), bar = { x: X1 - 5, y: TOP + 4 + (vis - h) * sy / s.max, w: 5, h };
    cv.roundRect(bar.x, TOP + 4, bar.w, vis, 2, white(0.1)); cv.roundRect(bar.x, bar.y, bar.w, bar.h, 2, white(0.4));
    // the controller: the page's buttons first, then the list
    cv.scroll = { y: TOP, bar };
}

/** the page's head: a title, then small words after it, or the message; buttons right-aligned */
function head(cv, G, title, words, msg, buttons, line) {
    let x = X1;
    if (cv.own) (buttons || []).slice().reverse().forEach((b) => { x -= b.w; btn(cv, G, x, 66, b.w, b.label, b.run, b.key, b); x -= 12; });
    let at = X0 + T(cv, title, X0, 108, 50, WHITE, { bold: true, max: Math.min(620, x - X0) }) + 24;
    const at0 = at;
    if (msg && msg.text) {
        const ls = wrap(cv, msg.text, 22, x - at - 24, 2);
        ls.forEach((l, i) => T(cv, l, at, (ls.length > 1 ? 88 : 105) + i * 26, 22, msg.bad ? ORANGE : SOFT));
        return;
    }
    words.filter(Boolean).forEach(([s, c]) => { const w = cv.textWidth(s, 25, { font: 'label', literal: true }); if (at + w < x - 12) { T(cv, s, at, line ? 90 : 107, 25, c); at += w + 22; } });
    if (line) T(cv, line, at0, 117, 20, DIM, { max: x - at0 - 12 });
}

/** the faults. v.rows: { key, sev, word, code, unit, text, mark ('new' | 'back'), run }; v.sel the row lit */
function faults(cv, G, v, act) {
    head(cv, G, v.title, [v.active ? [fill('{n} active', { n: v.active }), RED] : null, v.back ? [fill('{n} came back', { n: v.back }), RED] : null, v.fresh ? [fill('{n} new', { n: v.fresh }), ORANGE] : null,
        v.gone ? [fill('{n} gone', { n: v.gone }), GREEN] : null, v.info ? [fill('{n} info', { n: v.info }), DIM] : null], v.msg, [
        { w: 180, label: 'Scan again', run: act.scan, key: 'scan' }, { w: 170, label: 'Clear all', run: act.ask, key: 'clear' },
        v.only ? { w: 202, label: 'All units', run: act.all, key: 'all' } : { w: 202, label: 'Send to phone', run: act.phone, key: 'phone' }], v.line);
    const w = WW - 20, C = { now: RED, old: ORANGE, past: DIM }, name = { new: ['New', ORANGE], back: ['Came back', RED] };
    list(cv, G, v.scroll, v.rows.length * ROW, (sy, win) => v.rows.forEach((f, i) => {
        const y = TOP + i * ROW - sy, cy = y + ROW / 2, on = i === v.sel, c = C[f.sev];
        if (y + ROW < win[0] || y >= win[1]) return;
        if (on) L.blade(cv, X0, y + 2, w, ROW - 4); else if (i && i - 1 !== v.sel) hair(cv, X0 + 22, y, w - 40, 0.2);
        if (!on && f.sev !== 'past') glow(cv, X0 + 28, cy, 20, c, 0.4);
        cv.circle(X0 + 28, cy, 6, on ? WHITE : c);
        L.text(cv, f.word, X0 + 52, cy + 9, 25, on ? WHITE : c, { bold: true, max: 112 });
        T(cv, f.code, X0 + 172, cy + 9, 27, on ? WHITE : white(0.92), { bold: true });
        T(cv, cut(cv, f.unit, 26, 204), X0 + 306, cy + 9, 26, on ? WHITE : SOFT);
        const m = name[f.mark], mw = m ? L.text(cv, m[0], X0 + w - 16, cy + 9, 23, on ? WHITE : m[1], { bold: true, align: 'right', max: 180 }) + 24 : 0;
        T(cv, cut(cv, f.text, 25, w - 540 - mw), X0 + 524, cy + 9, 25, on ? white(0.95) : SOFT);
        const at = cv.own && f.run && inside(y + 1, ROW - 2, win);
        if (at) cv.target(X0, at[0], w, at[1], f.run, f.key, 0, 'line');
    }));
}

/** one bar for each control unit, over the width: n of total have answered */
function strip(cv, y, h, n, total, colour) {
    const g = total > 60 ? 4 : 8, w = (WW - (total - 1) * g) / total, faint = colour + '33', full = colour + 'cc';
    for (let i = 0; i < total; i++) {
        const x = X0 + i * (w + g);
        if (i >= n) { cv.roundRect(x, y, w, h, 3, white(0.08)); continue; }
        if (cv.gradientRect) cv.gradientRect(x, y, w, h, [[0, full], [1, faint]]); else cv.fillRect(x, y, w, h, faint);
        cv.roundRect(x, y - 1, w, 4, 2, colour);
    }
}

/** a scan or a clear under way. v: { title, line, n, total (0: not known yet) } */
function busy(cv, G, v) {
    L.text(cv, v.title, X0, 178, 64, WHITE, { bold: true });
    L.spin(cv, X0 + 14, 219, 12, v.s, WHITE);
    T(cv, v.line, X0 + 40, 228, 28, SOFT, { max: 1000 });
    if (v.n == null) return;
    const w = v.total ? T(cv, '/ ' + v.total, X1, 178, 34, DIM, { align: 'right' }) || 70 : 0;
    T(cv, v.n, X1 - w - (w ? 14 : 0), 178, 84, WHITE, { bold: true, align: 'right' });
    strip(cv, 272, 110, v.n, v.total ? Math.max(v.total, v.n) : Math.max(40, v.n), '#c3ccd8');
}

/** nothing scanned yet */
function first(cv, G, v, act) {
    L.text(cv, 'Ready to scan', X0, 190, 62, WHITE, { bold: true });
    if (v.msg && v.msg.text) T(cv, v.msg.text, X0 + 2, 238, 27, v.msg.bad ? ORANGE : SOFT, { max: WW }); else L.text(cv, 'Switch the ignition on first', X0 + 2, 238, 27, DIM);
    if (cv.own) btn(cv, G, X0, 300, 300, 'Scan now', act.scan, 'scan', { main: true, h: 72 });
}

/** scanned, nothing found. v: { units, when, gone, msg } */
function none(cv, G, v, act) {
    if (!v.units) return first(cv, G, { msg: { text: v.msg.text || L.fill('No answer', {}), bad: true } }, act);
    glow(cv, X0 + 56, 164, 110, GREEN, 0.35); cv.arc(X0 + 56, 164, 45, 49, 0, 360, GREEN); L.tick(cv, X0 + 56, 164, 19, GREEN, 6);
    L.text(cv, 'No faults', X0 + 136, 170, 62, WHITE, { bold: true });
    T(cv, [fill('{n} control units checked', { n: v.units }), v.when, v.gone ? fill('{n} gone since the last scan', { n: v.gone }) : ''].filter(Boolean).join('  ·  '), X0 + 138, 210, 27, DIM, { max: WW - 140 });
    T(cv, v.line, X0, 416, 22, DIM, { max: WW });
    strip(cv, 272, 110, v.units, v.units, GREEN);
    if (v.msg.text) T(cv, v.msg.text, X0 + 460, 466, 24, v.msg.bad ? ORANGE : SOFT, { max: WW - 460 });
    if (cv.own) { btn(cv, G, X0, 430, 200, 'Scan again', act.scan, 'scan', { h: 56 }); btn(cv, G, X0 + 216, 430, 220, 'Send to phone', act.phone, 'phone', { h: 56 }); }
    return null;
}

/** asked before anything is cleared. v: { n, active } */
function ask(cv, G, v, act) {
    T(cv, v.n === 1 ? fill('Clear this fault?', {}) : fill('Clear all {n} faults?', { n: v.n }), 800, 200, 62, WHITE, { bold: true, align: 'center' });
    if (v.active) T(cv, fill('{n} active, can come back', { n: v.active }), 800, 250, 29, ORANGE, { align: 'center' });
    btn(cv, G, 490, 310, 300, 'Clear', act.clear, 'yes', { main: true, h: 72 }); btn(cv, G, 810, 310, 300, 'Cancel', act.cancel, 'no', { h: 72 });
}

/** one fault. v: { unit, code, text, word, sev, why: a sentence, facts: [[name, value, colour]], raw } */
function detail(cv, G, v, act) {
    T(cv, v.unit + '  ·  ' + v.code, X0, 104, 27, DIM, { max: 1000 });
    if (cv.own) { btn(cv, G, 1390, 66, 170, 'Back', act.back, 'dback'); if (v.raw) btn(cv, G, 1208, 66, 170, 'Raw data', act.raw, 'draw'); }
    const big = wrap(cv, v.text, 42, WW, 2, true);
    big.forEach((l, i) => T(cv, l, X0, 164 + i * 48, 42, WHITE, { bold: true }));
    const y0 = 206 + (big.length > 1 ? 40 : 0), h = 502 - y0, C = { now: RED, old: ORANGE, past: SOFT };
    L.tile(cv, X0, y0, 740, h);
    L.text(cv, v.word, X0 + 32, y0 + 66, 48, C[v.sev], { bold: true, max: 660 });
    wrap(cv, v.why, 28, 680, 3).forEach((l, i) => T(cv, l, X0 + 32, y0 + 122 + i * 38, 28, SOFT));
    const rh = h / 4;
    v.facts.forEach(([a, b, c], i) => { const y = y0 + i * rh; hair(cv, 820, y, 740, 0.45); L.text(cv, a, 824, y + rh / 2 + 10, 28, DIM, { max: 400 }); T(cv, b, X1 - 8, y + rh / 2 + 11, 31, c || WHITE, { bold: true, align: 'right', max: 320 }); });
}

/** the control units. v.units: { key, name, n, sev ('now' | 'old' | 'ok' | 'na': it refused to say), run } */
function units(cv, G, v) {
    const bad = v.units.filter((u) => u.n).length;
    head(cv, G, fill('{n} control units', { n: v.units.length }), [bad ? [fill('{n} with faults', { n: bad }), ORANGE] : null], v.msg, null, v.line);
    if (!v.units.length) { L.text(cv, v.scanned ? 'No control unit answered' : 'Scan first', 800, 320, 30, DIM, { align: 'center' }); return; }
    const cw = (WW - 20) / UCOLS, C = { now: RED, old: ORANGE, ok: GREEN, na: DIM };
    list(cv, G, v.scroll, Math.ceil(v.units.length / UCOLS) * UROW, (sy, win) => v.units.forEach((u, i) => {
        const x = X0 + (i % UCOLS) * cw, y = TOP + 4 + Math.floor(i / UCOLS) * UROW - sy, cy = y + UROW / 2, c = C[u.sev];
        if (y + UROW < win[0] || y >= win[1]) return;
        if (u.n) { L.ramp(cv, x, y + 3, cw - 10, UROW - 6, L.R.tile, 0.16); glow(cv, x + 24, cy, 20, c, 0.5); }
        cv.circle(x + 24, cy, u.n ? 6 : 4, c);
        if (u.why) T(cv, u.why, x + 46, cy + 21, 18, DIM, { max: cw - 62 });
        T(cv, u.name, x + 46, cy + (u.why ? 1 : 9), u.why ? 24 : 26, u.n ? WHITE : SOFT, { bold: !!u.n, max: u.n ? cw - 96 : cw - 62 });      // (smaller, not cut: its address is at the end)
        if (u.n) T(cv, u.n, x + cw - 24, cy + 10, 28, c, { bold: true, align: 'right' });
        const at = cv.own && u.n && u.run && inside(y + 2, UROW - 4, win);
        if (at) cv.target(x, at[0], cw - 10, at[1], u.run, u.key, 0, 'line');
    }));
}

/** the Check Control messages (Settings > More pages and data). v.rows: { name, unit, colour } */
function messages(cv, G, v) {
    head(cv, G, 'Check Control', [v.rows.length ? [fill('{n} active', { n: v.rows.length }), ORANGE] : null], null);
    if (!v.rows.length) { L.text(cv, 'No active Check Control messages', 800, 320, 30, DIM, { align: 'center' }); return; }
    const w = WW - 20;
    list(cv, G, v.scroll, v.rows.length * ROW, (sy, win) => v.rows.forEach((m, i) => {
        const y = TOP + i * ROW - sy, cy = y + ROW / 2;
        if (y + ROW < win[0] || y >= win[1]) return;
        if (i) hair(cv, X0 + 22, y, w - 40, 0.2);
        glow(cv, X0 + 28, cy, 20, m.colour, 0.4); cv.circle(X0 + 28, cy, 6, m.colour);
        T(cv, cut(cv, m.name, 27, 980, true), X0 + 52, cy + 9, 27, white(0.92), { bold: true });
        T(cv, cut(cv, m.unit, 25, 400), X0 + w - 16, cy + 9, 25, SOFT, { align: 'right' });
    }));
}

/** how many rows fit a page that does not scroll, down to y bottom */
const perPage = (bottom) => Math.max(1, Math.floor((bottom - TOP) / ROW));

module.exports = { faults, busy, first, none, ask, detail, units, messages, perPage, TOP, ROW };

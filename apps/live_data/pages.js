'use strict';
/**
 * pages.js - what Live Data's own pages look like (kit/look.js: open rows, a blade of light on the chosen one, no
 * boxes). Each is a pure draw(cv, G, v): v what to show, with what its rows and buttons run. Where the kit runs the
 * screen (cv.own) a list scrolls (cv.scroll, ctx.onScroll) and has targets; elsewhere it is paged, ROWS rows a page.
 *
 *   list(cv, G, v) -> true while the list still glides to where it was scrolled
 *     v.nav      [{ name, on, run, key }] the groups down the left side, or null (the list over the whole width)
 *     v.title, v.words [[text, colour]], v.buttons [{ label, w, run, key, main, busy }]: a head over the list, or none
 *     v.progress 0..1 under the head, null none
 *     v.rows     [{ header } | { name, source, text, dim, warn, dimName, run, key }]; source shows with v.details
 *     v.cols     2: the rows side by side; v.tiles: large, three across ({ name, text, unit, dim, warn }; v.note under them)
 *     v.scroll   { y, max } where it scrolls (v.key names its glide), null where it is paged
 *     v.cursor   the row the knob is on (paged, browsing), else -1
 *     v.empty    the text when there are no rows; v.count: a small line under the groups (how many values were read)
 *   screens(cv, G, items, more)  the row over the gauges: the screens, a new one, the layout
 *   trips(cv, G, v)              the trip computer: the periods on the left, the chosen one's figures on the right
 *   units(cv, G, v)              the control units side by side
 */
const L = require('./kit/look');
const { DIM, SOFT, GREEN, ORANGE, WHITE, white, hair } = L;

const X0 = 40, X1 = 1560, NAV = 370, TOP = 62, HEAD = 122;
const ROWS = 8, ROW_H = 47;

const T = (cv, s, x, y, size, colour, o) => L.text(cv, s, x, y, size, colour, o);
const target = (cv, x, y, w, h, run, key) => { if (cv.own && run) cv.target(x, y, w, h, run, key, 0, 'line'); };

/** the choices down the left side, the chosen one on the blade; y0..y1 the room they have, at most rh a row */
function nav(cv, items, y0, y1, most) {
    const rh = Math.min(most || 58, (y1 - y0) / Math.max(1, items.length)), size = Math.round(Math.min(29, rh * 0.62));
    const at = items.findIndex((m) => m.on);
    items.forEach((m, i) => {
        const y = y0 + i * rh, cy = y + rh / 2;
        if (i && i !== at && i - 1 !== at) hair(cv, X0 + 18, y, NAV - 60, 0.17);
        if (m.on) L.blade(cv, X0, y + 3, NAV - 20, rh - 6);
        T(cv, m.name, X0 + (m.on ? 28 : 22), cy + size * 0.35, size, m.on ? WHITE : white(0.7), { bold: true, max: NAV - 70 });
        target(cv, X0, y + 2, NAV - 20, rh - 4, m.run, m.key);
    });
}

/** a head: the title, small words after it, buttons right-aligned */
function head(cv, G, title, words, buttons) {
    let x = X1;
    if (cv.own) (buttons || []).filter(Boolean).reverse().forEach((b) => { x -= b.w; L.button(cv, G, x, 62, b.w, 46, b.label, b.run, b.key, b); x -= 12; });
    let at = X0 + T(cv, title, X0, 102, 42, WHITE, { bold: true, max: Math.min(700, x - X0 - 20) }) + 24;
    (words || []).filter((w) => w && w[0]).forEach(([s, c]) => {
        const room = x - at - 12;
        if (room > 90) at += T(cv, s, at, 101, 25, c || DIM, { max: room, cut: true }) + 22;
    });
}

function list(cv, G, v) {
    const x = v.nav ? X0 + NAV + 14 : X0, w = X1 - x, top = v.title ? HEAD : TOP, bottom = G.pageBottom(cv) - 6;
    if (v.title) head(cv, G, v.title, v.words, v.buttons);
    if (v.progress != null) { cv.roundRect(X0, 114, X1 - X0, 3, 1, white(0.1)); cv.roundRect(X0, 114, Math.max(4, (X1 - X0) * v.progress), 3, 1, L.C.line); }
    if (v.nav) nav(cv, v.nav, TOP, bottom - (v.count ? 36 : 0));
    if (v.nav && v.count) T(cv, v.count, X0 + 22, bottom - 6, 21, DIM, { lit: true, max: NAV - 40 });
    const rows = v.rows || [];
    if (!rows.length) { T(cv, v.empty || 'Nothing to show', x + w / 2, 300, 29, DIM, { align: 'center', max: w - 40 }); return false; }
    if (v.tiles) {
        const lines = Math.max(3, Math.ceil(rows.length / 3)), note = v.note ? 34 : 0, tw = (w + 12) / 3, th = (bottom - top - note + 10) / lines;
        rows.forEach((r, i) => {
            const tx = x + (i % 3) * tw, y = top + Math.floor(i / 3) * th, h = th - 10;
            L.tile(cv, tx, y, tw - 12, h);
            T(cv, r.name, tx + 20, y + 34, 25, SOFT, { max: tw - 50 });
            const nw = T(cv, r.text, tx + 18, y + h - 22, r.dim ? 30 : 62, r.warn ? ORANGE : r.dim ? DIM : WHITE, { lit: !r.dim, bold: !r.dim, max: tw - 130 });
            if (r.unit) T(cv, r.unit, tx + 30 + nw, y + h - 22, 27, DIM, { lit: true });
        });
        if (v.note) T(cv, v.note, x + 6, bottom - 4, 25, ORANGE, { max: w - 20 });
        return false;
    }
    let sy = 0, gliding = false;
    const s = v.scroll, cols = v.cols || 1;
    if (s) {
        s.max = Math.max(0, Math.ceil(rows.length / cols) * ROW_H - (bottom - top));
        s.y = G.clamp(s.y, 0, s.max);
        sy = G.smooth('liveData:' + v.key, s.y, 22);
        if (Math.abs(sy - s.y) < 0.3) sy = s.y;
        gliding = sy !== s.y;
        cv.clip(x - 4, top - 1, w + 8, bottom - top + 2);
    }
    const cw = (w - 20) / cols, rw = cw - (cols > 1 ? 16 : 0), x1 = x;
    rows.forEach((r, i) => {
        const x = x1 + (i % cols) * cw, y = top + Math.floor(i / cols) * ROW_H - sy, cy = y + ROW_H / 2;
        if (y + ROW_H < top || y > bottom) return;
        if (r.header) { T(cv, r.header, x + 14, cy + 13, 23, L.C.line, { bold: true, max: rw - 40 }); return; }
        if (i === v.cursor) L.blade(cv, x, y + 2, rw, ROW_H - 4);
        else if (i >= cols && !rows[i - 1].header) hair(cv, x + 14, y, rw - 30, 0.2);
        const vw = r.text ? T(cv, r.text, x + rw - 14, cy + 10, 28, r.warn ? ORANGE : r.dim ? DIM : WHITE, { bold: !r.dim, lit: r.lit !== false, align: 'right', max: rw * 0.6 }) : 0;
        const src = v.details && r.source ? 300 : 0;
        T(cv, r.name, x + 14, cy + 9, 27, r.warn && !r.text ? ORANGE : r.dimName ? DIM : SOFT, { max: rw - vw - src - 60, cut: true });
        if (src) T(cv, r.source, x + rw - vw - 40, cy + 8, 20, r.sourceWarn ? ORANGE : DIM, { lit: true, align: 'right', max: src - 10 });
        const a = Math.max(y + 1, top), b = Math.min(y + ROW_H - 1, bottom);
        if (r.run && b - a >= 20) target(cv, x, a, rw, b - a, r.run, r.key);
    });
    if (s) {
        cv.noclip();
        if (s.max) {
            const vis = bottom - top - 8, h = Math.max(40, vis * vis / (vis + s.max)), bar = { x: X1 - 5, y: top + 4 + (vis - h) * sy / s.max, w: 5, h };
            cv.roundRect(bar.x, top + 4, bar.w, vis, 2, white(0.1)); cv.roundRect(bar.x, bar.y, bar.w, bar.h, 2, white(0.4));
            // the controller: the page's groups and buttons first, then the list
            cv.scroll = { y: top, bar };
        }
    }
    return gliding;
}

/* ------------------------------------------------------------------ gauges -- */
const BAR_Y = 54, BAR_H = 44;           // the row over the gauges
/** items: [{ name, on, run, key, w }] from the left, a line of light under the one shown; right: a button at the end */
function screens(cv, G, items, right) {
    let x = X0;
    items.forEach((m) => {
        if (m.on) { L.ramp(cv, x, BAR_Y, m.w, BAR_H, L.R.red, 0.24); L.ramp(cv, x, BAR_Y + BAR_H - 3, m.w, 3, L.R.redLine, 0.95); }
        T(cv, m.name, x + m.w / 2, BAR_Y + 31, 25, m.on ? WHITE : white(0.6), { bold: true, align: 'center', max: m.w - 14 });
        target(cv, x, BAR_Y, m.w, BAR_H, m.run, m.key);
        x += m.w + 6;
    });
    if (right && cv.own) L.button(cv, G, X1 - right.w, BAR_Y, right.w, BAR_H, right.label, right.run, right.key);
}

/* ------------------------------------------------------------------- trips -- */
/**
 * v.nav the periods; v.price { label, value, run }; then either v.table { cols: [{ label, w, align, more }], rows }
 * (a cell: its text or { text, more }; more: small and dim under it) or
 * v.big [{ label, value, unit }] (the first two the largest) with v.small [[label, value]] under them; v.when, v.note, v.empty
 */
function trips(cv, G, v) {
    const bottom = G.pageBottom(cv) - 6, x = X0 + NAV + 30, w = X1 - x;
    nav(cv, v.nav, TOP, bottom - 74, 60);
    (v.help || []).forEach((l, i, a) => T(cv, l, x + 10, bottom - 4 - (a.length - 1 - i) * 26, 20, DIM, { max: w - 20 }));
    const by = bottom - 62;
    L.tile(cv, X0, by, NAV - 20, 58);
    T(cv, v.price.label, X0 + 20, by + 38, 25, SOFT, { max: 170 });
    T(cv, v.price.value, X0 + NAV - 40, by + 39, 27, WHITE, { bold: true, align: 'right', max: 160 });
    target(cv, X0, by, NAV - 20, 58, v.price.run, 'price');
    if (v.empty) { T(cv, v.empty, x + w / 2, 300, 29, DIM, { align: 'center', max: w - 40 }); return; }
    if (v.table) {
        const rh = Math.min(70, (bottom - TOP - 56 - (v.help || []).length * 28) / v.table.rows.length), z = Math.min(28, rh * 0.56);
        let cx = x;
        v.table.cols.forEach((c, k) => {
            const ax = c.align === 'right' ? cx + c.w - 10 : cx + 10;
            T(cv, c.label, ax, TOP + (c.more ? 20 : 30), 23, DIM, { align: c.align || 'left', max: c.w - 14 });
            if (c.more) T(cv, c.more, ax, TOP + 40, 17, DIM, { align: c.align || 'left', max: c.w - 8 });
            v.table.rows.forEach((r, i) => {
                const two = r[k] && r[k].more !== undefined, y = TOP + 48 + i * rh + rh / 2 + 9;
                T(cv, two ? r[k].text : r[k], ax, y - (two ? 7 : 0), z, k ? WHITE : SOFT, { lit: true, bold: !!k, align: c.align || 'left', max: c.w - 14 });
                if (two) T(cv, r[k].more, ax, y + 15, 19, DIM, { lit: true, align: c.align || 'left', max: c.w - 14 });
            });
            cx += c.w;
        });
        v.table.rows.forEach((r, i) => hair(cv, x, TOP + 48 + i * rh, w, 0.3));
        return;
    }
    if (v.when) T(cv, v.when, x + 10, TOP + 28, 26, SOFT, { lit: true, max: w - (v.note ? 420 : 20) });
    if (v.note) T(cv, v.note, X1 - 6, TOP + 28, 23, ORANGE, { lit: true, align: 'right', max: 400 });
    // the first two large, the others in a row under them
    const fig = (f, fx, fy, fw, size) => {
        T(cv, f.label, fx, fy, size > 60 ? 27 : 24, DIM, { max: fw - 10 });
        const u = f.unit ? cv.textWidth(f.unit, size * 0.36, { font: 'label', literal: true }) + 12 : 0;
        const nw = T(cv, f.value, fx - 2, fy + size * 0.98, size, f.value === '--' ? DIM : WHITE, { lit: true, bold: true, max: fw - u - 16 });
        if (f.unit) T(cv, f.unit, fx + nw + 10, fy + size * 0.98, size * 0.36, DIM, { lit: true });
    };
    const y1 = TOP + 78, h1 = v.small ? 0 : 20, big = v.big.slice(0, 2), rest = v.big.slice(2);
    big.forEach((f, i) => fig(f, x + 10 + i * w / 2, y1 + h1, w / 2, 112));
    const y2 = y1 + 152 + h1;
    hair(cv, x, y2, w, 0.4);
    rest.forEach((f, i) => fig(f, x + 10 + i * w / rest.length, y2 + 38, w / rest.length, 52));
    if (!v.small) return;
    const y3 = y2 + 116;
    hair(cv, x, y3, w, 0.25);
    v.small.forEach(([a, b], i) => {
        const sx = x + 10 + i * w / v.small.length, sw = w / v.small.length;
        T(cv, a, sx, y3 + 30, 21, DIM, { max: sw - 14 }); T(cv, b, sx, y3 + 60, 26, SOFT, { lit: true, max: sw - 14 });
    });
}

/* ------------------------------------------------------------------- units -- */
const UCOLS = 4, USHOWN = UCOLS * 10;
/** v: { title, words, buttons, busy (seconds) or null, units: [{ name, sub, ok, on, run, key }], empty: [line, line],
 * few: those lines too, under the units } */
function units(cv, G, v) {
    head(cv, G, v.title, v.words, v.buttons);
    if (v.busy != null) L.spin(cv, X1 - 250, 85, 11, v.busy, WHITE);
    if (!v.units.length || v.few) v.empty.forEach((s, i) => T(cv, s, 800, 290 + i * 44, i ? 24 : 32, i ? DIM : SOFT, { align: 'center', max: 1300 }));
    if (!v.units.length) return;
    const cw = (X1 - X0) / UCOLS, UROW = Math.min(54, (G.pageBottom(cv) - 8 - HEAD) / Math.ceil(Math.min(USHOWN, v.units.length) / UCOLS));
    v.units.slice(0, USHOWN).forEach((u, i) => {
        const x = X0 + (i % UCOLS) * cw, y = HEAD + 4 + Math.floor(i / UCOLS) * UROW, cy = y + UROW / 2;
        if (u.on) L.blade(cv, x, y + 3, cw - 12, UROW - 6); else hair(cv, x + 14, y + UROW, cw - 40, 0.2);
        cv.circle(x + 18, cy, 5, u.ok ? GREEN : DIM);
        T(cv, u.name, x + 38, cy + (u.sub ? 0 : 9), u.sub ? 24 : 26, u.on ? WHITE : SOFT, { bold: true, max: cw - 70, cut: true });
        if (u.sub) T(cv, u.sub, x + 38, cy + 20, 18, DIM, { lit: true, max: cw - 70 });
        target(cv, x, y + 2, cw - 12, UROW - 4, u.run, u.key);
    });
    if (v.units.length > USHOWN) T(cv, '+ ' + (v.units.length - USHOWN), X1, 506, 20, DIM, { lit: true, align: 'right' });
}

module.exports = { list, screens, trips, units, ROWS, ROW_H, X0, X1, GAUGES_TOP: BAR_Y + BAR_H + 10 };

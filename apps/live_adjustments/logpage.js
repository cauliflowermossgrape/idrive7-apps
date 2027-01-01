'use strict';
/**
 * logpage.js - draws the Data Log page (datalog.js view()): the record button with the values and their graphs; a
 * saved log with its lowest and highest values, its codes for a phone and the copy to a USB stick; the choice of values.
 * act.log(k) runs a button, act.logValue(key) chooses a value.
 */
const L = require('./look');
const { t: translate } = require('./kit/i18n');

const { W, DIM, SOFT, GREEN, ORANGE, WHITE, white, text, tile } = L;
const X0 = 40;

const two = (n) => (n < 10 ? '0' : '') + n;
function clock(ms) { const s = ms / 1000, m = Math.floor(s / 60); return m + ':' + two(Math.floor(s % 60)) + '.' + Math.floor(s * 10 % 10); }
function when(at) { const d = new Date(at); return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + '  ' + two(d.getHours()) + ':' + two(d.getMinutes()); }

function draw(cv, G, v, act) {
    const o = v.log || { mode: 'live', rec: false, t: 0, vals: [], saved: 0 }, run = (k) => (act.log ? act.log(k) : null);
    if (v.tune.tuner && v.tune.tuner !== 'off') L.logo(cv, v.tune.tuner);
    if (o.mode === 'vals') values(cv, G, o, act, run);
    else if (o.mode === 'done' && o.log) saved(cv, G, v, o, run);
    else live(cv, G, v, o, run);
}

function live(cv, G, v, o, run) {
    const cx = X0 + 165;
    if (o.saved && !o.rec) L.button(cv, G, X0 + 580, 50, 190, 44, 'Saved logs', run('saved'), 'la_logSaved');
    if (o.note) L.says(cv, X0 + 800, 82, v.fx.s, L.pieces(o.note), 'warn', 720);
    tile(cv, X0, 108, 330, 392);
    cv.circle(cx, 226, 70, white(0.09));
    if (o.rec) { cv.roundRect(cx - 24, 202, 48, 48, 8, L.C.accent); cv.arc(cx, 226, 66, 70, 0, Math.max(1, 360 * (o.t % 10000) / 10000), L.C.accent); } else cv.circle(cx, 226, 34, L.C.accent);
    if (run('go')) cv.target(cx - 90, 146, 180, 160, run('go'), 'la_logGo', 0, 'line');
    text(cv, clock(o.t), cx, 366, 60, WHITE, { align: 'center', bold: true, lit: true, max: 310 });
    text(cv, o.rec ? 'Recording' : 'Press to start', cx, 404, 24, DIM, { align: 'center', max: 310 });
    if (!o.rec) L.button(cv, G, X0 + 55, 434, 220, 46, 'Choose values', run('vals'), 'la_logVals');
    const g = 16, x0 = X0 + 346, w = (W - X0 - x0 - 2 * g) / 3, h = (392 - g) / 2;
    o.vals.forEach((q, i) => {
        const x = x0 + (i % 3) * (w + g), y = 108 + Math.floor(i / 3) * (h + g), num = { bold: true, lit: true };
        tile(cv, x, y, w, h);
        text(cv, q.name, x + 24, y + 38, 24, DIM, { max: w - 48 });
        const nw = text(cv, q.now == null ? '--' : q.now, x + 24, y + 88, 50, q.now == null ? DIM : WHITE, num);
        if (q.u && q.now != null) text(cv, q.u, x + 34 + nw, y + 88, 23, DIM, { lit: true });
        if (q.lo != null) {
            text(cv, translate('min') + ' ' + q.lo, x + w - 24, y + 66, 21, DIM, { lit: true, align: 'right' });
            text(cv, translate('max') + ' ' + q.hi, x + w - 24, y + 92, 21, WHITE, { lit: true, align: 'right' });
        }
        const gy = y + h - 20, gh = 58, gw = w - 48, p = q.g.map(([a, b]) => [x + 24 + gw * a, gy - 3 - gh * L.cl(b)]);
        cv.fillRect(x + 24, gy, gw, 1, white(0.14));
        if (p.length > 1) { if (cv.fillUnder) cv.fillUnder(p, gy, L.C.under); cv.polyline(p, 3, L.C.line); }
    });
}

function saved(cv, G, v, o, run) {
    const l = o.log;
    if (o.saved > 1) {
        L.button(cv, G, X0 + 420, 50, 70, 44, '<', o.i > 0 ? run('prev') : null, 'la_logPrev', { glyph: 'left', busy: o.i === 0 });
        text(cv, (o.i + 1) + ' / ' + o.saved, X0 + 545, 82, 26, SOFT, { align: 'center', lit: true });
        L.button(cv, G, X0 + 600, 50, 70, 44, '>', o.i < o.saved - 1 ? run('next') : null, 'la_logNext', { glyph: 'right', busy: o.i >= o.saved - 1 });
    }
    if (o.note) L.says(cv, X0 + 800, 82, v.fx.s, L.pieces(o.note), 'warn', 720);
    // what it holds
    tile(cv, X0, 108, 450, 392);
    L.tick(cv, X0 + 42, 146, 13, GREEN, 5);
    text(cv, 'Log saved', X0 + 70, 157, 34, WHITE, { bold: true, max: 350 });
    text(cv, l.at ? when(l.at) + '  ·  ' + clock(l.ms) : l.file.replace(/\.csv$/, ''), X0 + 28, 192, 22, DIM, { lit: true, max: 400 });
    l.vals.forEach((q, i) => {
        const y = 206 + i * 38;
        L.hair(cv, X0 + 28, y, 400, 0.25);
        text(cv, q.name, X0 + 28, y + 27, 23, DIM, { max: 190 });
        text(cv, q.lo == null ? '--' : q.lo + '  –  ' + q.hi + (q.u ? ' ' + q.u : ''), X0 + 428, y + 27, 24, WHITE, { bold: true, lit: true, align: 'right', max: 205 });
    });
    L.button(cv, G, X0 + 24, 446, 170, 44, 'New log', run('new'), 'la_logNew');
    L.button(cv, G, X0 + 214, 446, 210, 44, o.sure ? 'Press again' : 'Delete', run('del'), 'la_logDel', { main: o.sure });
    // to a phone
    const x = X0 + 468, w = 700, c = o.codes, n = c ? c.qr.length : 0, box = 384, qx = x + 10, qy = 112;
    tile(cv, x, 108, w, 392);
    if (n) {
        const code = qrLayer(G, cv, c, Math.min(o.code, n - 1), box);
        cv.blit(code, qx, qy);
    } else if (c) text(cv, 'No code for this log: use the USB stick', qx + box / 2, qy + box / 2, 23, SOFT, { align: 'center', max: box - 20 });
    else L.spin(cv, qx + box / 2, qy + box / 2, 22, v.fx.s, WHITE);
    const tx = qx + box + 24, tw = x + w - tx - 10;
    text(cv, 'Save to phone', tx, 160, 34, WHITE, { bold: true, max: tw });
    ['Scan with the camera', 'Open the link', 'Press Save log'].forEach((s, i) => step(cv, tx, 212 + i * 56, i + 1, s, tw));
    if (n > 1) {
        text(cv, L.fill('Code {n} of {m}: scan them all', { n: o.code + 1, m: n }), tx, 390, 22, SOFT, { lit: true, max: tw });
        L.button(cv, G, tx, 408, 200, 46, 'Next code', run('code'), 'la_logCode', { main: true });
    } else if (n) text(cv, 'The whole log is in the code', tx, 434, 22, DIM, { max: tw });
    if (n) text(cv, 'Works with CarPlay and Android Auto', tx, 480, 22, DIM, { max: tw });
    // to a USB stick
    const X = x + w + 18, uw = W - X0 - X;
    tile(cv, X, 108, uw, 392);
    text(cv, 'Save to USB', X + 24, 160, 34, WHITE, { bold: true, max: uw - 40 });
    ['Put a USB stick in the car', 'Press Copy to USB'].forEach((s, i) => step(cv, X + 24, 212 + i * 56, i + 1, s, uw - 34));
    text(cv, L.fill('Folder {name}', { name: 'EngineConfig' }), X + 24, 340, 22, DIM, { lit: true, max: uw - 40 });
    L.button(cv, G, X + 24, 434, 220, 52, o.usb === 2 ? 'Copied' : o.usb === 1 ? 'Copying' : 'Copy to USB', run('usb'), 'la_logUsb', { main: true });
    if (o.usb === 1) L.spin(cv, X + 268, 460, 11, v.fx.s, WHITE);
    if (o.usb === 2) L.tick(cv, X + 268, 460, 11, GREEN, 4.5);
}
function step(cv, x, y, n, s, max) {
    text(cv, n, x + 8, y + 10, 30, L.C.line, { align: 'center', bold: true, lit: true });
    text(cv, s, x + 34, y + 9, 25, WHITE, { max: max - 34 });
}

/** the code as a layer: every module a whole number of the screen's own pixels, with a border of 3 */
function qrLayer(G, cv, c, i, box) {
    const sc = cv.textScale || 1;
    return G.layer('qr|' + c.file + '|' + i, box, box, (r) => {
        const q = c.qr[i], n = q.size + 6, dev = Math.max(1, Math.floor(box * sc / n)), side = dev * n / sc, off = Math.round((box - side) / 2 * sc);
        const at = (k) => (off + k * dev) / sc;
        r.fillRect(at(0), at(0), side, side, '#ffffff');
        for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size;) {
            if (!q.get(x, y)) { x++; continue; }
            let e = x;
            while (e < q.size && q.get(e, y)) e++;
            r.fillRect(at(x + 3), at(y + 3), (e - x) * dev / sc, dev / sc, '#000000');
            x = e;
        }
    }, sc);
}

function values(cv, G, o, act, run) {
    L.button(cv, G, X0 + 400, 50, 150, 44, 'Done', run('vals'), 'la_logValsDone', { main: true });
    text(cv, L.fill('{n} of {m} chosen', { n: o.n, m: o.most }), X0 + 580, 82, 24, o.n >= o.most ? ORANGE : DIM, { lit: true });
    const cw = 500, rh = 76;
    o.all.forEach((q, i) => {
        const x = X0 + Math.floor(i / 5) * (cw + 10), y = 114 + (i % 5) * rh, full = !q.on && o.n >= o.most;
        if (i % 5) L.hair(cv, x + 22, y, cw - 60, 0.17);
        if (q.on) { L.ramp(cv, x, y + 4, cw, rh - 8, L.R.blade, 0.8); cv.roundRect(x - 1, y + 4, 6, rh - 8, 3, L.hex(L.C.bar)); }
        text(cv, q.name, x + 30, y + rh / 2 + 11, 31, white(q.missing || full ? 0.4 : q.on ? 1 : 0.7), { bold: true, max: 330 });
        if (q.missing) text(cv, 'not in this car', x + cw - 24, y + rh / 2 + 8, 20, DIM, { align: 'right', max: 130 });
        else if (q.on) L.tick(cv, x + cw - 60, y + rh / 2, 11, WHITE);
        if (act.logValue && !full) cv.target(x, y + 2, cw, rh - 4, act.logValue(q.k), 'la_logv_' + q.k, 0, 'line');
    });
}

module.exports = { draw, clock, when, qrLayer };

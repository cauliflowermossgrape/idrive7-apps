'use strict';
/**
 * logpage_classic.js - the Data Log page in the classic theme (logpage.js has the modern one); the same states, buttons
 * and keys: o = datalog.js view(), act.log(k) runs a button, act.logValue(key) chooses a value.
 */
const { clock, when, qrLayer } = require('./logpage');
const { fill } = require('./kit/look');
const { t: translate } = require('./kit/i18n');

const X0 = 24, W = 1600;

function draw(cv, G, t, o, act) {
    o = o || { mode: 'live', rec: false, t: 0, vals: [], saved: 0 };
    const bottom = G.pageBottom(cv), run = (k) => (act.log ? act.log(k) : () => {});
    const c = { cv, G, t, o, act, bottom, run, red: t.crit || '#ef2b2d', warn: t.warn || '#d29922', go: t.go || '#2fd27a',
        text: (s, x, y, size, col, q) => cv.text(s, x, y, size, col, Object.assign({ font: 'label' }, q)),
        // s as it is, smaller where it would be wider than max
        fit(s, x, y, size, max, col, q) { const p = Object.assign({ font: 'label', literal: true }, q), w = cv.textWidth(s, size, p); cv.text(s, x, y, w > max ? size * max / w : size, col, p); },
        button: (x, y, w, h, label, k, key, q) => G.button(cv, t, x, y, w, h, label, run(k), Object.assign({ key }, q)) };
    if (o.mode === 'vals') values(c); else if (o.mode === 'done' && o.log) saved(c); else live(c);
    return cv;
}

function live(c) {
    const { G, cv, t, o, bottom } = c, lw = 340;
    G.panel(cv, t, X0, G.TOP, lw, G.BOTTOM - G.TOP, 'Data Log');
    const cx = X0 + lw / 2;
    c.text(clock(o.t), cx, G.TOP + 150, 76, o.rec ? t.text : t.dim, { align: 'center', font: 'bold' });
    c.text(o.rec ? 'Recording' : 'Press to start', cx, G.TOP + 188, 22, o.rec ? c.red : t.dim, { align: 'center' });
    c.button(X0 + 30, G.TOP + 214, lw - 60, 60, o.rec ? 'Stop' : 'Record', 'go', 'la_logGo', o.rec ? null : { color: c.red, primary: true });
    if (o.note) c.fit(translate(o.note), cx, G.TOP + 306, 19, lw - 40, c.warn, { align: 'center' });
    if (!o.rec) {
        c.button(X0 + 30, bottom - 22 - 110, lw - 60, 48, 'Choose values', 'vals', 'la_logVals');
        if (o.saved) c.button(X0 + 30, bottom - 22 - 48, lw - 60, 48, 'Saved logs', 'saved', 'la_logSaved');
    }
    const g = 14, x0 = X0 + lw + g, w = (W - X0 - x0 - 2 * g) / 3, h = (bottom - G.TOP - g) / 2;
    o.vals.forEach((q, i) => {
        const x = x0 + (i % 3) * (w + g), y = G.TOP + Math.floor(i / 3) * (h + g), none = q.now == null;
        cv.fillRect(x, y, w, h, G.withAlpha('#b4bccc', 0.07));
        c.text(q.name, x + 20, y + 36, 22, t.dim, { font: 'bold' });
        const nw = c.cv.text(none ? '--' : q.now, x + 20, y + 92, 52, none ? t.dim : t.text, { font: 'num', literal: true }) || 0;
        if (q.u && !none) c.text(q.u, x + 30 + nw, y + 92, 22, t.dim, { literal: true });
        if (q.lo != null) {
            c.text(translate('min') + ' ' + q.lo, x + w - 20, y + 64, 20, t.dim, { align: 'right', literal: true });
            c.text(translate('max') + ' ' + q.hi, x + w - 20, y + 90, 20, t.text, { align: 'right', literal: true });
        }
        const gy = y + h - 18, gh = h - 140, gw = w - 40, p = q.g.map(([a, b]) => [x + 20 + gw * a, gy - 3 - gh * Math.max(0, Math.min(1, b))]);
        cv.fillRect(x + 20, gy, gw, 1, G.withAlpha(t.tick, 0.35));
        if (p.length > 1) { cv.fillUnder(p, gy, G.withAlpha(t.accent, 0.16)); cv.polyline(p, 3, t.accent); }
    });
}

function saved(c) {
    const { G, cv, t, o, bottom } = c, l = o.log, aw = 470;
    // what it holds
    G.panel(cv, t, X0, G.TOP, aw, G.BOTTOM - G.TOP, 'Log saved');
    c.fit(l.at ? when(l.at) + '  ·  ' + clock(l.ms) : l.file.replace(/\.csv$/, ''), X0 + 24, G.TOP + 78, 21, aw - 48, t.dim);
    l.vals.forEach((q, i) => {
        const y = G.TOP + 112 + i * 36;
        c.text(q.name, X0 + 24, y, 21, t.dim);
        c.fit(q.lo == null ? '--' : q.lo + ' – ' + q.hi + (q.u ? ' ' + q.u : ''), X0 + aw - 24, y, 22, 220, t.text, { align: 'right', font: 'bold' });
    });
    if (o.saved > 1) {
        const y = bottom - 22 - 102;
        c.button(X0 + 24, y, 110, 44, '<', 'prev', 'la_logPrev', { busy: o.i === 0 });
        c.text((o.i + 1) + ' / ' + o.saved, X0 + aw / 2, y + 30, 24, t.text, { align: 'center', literal: true });
        c.button(X0 + aw - 24 - 110, y, 110, 44, '>', 'next', 'la_logNext', { busy: o.i >= o.saved - 1 });
    }
    c.button(X0 + 24, bottom - 22 - 46, 200, 46, 'New log', 'new', 'la_logNew');
    c.button(X0 + aw - 24 - 200, bottom - 22 - 46, 200, 46, o.sure ? 'Press again' : 'Delete', 'del', 'la_logDel', o.sure ? { color: c.red, primary: true } : null);
    // to a phone
    const x = X0 + aw + 14, w = 700, k = o.codes, n = k ? k.qr.length : 0, box = 372, qx = x + 20, qy = G.TOP + 62;
    G.panel(cv, t, x, G.TOP, w, G.BOTTOM - G.TOP, 'Save to phone');
    if (n) cv.blit(qrLayer(G, cv, k, Math.min(o.code, n - 1), box), qx, qy);
    else c.fit(translate(k ? 'No code for this log: use the USB stick' : 'Working out the code'), qx + box / 2, qy + box / 2, 22, box - 20, t.dim, { align: 'center' });
    const tx = qx + box + 24, tw = x + w - tx - 16, step = (s, i, sx, max) => { const y = G.TOP + 104 + i * 46; c.text(String(i + 1), sx, y, 26, c.red, { font: 'bold' }); c.fit(translate(s), sx + 30, y, 22, max - 30, t.text); };
    ['Scan with the camera', 'Open the link', 'Press Save log'].forEach((s, i) => step(s, i, tx, tw));
    if (n > 1) {
        c.fit(fill('Code {n} of {m}: scan them all', { n: o.code + 1, m: n }), tx, G.TOP + 260, 21, tw, t.text);
        c.button(tx, G.TOP + 280, 210, 46, 'Next code', 'code', 'la_logCode', { color: c.red, primary: true });
    } else if (n) c.fit(translate('The whole log is in the code'), tx, G.TOP + 260, 21, tw, t.dim);
    if (n) c.fit(translate('Works with CarPlay and Android Auto'), tx, G.TOP + 360, 20, tw, t.dim);
    // to a USB stick
    const X = x + w + 14, uw = W - X0 - X;
    G.panel(cv, t, X, G.TOP, uw, G.BOTTOM - G.TOP, 'Save to USB');
    ['Put a USB stick in the car', 'Press Copy to USB'].forEach((s, i) => step(s, i, X + 24, uw - 44));
    c.fit(fill('Folder {name}', { name: 'EngineConfig' }), X + 24, G.TOP + 204, 20, uw - 44, t.dim);
    c.button(X + 24, G.TOP + 230, uw - 48, 52, o.usb === 2 ? 'Copied' : o.usb === 1 ? 'Copying' : 'Copy to USB', 'usb', 'la_logUsb', o.usb === 2 ? { color: c.go } : { color: c.red, primary: !o.usb, busy: o.usb === 1 });
    if (o.note) c.fit(translate(o.note), X + 24, G.TOP + 320, 20, uw - 44, c.warn);
}

function values(c) {
    const { G, cv, t, o, act } = c;
    G.panel(cv, t, X0, G.TOP, W - 2 * X0, G.BOTTOM - G.TOP, 'Choose values');
    c.text(fill('{n} of {m} chosen', { n: o.n, m: o.most }), 1340, G.TOP + 42, 22, o.n >= o.most ? c.warn : t.dim, { align: 'right', literal: true });
    c.button(W - X0 - 20 - 180, G.TOP + 12, 180, 44, 'Done', 'vals', 'la_logValsDone', { color: c.red, primary: true });
    const cw = 496, rh = 74;
    o.all.forEach((q, i) => {
        const x = X0 + 20 + Math.floor(i / 5) * (cw + 12), y = G.TOP + 76 + (i % 5) * rh, full = !q.on && o.n >= o.most, off = q.missing || full;
        cv.roundRect(x, y, cw, rh - 10, 8, G.withAlpha('#ffffff', q.on ? 0.13 : 0.05));
        if (q.on) cv.roundRect(x, y, 5, rh - 10, 2, c.red);
        c.text(q.name, x + 28, y + 41, 26, off ? t.dim : t.text, { font: q.on ? 'bold' : 'label' });
        if (q.missing) c.text('not in this car', x + cw - 20, y + 40, 19, t.dim, { align: 'right' });
        else if (q.on) cv.polyline([[x + cw - 48, y + 32], [x + cw - 40, y + 40], [x + cw - 24, y + 23]], 4, t.text);
        if (act.logValue && !full && cv.target) cv.target(x, y, cw, rh - 10, act.logValue(q.k), 'la_logv_' + q.k);
    });
}

module.exports = { draw };

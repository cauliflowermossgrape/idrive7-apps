'use strict';
/**
 * bbview.js - G-Force's recordings: one page, drawn from what background() keeps. On the left the saved ones and the
 * button that saves the last 60 s; on the right the chosen one: its best values, speed and g over time (0 s being the
 * moment it was saved for), and a player: Play, how fast, and a slider to go to any moment, whose values then show.
 *
 *   draw(cv, t, s)         s = { list, sel, replay, busy, settings, mph, pick(i), save() }; mph: speeds in mph
 *   rowAt(rows, t)         the row nearest to time t (rows sorted by time)
 *   parseCsv(text)         the recorder's CSV back to [{ t, rpm, speed, gLong, gLat, torque }]
 *   summary(rows, at)      { vmax, brake, gMax, kwMax, secs } of a recording
 */
const G = require('./kit/gauges');
const K = require('./kit/look');

const GO = '#2fd27a';
const KIND = { brake: 'Hard stop', power: 'Full power', sport: 'Sport stretch', mark: 'Saved by hand' };
const MPH = 1.609344;
const isMph = (s) => !!(s && s.mph);
const spd = (s, kmh) => (typeof kmh === 'number' && isFinite(kmh) && isMph(s) ? kmh / MPH : kmh);
const unit = (s) => (isMph(s) ? 'mph' : 'km/h');
const isNum = G.isNum || ((x) => typeof x === 'number' && isFinite(x));
const two = (n) => (n < 10 ? '0' : '') + n;
const when = (ms) => { const d = new Date(ms); return d.getDate() + '.' + two(d.getMonth() + 1) + '. ' + two(d.getHours()) + ':' + two(d.getMinutes()); };
const kindColor = (t, k) => (k === 'brake' ? t.crit : k === 'power' ? t.warn : k === 'sport' ? G.hue(t) : GO);
const ceilTo = (v, s) => Math.max(s, Math.ceil(v / s) * s);

function rowAt(rows, tm) {
    if (!rows.length) return null;
    let lo = 0, hi = rows.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (rows[m].t <= tm) lo = m; else hi = m; }
    return Math.abs(rows[hi].t - tm) < Math.abs(rows[lo].t - tm) ? rows[hi] : rows[lo];
}

function parseCsv(text) {
    const lines = String(text || '').trim().split('\n'), head = (lines.shift() || '').split(',');
    const at = (k) => head.indexOf(k);
    const I = { t: at('time'), rpm: at('rpm'), speed: at('speed'), gLong: at('gLong'), gLat: at('gLat'), torque: at('torque') };
    const num = (c) => (c === undefined || c === '' ? null : Number(c));
    return lines.map((l) => {
        const c = l.split(',');
        return { t: Date.parse(c[I.t]), rpm: num(c[I.rpm]), speed: num(c[I.speed]), gLong: num(c[I.gLong]), gLat: num(c[I.gLat]), torque: num(c[I.torque]) };
    }).filter((r) => isNum(r.t));
}

function summary(rows, at) {
    let vmax = null, brake = null, gMax = null, kwMax = null;
    rows.forEach((r) => {
        if (isNum(r.speed)) vmax = Math.max(vmax || 0, r.speed);
        if (isNum(r.gLong)) brake = Math.min(brake === null ? 0 : brake, r.gLong);
        if (isNum(r.gLong) || isNum(r.gLat)) gMax = Math.max(gMax || 0, Math.hypot(r.gLong || 0, r.gLat || 0));
        if (isNum(r.torque) && isNum(r.rpm)) kwMax = Math.max(kwMax || 0, r.torque * r.rpm / 9549);
    });
    const secs = rows.length > 1 ? (rows[rows.length - 1].t - rows[0].t) / 1000 : 0;
    return { vmax, brake, gMax, kwMax, secs, at };
}

/* Two charts over time: the speed, and g forward / backward and sideways. */
function charts(cv, t, x, y, w, h, rows, o) {
    const rel = (r) => (r.t - o.zero) / 1000, hue = G.hue(t), side = '#eef2f7';
    const vmax = rows.reduce((m, r) => (isNum(r.speed) ? Math.max(m, spd(o, r.speed)) : m), 0);
    const step = Math.max(1, Math.floor(rows.length / 300)), pick = (f) => rows.filter((r, i) => i % step === 0).map((r) => [rel(r), f(r)]);
    const xf = (v) => (v > 0 ? '+' : '') + Math.round(v), half = Math.floor(h / 2), base = { padLeft: 58, xMin: o.x0, xMax: o.x1, xFmt: xf };
    const name = (s, nx, ny, c) => { cv.roundRect(nx, ny - 9, 24, 5, 2, c); return nx + 34 + K.text(cv, s, nx + 34, ny, 21, t.dim) + 26; };
    name(K.fill('Speed ({n})', { n: unit(o) }), x + 24, y + 16, hue);
    const a = G.chart(cv, t, x, y + 24, w, half - 28, Object.assign({ yMin: 0, yMax: ceilTo(vmax * 1.1, 40), series: [{ pts: pick((r) => spd(o, r.speed)), color: hue, width: 4, fill: 0.2, end: false }], empty: o.empty }, base));
    name('Sideways (g)', name('Accelerating, braking (g)', x + 24, y + half + 16, hue), y + half + 16, side);
    const b = G.chart(cv, t, x, y + half + 24, w, half - 28, Object.assign({ yMin: -1.2, yMax: 0.8, yStep: 0.4, yFmt: (v) => v.toFixed(1),
        series: [{ pts: pick((r) => r.gLat), color: side, width: 2, end: false }, { pts: pick((r) => r.gLong), color: hue, width: 4, end: false }] }, base));
    [a, b].forEach((c) => {
        if (isNum(o.marker)) cv.fillRect(Math.round(c.X(o.marker)) - 1, c.py, 2, c.ph, t.crit);
        if (isNum(o.cursor)) { const cx = Math.round(c.X(G.clamp(o.cursor, o.x0, o.x1))); K.glow(cv, cx, c.py + c.ph / 2, 40, '#ffffff', 0.2); cv.fillRect(cx - 1, c.py - 4, 3, c.ph + 8, '#ffffff'); }
    });
}

const sec = (v) => (v >= 0 ? '+' : '-') + Math.abs(v).toFixed(1) + ' s';
const rateText = (r) => (r === 0.25 ? '0.25x' : r + 'x');

function draw(cv, t, s) {
    const ex = G.pageBottom(cv) - G.BOTTOM, l = s.list, h = 64, per = Math.floor((340 + ex) / h), first = Math.max(0, Math.min(s.sel - per + 1, l.length - per));
    K.tile(cv, 24, 44, 420, 468 + ex);
    K.text(cv, l.length ? 'Recordings' : 'No recordings yet', 48, 88, 28, '#ffffff', { bold: true });
    if (l.length > per) cv.text((s.sel + 1) + ' / ' + l.length, 420, 88, 22, t.dim, { align: 'right' });
    if (!l.length) ['Brake hard, or press Save:', 'the last minute is kept here'].forEach((x, i) => K.text(cv, x, 48, 150 + i * 34, 23, t.dim, { max: 380 }));
    l.slice(first, first + per).forEach((e, k) => {
        const i = first + k, y = 106 + k * h, mid = y + h / 2, c = kindColor(t, e.kind);
        if (i === s.sel) K.blade(cv, 32, y + 3, 404, h - 6); else K.hair(cv, 48, y + h, 372, 0.17);
        K.glow(cv, 60, mid, 18, c, 0.5); cv.circle(60, mid, 6, c);
        K.text(cv, KIND[e.kind] || e.kind, 84, mid - 2, 24, '#ffffff', { bold: true, max: 250 });
        cv.text(when(e.at), 84, mid + 22, 20, t.dim);
        cv.text(Math.round(e.ms / 1000) + ' s', 420, mid + 9, 22, t.dim, { align: 'right' });
        if (cv.own) cv.target(32, y + 3, 404, h - 6, () => s.pick(i), 'rec' + i, 0, 'line');
    });
    G.button(cv, t, 48, 454 + ex, 372, 46, s.busy ? 'Saving' : 'Save last 60 s', s.save, { key: 'bb-mark', primary: true, busy: !!s.busy });

    const r = s.replay, e = r && r.e;
    if (!e) return;
    const c = kindColor(t, e.kind), err = e.error || (r.d && r.d.error);
    K.glow(cv, 580, 80, 150, c, 0.18);
    const w = K.text(cv, KIND[e.kind] || e.kind, 492, 92, 38, c, { bold: true });
    cv.text(when(e.at), 512 + w, 92, 24, t.dim);
    if (err) { K.text(cv, K.fill('Could not read it: {n}', { n: err }), 492, 160, 24, t.crit, { max: 1060 }); return; }
    if (!r.rows.length) return;
    // the best of the recording; at any other moment than its start, the values there
    const sm = r.d.sum, at = r.pos > r.x0 + 0.05, x = at ? rowAt(r.rows, e.at + r.pos * 1000) : null, f = (v, d, u) => (isNum(v) ? v.toFixed(d) + ' ' + u : '--');
    const kw = x && isNum(x.torque) && isNum(x.rpm) ? Math.max(0, x.torque * x.rpm / 9549) : null, brk = x && isNum(x.gLong) && x.gLong < 0;
    (at ? [['Speed', f(spd(s, x.speed), 0, unit(s))], [brk ? 'Braking' : 'Accelerating', f(isNum(x.gLong) ? Math.abs(x.gLong) : null, 2, 'g')], ['Sideways', f(isNum(x.gLat) ? Math.abs(x.gLat) : null, 2, 'g')], ['Power', f(kw, 0, 'kW')], ['Engine', f(x.rpm, 0, 'rpm')]]
        : [['Top speed', f(spd(s, sm.vmax), 0, unit(s))], ['Hardest braking', f(isNum(sm.brake) ? -sm.brake : null, 2, 'g')], ['Most g', f(sm.gMax, 2, 'g')], ['Most power', f(sm.kwMax, 0, 'kW')]])
        .forEach(([name, v], i) => { const cx = 492 + i * 216; K.text(cv, name, cx, 128, 21, t.dim, { max: 205 }); cv.text(v, cx, 160, 30, t.text, { font: 'bold' }); });
    const x0 = Math.floor(r.x0), x1 = Math.max(Math.ceil(r.x1), x0 + 1);
    charts(cv, t, 468, 176, 1108, 270 + ex, r.rows, { x0, x1, zero: e.at, mph: isMph(s), marker: e.kind === 'sport' ? null : 0, cursor: r.pos });
    const y = 456 + ex;
    G.button(cv, t, 492, y, 130, 46, r.playing ? 'Pause' : 'Play', r.play, { primary: true, key: 'bb-play' });
    G.segment(cv, t, 640, y, 270, 46, r.rates.map((q) => ({ label: rateText(q), on: q === r.rate, run: () => r.setRate(q), key: 'bb-rate-' + q })));
    G.slider(cv, t, 934, y - 28, 490, { value: r.x1 > r.x0 ? (r.pos - r.x0) / (r.x1 - r.x0) : 0, set: r.seek, key: 'bb-pos' });
    cv.text(sec(r.pos), 1556, y + 34, 32, t.text, { align: 'right', font: 'num' });
}

module.exports = { draw, parseCsv, summary, rowAt, KIND, when };

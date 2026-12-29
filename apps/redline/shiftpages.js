'use strict';
/**
 * shiftpages.js - Redline's shift timing pages (from Shift Lab, #253), each shown when switched on in Settings
 * ("More pages and data"); with all four off nothing is timed (main.js, feedLab):
 *
 *   Shift times    how long each gear change under load takes (average, the best marked), how far the rpm drops, the last ones
 *   Pull           how hard the car pushes in each gear across the revs (g), one line per gear, and each gear's best
 *   Kickdown       how fast the gearbox drops a gear when you floor it, per driving mode, how often it held the gear; the last ones
 *   Cold vs hot    upshift and kickdown times per band of gearbox oil temperature
 *
 *   draw(cv, t, which, s)   which = 'times' | 'pull' | 'kick' | 'cold';
 *                           s = { shifts, ratios, curves, perGear, minTorque, kicks, gb, clear }
 * Times are shown to 10 ms (the car's signals come 10 to 50 times a second); 'best' is the 10th percentile
 * (shiftlab.js), not one lucky reading.
 */
const G = require('./kit/gauges');
const K = require('./kit/look');
const { byMode, byBand, BANDS } = require('./kickdown');

const GEAR_COL = ['#ff5a5a', '#ffa23a', '#ffd84a', '#2fd27a', '#3ac8ff', '#7d8bff', '#c06bff', '#ff6fb5', '#ffffff', '#aaaaaa'];
const gc = (g) => GEAR_COL[(g - 1) % GEAR_COL.length];
const isNum = G.isNum;
const GO_COL = '#2fd27a';
const two = (n) => (n < 10 ? '0' : '') + n;
const when = (ms) => { const d = new Date(ms); return d.getDate() + '.' + two(d.getMonth() + 1) + '. ' + two(d.getHours()) + ':' + two(d.getMinutes()); };
const sp = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
/** A time in ms as shown: to the nearest 10 ms. */
const ms10 = (v) => String(Math.round(v / 10) * 10);
const hundred = (vs, least) => Math.max(least, Math.ceil(Math.max.apply(null, vs.filter(isNum).concat([0])) * 1.1 / 100) * 100);
const room = (cv) => G.pageBottom(cv) - G.BOTTOM;

/** The page's title and what it says, on the left. */
function head(cv, t, title, sub, color) {
    K.text(cv, title, 48, 96, 40, color || t.text, { bold: true, max: 1060 });
    if (sub) K.text(cv, sub, 48, 132, 23, t.dim, { max: 1060 });
}
/** Nothing measured yet: what to do, in the middle. */
function empty(cv, t, title, sub) {
    const y = 260 + room(cv) / 2;
    K.text(cv, title, 800, y, 42, t.text, { align: 'center', bold: true });
    K.text(cv, sub, 800, y + 48, 26, t.dim, { align: 'center' });
}
/** The last ones, in the tile on the right: rows of [name, sub, value, colour]. */
function lastOnes(cv, t, title, rows) {
    const ex = room(cv), y0 = 112, rh = (504 + ex - y0) / 6;
    K.tile(cv, 1152, 44, 424, 468 + ex);
    K.text(cv, title, 1176, 90, 28, t.text, { bold: true });
    rows.slice(0, 6).forEach((r, i) => {
        const y = y0 + i * rh, mid = y + rh / 2;
        if (i) K.hair(cv, 1168, y, 392, 0.14);
        K.text(cv, r[0], 1176, mid - 1, 25, '#ffffff', { bold: true });
        K.text(cv, r[1], 1176, mid + 23, 19, t.dim);
        K.text(cv, r[2], 1552, mid + 9, 27, r[3] || t.text, { align: 'right', bold: true });
    });
}
/** One thick bar per row: g = { name, sub, value, best, max, note, color }. */
function bars(cv, t, rows, y0, most) {
    const ex = room(cv), rh = Math.min(most || 84, (506 + ex - y0) / rows.length);
    rows.forEach((g, i) => {
        G.meter(cv, t, 24, y0 + i * rh, 1112, rh, { name: g.name, sub: g.sub, value: g.value, unit: 'ms', min: 0, max: g.max, last: i === rows.length - 1,
            color: g.color, barX: 260, barW: 640 });
        // the best: a green mark over the bar
        if (isNum(g.best)) cv.fillRect(260 + 640 * Math.min(1, g.best / g.max) - 2, y0 + i * rh + rh / 2 - Math.min(26, rh * 0.36) - 3, 4, Math.min(44, rh * 0.62), GO_COL);
    });
    return y0 + rows.length * rh;
}

function shiftsPage(cv, t, s) {
    const pg = s.perGear;
    if (!pg.length) { empty(cv, t, 'No shifts measured yet', 'Pull through the gears'); return; }
    const n = pg.reduce((a, p) => a + p.n, 0), avg = pg.reduce((a, p) => a + p.avgMs * p.n, 0) / n;
    head(cv, t, K.fill('Shifts in {n} ms', { n: ms10(avg) }), K.fill('Average of {n} shifts under load. Green: your best', { n }));
    const max = hundred(pg.map((p) => p.avgMs), 300);
    bars(cv, t, pg.map((p) => ({ name: p.from + ' - ' + p.to, sub: '-' + sp(p.avgDrop) + ' rpm', value: Math.round(p.avgMs / 10) * 10, best: p.bestMs, max })), 146);
    lastOnes(cv, t, 'Last shifts', s.shifts.map((x) => [x.from + ' - ' + x.to, when(x.at) + '  ' + Math.round(x.kmh || 0) + ' km/h', ms10(x.ms) + ' ms']));
    // Clear (pressed twice); the ratios stay
    if (s.clear) G.button(cv, t, 956, 56, 180, 46, 'Clear', s.clear, { confirm: true, key: 'redline-lab-clear' });
}

function pullPage(cv, t, s) {
    const cur = s.curves, gl = Object.keys(cur).map(Number).filter((g) => cur[g].length > 1).sort((a, b) => a - b), ex = room(cv);
    if (!gl.length) { empty(cv, t, 'No pull measured yet', 'Pull through the gears under load'); return; }
    const best = gl.map((g) => cur[g].reduce((m, p) => (p[1] > m[1] ? p : m), cur[g][0]));
    const most = best.reduce((a, b, i) => (b[1] > best[a][1] ? i : a), 0), top = Math.ceil(best[most][1] * 10 + 0.5) / 10;
    head(cv, t, K.fill('Strongest in gear {n}', { n: gl[most] }), 'Higher line: the car pushes you harder');
    G.chart(cv, t, 40, 150, 1080, 350 + ex, { xMin: 1000, xMax: 7500, xStep: 1000, xFmt: (v) => (v > 1000 ? String(v) : ''), yMin: 0, yMax: top, yStep: top > 0.6 ? 0.2 : 0.1,
        yFmt: (v) => v.toFixed(1), padLeft: 56, series: gl.map((g) => ({ pts: cur[g], color: gc(g), width: 4 })) });
    // each gear's best: its line's colour, the g, where
    K.tile(cv, 1152, 44, 424, 468 + ex);
    K.text(cv, 'Most g in each gear', 1176, 90, 28, t.text, { bold: true });
    const y0 = 108, rh = Math.min(66, (504 + ex - y0) / gl.length);
    gl.forEach((g, i) => {
        const mid = y0 + (i + 0.5) * rh;
        if (i) K.hair(cv, 1168, y0 + i * rh, 392, 0.14);
        cv.roundRect(1176, mid - 11, 8, 22, 3, gc(g));
        K.text(cv, String(g), 1200, mid + 9, 27, '#ffffff', { bold: true });
        K.text(cv, sp(best[i][0]) + ' rpm', 1390, mid + 8, 21, t.dim, { align: 'right' });
        K.text(cv, best[i][1].toFixed(2) + ' g', 1552, mid + 9, 27, i === most ? GO_COL : t.text, { align: 'right', bold: true });
    });
}

const MODE_NAME = { sport: 'Sport', comfort: 'Comfort', eco: 'Eco Pro', hybrid: 'Hybrid', other: 'Mode not sent' };

function kickPage(cv, t, s) {
    const kicks = s.kicks || [], modes = byMode(kicks);
    if (!kicks.length) { empty(cv, t, 'No kickdown seen yet', 'Floor it from part throttle above 15 km/h'); return; }
    const done = modes.filter((m) => isNum(m.avgMs)).sort((a, b) => a.avgMs - b.avgMs), max = hundred(done.map((m) => m.avgMs), 400);
    head(cv, t, done.length ? K.fill('{n} drops a gear fastest', { n: K.fill(MODE_NAME[done[0].mode], {}) }) : 'Every kickdown kept its gear',
        kicks.some((k) => k.est) ? 'From flooring it to the lower gear, estimated from the engine torque' : 'From flooring it to the lower gear. Green: your best');
    bars(cv, t, modes.map((m) => ({ name: MODE_NAME[m.mode], sub: m.held ? K.fill('Kept the gear {n}x', { n: m.held }) : null,
        value: isNum(m.avgMs) ? Math.round(m.avgMs / 10) * 10 : null, best: m.bestMs, max })), 150, 100);
    lastOnes(cv, t, 'Last kickdowns', kicks.map((k) => [k.kind === 'held' ? K.fill('Stayed in {n}', { n: k.from }) : k.from + ' - ' + k.to,
        when(k.at) + '  ' + k.kmh + ' km/h', isNum(k.doneMs) ? ms10(k.doneMs) + ' ms' : '--', isNum(k.doneMs) ? null : t.warn]));
}

const BAND_COL = { cold: '#3ac8ff', cool: '#7d8bff', warm: '#2fd27a', hot: '#ffa23a' };
const BAND_NAME = { cold: 'Cold', cool: 'Cool', warm: 'Warm', hot: 'Hot' };
const BAND_TXT = { cold: '< 40 °C', cool: '40 - 70 °C', warm: '70 - 90 °C', hot: '> 90 °C' };

function coldPage(cv, t, s) {
    const shifts = (s.shifts || []).filter((x) => isNum(x.gb) && isNum(x.ms)), kicks = (s.kicks || []).filter((k) => isNum(k.gb) && isNum(k.doneMs));
    if (!shifts.length && !kicks.length) { empty(cv, t, isNum(s.gb) ? 'No shifts measured yet' : 'The car sends no gearbox oil temperature', 'Pull through the gears'); return; }
    const up = byBand(shifts, 'ms'), kb = byBand(kicks, 'doneMs'), warm = up.find((b) => b.band === 'warm'), cold = up.find((b) => isNum(b.avgMs) && b.band !== 'warm');
    const more = warm && isNum(warm.avgMs) && cold ? Math.round((cold.avgMs / warm.avgMs - 1) * 100) : null;
    head(cv, t, more === null ? 'Shift time by oil temperature' : more > 4 ? K.fill('Cold oil: shifts take {n} % longer', { n: more }) : 'Cold oil makes no difference', 'Upshifts and kickdowns at each gearbox temperature');
    const max = hundred(up.concat(kb).map((b) => b.avgMs), 300), ex = room(cv), y0 = 156, rh = (506 + ex - y0) / BANDS.length;
    K.text(cv, 'Upshift', 860, 132, 21, t.dim, { align: 'right' });
    K.text(cv, 'Kickdown', 1552, 132, 21, t.dim, { align: 'right' });
    BANDS.forEach((b, i) => {
        const y = y0 + i * rh, c = BAND_COL[b[0]];
        if (i) K.hair(cv, 32, y, 1536, 0.17);
        const row = (x, w, v) => {
            G.segBar(cv, t, x, y + rh / 2 - 15, w, 30, { panel: false, value: v.avgMs, min: 0, max, step: max / 5, color: c });
            cv.text(isNum(v.avgMs) ? ms10(v.avgMs) : '--', x + w + 110, y + rh / 2 + 15, 42, isNum(v.avgMs) ? t.text : t.dim, { align: 'right', font: 'num' });
            K.text(cv, 'ms', x + w + 118, y + rh / 2 + 15, 22, t.dim);
        };
        K.text(cv, BAND_NAME[b[0]], 48, y + rh / 2 - 2, 28, c, { bold: true });
        K.text(cv, BAND_TXT[b[0]], 48, y + rh / 2 + 25, 21, t.dim);
        row(230, 500, up[i]);
        row(960, 440, kb[i]);
    });
}

function draw(cv, t, which, s) { ({ pull: pullPage, kick: kickPage, cold: coldPage }[which] || shiftsPage)(cv, t, s); }

module.exports = { draw, gc, when, PAGES: ['Shift times', 'Pull', 'Kickdown', 'Cold vs hot'], WHICH: ['times', 'pull', 'kick', 'cold'] };

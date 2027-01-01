'use strict';
/**
 * shiftpages.js - Redline's shift timing pages (from Shift Lab, #253), each shown when switched on in Settings
 * ("More pages and data"); shifts and kickdowns are timed either way (main.js, feedLab):
 *
 *   Shift times    how long each gear change under load takes (average, the best marked), how far the rpm drops, the last ones
 *   Pull           how hard the car pushes in each gear across the revs (g), one line per gear, each gear's best and its ratio
 *   Kickdown       how fast the gearbox drops a gear when you floor it, per driving mode, how often it held the gear; the
 *                  newest one as a timeline; the last ones
 *   Cold vs hot    every upshift against the gearbox oil temperature, and per temperature band with the kickdowns
 *
 *   draw(cv, t, which, s)   which = 'times' | 'pull' | 'kick' | 'cold';
 *                           s = { shifts, ratios, curves, perGear, minTorque, kicks, gb, clear }
 * Times are shown to 10 ms (the car's signals come 10 to 50 times a second); 'best' is the 10th percentile
 * (shiftlab.js), not one lucky reading.
 */
const G = require('./kit/gauges');
const K = require('./kit/look');
const { withAlpha } = require('./kit/canvas');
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
    K.text(cv, title, 48, 96, 40, color || t.text, { bold: true, max: 740 });
    if (sub) K.text(cv, sub, 48, 132, 23, t.dim, { max: 940 });
}
/** Nothing measured yet: what to do, in the middle. */
function empty(cv, t, title, sub) {
    const y = 260 + room(cv) / 2;
    K.text(cv, title, 800, y, 42, t.text, { align: 'center', bold: true });
    K.text(cv, sub, 800, y + 48, 26, t.dim, { align: 'center' });
}
const LX = 1016, BAR_X = 220, BAR_W = 540;       // the last ones' tile starts here; the bars left of it
/** The last ones, in the tile on the right. A row: [name, when, middle, under it, value, under it, value's colour, middle's colour]. */
function lastOnes(cv, t, title, rows) {
    const ex = room(cv), y0 = 100, rh = (508 + ex - y0) / 8;
    K.tile(cv, LX, 44, 1576 - LX, 468 + ex);
    K.text(cv, title, LX + 24, 86, 26, t.text, { bold: true });
    rows.slice(0, 8).forEach((r, i) => {
        const y = y0 + i * rh, mid = y + rh / 2;
        if (i) K.hair(cv, LX + 16, y, 1560 - LX - 16, 0.14);
        K.text(cv, r[0], LX + 24, mid - 2, 23, '#ffffff', { bold: true });
        K.text(cv, r[1], LX + 24, mid + 19, 18, t.dim);
        K.text(cv, r[2], LX + 400, mid - 2, 21, r[7] || t.text, { align: 'right' });
        K.text(cv, r[3], LX + 400, mid + 19, 18, t.dim, { align: 'right' });
        K.text(cv, r[4], 1552, mid - 2, 24, r[6] || t.text, { align: 'right', bold: true });
        K.text(cv, r[5], 1552, mid + 19, 18, t.dim, { align: 'right' });
    });
}
/** One thick bar per row: g = { name, sub, value, best, max, note, color }. */
function bars(cv, t, rows, y0, most, y1) {
    const rh = Math.min(most || 84, ((y1 || 506 + room(cv)) - y0) / rows.length);
    rows.forEach((g, i) => {
        G.meter(cv, t, 24, y0 + i * rh, LX - 40, rh, { name: g.name, sub: g.sub, value: g.value, unit: 'ms', min: 0, max: g.max, last: i === rows.length - 1,
            color: g.color, barX: BAR_X, barW: BAR_W });
        // the best: a green mark over the bar
        if (isNum(g.best)) cv.fillRect(BAR_X + BAR_W * Math.min(1, g.best / g.max) - 2, y0 + i * rh + rh / 2 - Math.min(26, rh * 0.36) - 3, 4, Math.min(44, rh * 0.62), GO_COL);
        if (isNum(g.best)) K.text(cv, ms10(g.best), BAR_X + BAR_W + 16, y0 + i * rh + rh / 2 + 8, 21, GO_COL);
    });
    return y0 + rows.length * rh;
}

function shiftsPage(cv, t, s) {
    const pg = s.perGear;
    if (!pg.length) { empty(cv, t, 'No shifts measured yet', 'Pull through the gears'); return; }
    const n = pg.reduce((a, p) => a + p.n, 0), avg = pg.reduce((a, p) => a + p.avgMs * p.n, 0) / n;
    head(cv, t, K.fill('Shifts in {n} ms', { n: ms10(avg) }), K.fill('{n} shifts under load (over {m} Nm or 0.08 g). Green: your best', { n, m: s.minTorque }));
    const max = hundred(pg.map((p) => p.avgMs), 300);
    bars(cv, t, pg.map((p) => ({ name: p.from + ' - ' + p.to, sub: '-' + sp(p.avgDrop) + ' rpm  ' + p.n + 'x', value: Math.round(p.avgMs / 10) * 10, best: p.bestMs, max })), 146);
    lastOnes(cv, t, K.fill('Last shifts ({n})', { n: s.shifts.length }), s.shifts.map((x) => [x.from + ' - ' + x.to, when(x.at), sp(x.rpmBefore) + ' - ' + sp(x.rpmAfter) + ' rpm',
        Math.round(x.kmh || 0) + ' km/h', ms10(x.ms) + ' ms', isNum(x.gDip) ? K.fill('lowest {n} g', { n: x.gDip.toFixed(2) }) : '']));
    // Clear (pressed twice); the ratios stay
    if (s.clear) G.button(cv, t, 820, 56, 172, 46, 'Clear', s.clear, { confirm: true, key: 'redline-lab-clear' });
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
    K.text(cv, 'Most g in each gear', 1176, 84, 26, t.text, { bold: true });
    K.text(cv, 'rpm per km/h', 1430, 112, 18, t.dim, { align: 'right' });
    const y0 = 118, rh = Math.min(66, (504 + ex - y0) / gl.length);
    gl.forEach((g, i) => {
        const mid = y0 + (i + 0.5) * rh;
        if (i) K.hair(cv, 1168, y0 + i * rh, 392, 0.14);
        cv.roundRect(1176, mid - 11, 8, 22, 3, gc(g));
        K.text(cv, String(g), 1200, mid + 9, 27, '#ffffff', { bold: true });
        K.text(cv, sp(best[i][0]) + ' rpm', 1335, mid + 8, 21, t.dim, { align: 'right' });
        K.text(cv, isNum(s.ratios[g]) ? s.ratios[g].toFixed(1) : '--', 1430, mid + 8, 21, t.text, { align: 'right' });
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
    const held = kicks.filter((k) => k.kind === 'held').length, ex = room(cv), k = kicks.find((x) => x.kind === 'down' && isNum(x.doneMs));
    bars(cv, t, modes.map((m) => ({ name: MODE_NAME[m.mode], sub: m.held ? K.fill('Kept the gear {n}x', { n: m.held }) : null,
        value: isNum(m.avgMs) ? Math.round(m.avgMs / 10) * 10 : null, best: m.bestMs, max })), 150, 90, (k ? 396 : 506) + ex);
    if (k) timeline(cv, t, k, 410 + ex);
    lastOnes(cv, t, K.fill('{n} kickdowns, {m} held the gear', { n: kicks.length, m: held }), kicks.map((x) => [x.kind === 'held' ? K.fill('Stayed in {n}', { n: x.from }) : x.from + ' - ' + x.to,
        when(x.at) + '  ' + x.kmh + ' km/h', MODE_NAME[x.mode || 'other'], isNum(x.gb) ? K.fill('Gearbox {n}', { n: x.gb + ' °C' }) : '',
        isNum(x.doneMs) ? ms10(x.doneMs) + ' ms' : '--', isNum(x.startMs) ? K.fill('Revs up {n}', { n: ms10(x.startMs) + ' ms' }) : '', isNum(x.doneMs) ? null : t.warn]));
}
/** The newest downshift: the kick, the revs starting to rise, the lower gear. */
function timeline(cv, t, k, y) {
    const x0 = 48, w = 920, full = Math.max(600, Math.ceil(k.doneMs / 200) * 200 + 200), X = (ms) => x0 + w * ms / full, rise = isNum(k.startMs) ? X(k.startMs) : x0;
    K.hair(cv, 32, y - 8, 944, 0.17);
    K.text(cv, K.fill('Newest: {n}', { n: k.from + ' - ' + k.to }) + '  ' + K.fill(MODE_NAME[k.mode || 'other'], {}) + '  ' + k.kmh + ' km/h', x0, y + 18, 21, t.dim, { lit: true });
    cv.roundRect(x0, y + 34, w, 16, 4, withAlpha('#ffffff', 0.08));
    if (rise > x0) cv.roundRect(x0, y + 34, rise - x0, 16, 4, withAlpha(t.warn, 0.7));
    cv.roundRect(rise, y + 34, X(k.doneMs) - rise, 16, 4, G.hue(t));
    const mark = (x) => cv.roundRect(x - 2, y + 28, 4, 28, 2, '#ffffff'), end = K.fill('In gear {n}', { n: k.to }) + ': ' + ms10(k.doneMs) + ' ms', q = { font: 'label', literal: true };
    [x0 + 2, X(k.doneMs)].concat(isNum(k.startMs) ? [rise] : []).forEach(mark);
    K.text(cv, end, X(k.doneMs), y + 82, 21, t.text, { align: 'right', bold: true, lit: true });
    // the start of the rise, where it doesn't run into the end's words
    const up = K.fill('Revs up {n}', { n: ms10(k.startMs) + ' ms' });
    if (isNum(k.startMs) && x0 + cv.textWidth(up, 21, q) < X(k.doneMs) - cv.textWidth(end, 21, q) - 40) K.text(cv, up, x0, y + 82, 21, t.dim, { lit: true });
}

const BAND_COL = { cold: '#3ac8ff', cool: '#7d8bff', warm: '#2fd27a', hot: '#ffa23a' };
const BAND_NAME = { cold: 'Cold', cool: 'Cool', warm: 'Warm', hot: 'Hot' };
const BAND_TXT = { cold: '< 40 °C', cool: '40 - 70 °C', warm: '70 - 90 °C', hot: '> 90 °C' };

function coldPage(cv, t, s) {
    const shifts = (s.shifts || []).filter((x) => isNum(x.gb) && isNum(x.ms)), kicks = (s.kicks || []).filter((k) => isNum(k.gb) && isNum(k.doneMs));
    const now = () => { if (isNum(s.gb)) K.text(cv, K.fill('Gearbox now {n}', { n: s.gb + ' °C' }), 1552, 96, 28, t.text, { align: 'right', bold: true }); };
    if (!shifts.length && !kicks.length) { empty(cv, t, isNum(s.gb) ? 'No shifts measured yet' : 'The car sends no gearbox oil temperature', 'Pull through the gears'); now(); return; }
    const up = byBand(shifts, 'ms'), kb = byBand(kicks, 'doneMs'), warm = up.find((b) => b.band === 'warm'), cold = up.find((b) => isNum(b.avgMs) && b.band !== 'warm');
    const more = warm && isNum(warm.avgMs) && cold ? Math.round((cold.avgMs / warm.avgMs - 1) * 100) : null;
    head(cv, t, more === null ? 'Shift time by oil temperature' : more > 4 ? K.fill('Cold oil: shifts take {n} % longer', { n: more }) : 'Cold oil makes no difference', 'Upshifts and kickdowns at each gearbox temperature');
    now();
    const max = hundred(up.concat(kb).map((b) => b.avgMs), 300), ex = room(cv);
    // every upshift: a dot in its gear's colour; a line for each band's average
    const c = G.chart(cv, t, 40, 150, 760, 350 + ex, { padLeft: 56, xMin: 0, xMax: 120, xStep: 20, xUnit: '°C', yMin: 0, yMax: hundred(shifts.map((x) => x.ms), 300), series: [],
        empty: shifts.length ? null : 'No shifts measured yet' });
    up.forEach((b) => {
        const a = c.X(Math.max(0, b.lo)), z = c.X(Math.min(120, b.hi));
        cv.fillRect(a, c.py, z - a, c.ph, withAlpha(BAND_COL[b.band], 0.07));
        if (isNum(b.avgMs)) cv.fillRect(a + 4, Math.round(c.Y(b.avgMs)), z - a - 8, 3, BAND_COL[b.band]);
    });
    shifts.forEach((x) => cv.circle(c.X(G.clamp(x.gb, 0, 120)), c.Y(x.ms), 6, withAlpha(gc(x.to), 0.85)));
    // each band: upshifts over kickdowns, how many of each
    K.tile(cv, 832, 124, 744, 388 + ex);
    const y0 = 128, rh = (508 + ex - y0) / BANDS.length;
    BANDS.forEach((b, i) => {
        const y = y0 + i * rh, col = BAND_COL[b[0]];
        if (i) K.hair(cv, 848, y, 712, 0.17);
        K.text(cv, BAND_NAME[b[0]], 856, y + rh / 2 - 2, 28, col, { bold: true });
        K.text(cv, BAND_TXT[b[0]], 856, y + rh / 2 + 25, 21, t.dim);
        [['Upshift', up[i], col], ['Kickdown', kb[i], withAlpha(col, 0.55)]].forEach(([name, v, bc], j) => {
            const m = y + rh * (j ? 0.73 : 0.29);
            K.text(cv, name, 1010, m + 7, 20, t.dim);
            G.segBar(cv, t, 1120, m - 8, 250, 16, { panel: false, value: v.avgMs, min: 0, max, step: max, color: bc });
            K.text(cv, isNum(v.avgMs) ? ms10(v.avgMs) + ' ms' : '--', 1490, m + 9, 25, isNum(v.avgMs) ? t.text : t.dim, { align: 'right', bold: true });
            if (v.n) K.text(cv, v.n + 'x', 1552, m + 8, 20, t.dim, { align: 'right' });
        });
    });
}

function draw(cv, t, which, s) { ({ pull: pullPage, kick: kickPage, cold: coldPage }[which] || shiftsPage)(cv, t, s); }

module.exports = { draw, gc, when, PAGES: ['Shift times', 'Pull', 'Kickdown', 'Cold vs hot'], WHICH: ['times', 'pull', 'kick', 'cold'] };

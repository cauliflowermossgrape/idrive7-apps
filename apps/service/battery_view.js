'use strict';
/**
 * battery_view.js - Service's Battery tab, two views (the voltage is read while this page shows, battery_read.js):
 *
 *   Today          the three numbers of this wake (resting, lowest seen while starting, charging), each on its own
 *                  scale with good / weak / low bands, and this wake's voltage as a chart with the start marked
 *   History        resting and starting voltage over the last starts with a trend line, and a verdict in plain words
 *
 *   draw(cv, t, view, s)   view 'today' | 'history'   s = { live: { v, t, soc }, phase, cur, trace, startAt, entries, every, source, demo, now }
 *   verdict(entries)       { word, color: 'go' | 'warn' | 'crit' | 'dim', lines: [..] }
 *
 * The bands are general guidance for a 12 V lead-acid or AGM battery, not BMW's own limits.
 */
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');
const { trend } = require('./battery_log');

const K = require('./kit/look');
const GO = '#2fd27a';
const isNum = (x) => typeof x === 'number' && isFinite(x);
const two = (n) => (n < 10 ? '0' : '') + n;
const dd = (ms) => { const d = new Date(ms); return two(d.getDate()) + '.' + two(d.getMonth() + 1) + '.'; };
const V = (v, d) => (isNum(v) ? v.toFixed(d == null ? 2 : d) : '--');

// [from, to, word, colour key]
const SCALES = {
    rest: { min: 11.6, max: 13.0, bands: [[11.6, 12.2, 'Low', 'crit'], [12.2, 12.5, 'Weak', 'warn'], [12.5, 13.0, 'Good', 'go']],
        say: { LOW: 'Low after standing: charge it or have it tested', WEAK: 'A little low after standing', GOOD: 'Holds its charge well while parked' } },
    crank: { min: 8.5, max: 12.0, bands: [[8.5, 9.6, 'Low', 'crit'], [9.6, 10.0, 'Weak', 'warn'], [10.0, 12.0, 'Good', 'go']],
        say: { LOW: 'Dips deep while starting: a weak battery or a cold one', WEAK: 'Dips quite far while starting', GOOD: 'Starts the engine without a deep dip' } },
    run: { min: 12.0, max: 15.5, bands: [[12.0, 12.4, 'Low', 'crit'], [12.4, 13.2, 'Resting', 'go'], [13.2, 15.0, 'Charging', 'go'], [15.0, 15.5, 'High', 'crit']],
        say: { LOW: 'Not charging: have the alternator checked', RESTING: 'BMW lets the battery rest while cruising: normal', CHARGING: 'The alternator charges the battery', HIGH: 'Charging voltage high: have it checked' } },
};
const colorOf = (t, k) => (k === 'go' ? GO : k === 'warn' ? t.warn : k === 'crit' ? t.crit : t.dim);
const band = (sc, v) => (isNum(v) ? sc.bands.find((b) => v < b[1]) || sc.bands[sc.bands.length - 1] : null);

/* One reading as a dial with its bands, the word for it and what it means under it. */
function reading(cv, t, i, title, key, v) {
    const sc = SCALES[key], b = band(sc, v), c = b ? colorOf(t, b[3]) : t.dim, x = 24 + i * 524, w = 504, ex = (cv.extra || 0);
    G.panel(cv, t, x, 44, w, 326 + ex / 2, title);
    G.dial(cv, t, x + w / 2, 206 + ex / 4, 106, { value: v, text: V(v), unit: 'V', min: sc.min, max: sc.max, color: c, ends: false, scaleDecimals: 1,
        zones: sc.bands.filter((z) => z[3] !== 'go').map((z) => ({ from: z[0], to: z[1], color: z[3] })) });
    K.text(cv, b ? b[2] : 'Not read yet', x + w / 2, 318 + ex / 3, 27, c, { align: 'center', bold: true });
    if (b) K.text(cv, sc.say[b[2].toUpperCase()], x + w / 2, 344 + ex / 3, 20, t.dim, { align: 'center', max: w - 30 });
    // the limits between its bands
    K.text(cv, sc.bands.map((z, k) => K.pieces(z[2]) + ' ' + (k ? '>' : '<') + ' ' + (k ? z[0] : z[1]).toFixed(1)).join('   '), x + w / 2, 364 + ex / 2, 17, t.dim, { align: 'center', max: w - 30, lit: true });
}

function today(cv, t, s) {
    const live = s.live, c = s.cur || {}, last = s.entries[s.entries.length - 1];
    // this wake's values, else the last start's
    const from = isNum(c.rest) || isNum(c.crank) || c.runs && c.runs.length ? null : last;
    const runNow = c.runs && c.runs.length ? c.runs.slice().sort((a, b) => a - b)[c.runs.length >> 1] : null;
    reading(cv, t, 0, 'Resting', 'rest', from ? from.rest : c.rest);
    reading(cv, t, 1, 'Starting', 'crank', from ? from.crank : c.crank);
    reading(cv, t, 2, 'Running', 'run', from ? from.run : runNow);
    const ex = G.pageBottom(cv) - G.BOTTOM, y = 384 + ex / 2, tr = s.trace || [], now = s.now, span = 10 * 60;
    K.text(cv, 'Now', 48, y + 40, 22, t.dim); K.text(cv, isNum(live.v) ? V(live.v) + ' V' : s.source ? '-- V' : 'Looking for the voltage', 48, y + 84, 40, isNum(live.v) ? '#ffffff' : t.dim, { bold: true, max: 250 });
    const PH = { rest: isNum(c.rest) ? 'Engine off: waiting for the start' : 'Engine off: reading', crank: 'Starting: watching the dip', run: 'Engine running: reading', done: 'This start is saved' };
    K.text(cv, PH[s.phase] || '', 100, y + 40, 20, t.dim, { max: 220 });
    const more = from ? K.pieces('Above: last start') + ' ' + dd(from.at) : '';
    if (more) K.text(cv, more, 48, y + 108, 20, t.dim, { lit: true, max: 262 });
    if (isNum(live.soc)) K.text(cv, K.pieces('Charge') + ' ' + Math.round(live.soc) + ' %', 48, y + 130, 20, t.dim, { lit: true });
    const ch = G.chart(cv, t, 310, y + 4, 1260, 122 + ex / 2, { xMin: -span, xMax: 0, yMin: 9, yMax: 15, yStep: 3, xStep: 120,
        xFmt: (x) => (x === 0 ? 'now' : Math.round(x / 60) + ' min'), yFmt: (q) => q.toFixed(0) + ' V', padLeft: 60,
        series: [{ pts: tr.map((q) => [(q.t - now) / 1000, q.v]), color: t.accent, width: 3, fill: 0.12 }], empty: 'No readings yet' });
    if (isNum(s.startAt) && now - s.startAt < span * 1000) {
        const mx = Math.round(ch.X((s.startAt - now) / 1000));
        cv.fillRect(mx - 1, ch.py, 2, ch.ph, withAlpha('#ffffff', 0.6));
        K.text(cv, 'Engine start', mx + 8, ch.py + ch.ph - 8, 18, t.text);
    }
}

function verdict(entries) {
    const rest = entries.map((e) => e.rest).filter(isNum), crank = entries.map((e) => e.crank).filter(isNum);
    if (rest.length < 3 && crank.length < 3) return { word: 'Not enough starts yet', color: 'dim', lines: ['A few starts with this page open give a first picture, ten a good one.'] };
    const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length, last = (a) => a.slice(-5);
    const r = rest.length ? avg(last(rest)) : null, k = crank.length ? avg(last(crank)) : null;
    const tr = trend(entries.map((e) => e.rest)), per10 = tr ? tr.slope * 10 : 0;
    const lines = [];
    if (isNum(r)) lines.push('Resting, the last 5 starts: ' + r.toFixed(2) + ' V on average.');
    if (isNum(k)) lines.push('Lowest seen while starting: ' + k.toFixed(2) + ' V on average.');
    if (tr) lines.push(Math.abs(per10) < 0.02 ? 'Resting voltage steady over the starts.' : 'Resting voltage ' + (per10 < 0 ? 'falls' : 'rises') + ' about ' + Math.abs(per10 * 1000).toFixed(0) + ' mV every 10 starts.');
    let word = 'Healthy', color = 'go';
    if ((isNum(r) && r < 12.2) || (isNum(k) && k < 9.6)) { word = 'Have it tested'; color = 'crit'; lines.push('Before winter or a long trip, have the battery tested.'); }
    else if ((isNum(r) && r < 12.5) || (isNum(k) && k < 10.0) || per10 < -0.05) { word = 'Watch it'; color = 'warn'; lines.push('Fine for now. Short trips and long standing drain it: a long drive or a charger helps.'); }
    else lines.push('Nothing to do. Cold weather lowers every number a little.');
    const soc = entries.map((e) => e.soc).filter(isNum);
    if (soc.length) lines.push('Charge the car reported at the last start: ' + soc[soc.length - 1] + ' %.');
    return { word, color, lines };
}

function history(cv, t, s) {
    const l = s.entries.slice(-60);
    G.panel(cv, t, 24, 44, 1000, 468, 'The last starts (' + l.length + ')');
    const n = Math.max(2, l.length), xf = (x) => { const e = l[Math.round(x)]; return e ? dd(e.at) : ''; };
    const step = Math.max(1, Math.ceil(n / 6));
    const draw = (y, h, key, label, lo, hi, color) => {
        const vals = l.map((e) => e[key]), tr = trend(vals), sc = SCALES[key];
        K.text(cv, label, 48, y - 8, 20, color, { bold: true });
        G.chart(cv, t, 40, y, 968, h, { xMin: 0, xMax: n - 1, yMin: lo, yMax: hi, xStep: step, xFmt: xf, yFmt: (v) => v.toFixed(1) + ' V', padLeft: 60,
            marks: sc.bands.slice(1).map((b) => ({ y: b[0], color: colorOf(t, sc.bands[sc.bands.indexOf(b) - 1][3]), label: b[0].toFixed(1) + ' V' })),
            series: [
                { pts: vals.map((v, i) => [i, v]), color, width: 2.5 },
                tr && { pts: [[0, tr.at(0)], [n - 1, tr.at(n - 1)]], color: t.text, width: 2, dash: true },
            ].filter(Boolean), empty: 'The first starts show up here' });
    };
    draw(124, 160, 'rest', 'Resting, after standing', 11.6, 13.0, t.accent);
    draw(330, 160, 'crank', 'Lowest seen while starting', 8.5, 12.0, t.warn);
    const v = verdict(l), c = colorOf(t, v.color);
    G.panel(cv, t, 1040, 44, 536, 468, 'What it says');
    if (v.color === 'go') K.tick(cv, 1074, 134, 11, c); else cv.circle(1074, 134, 8, c);
    K.text(cv, v.word, 1098, 146, 34, c, { bold: true, max: 450 });
    // its lines, a little smaller where they would reach the note at the bottom
    const ex = G.pageBottom(cv) - G.BOTTOM, rowsAt = (z) => v.lines.map((line) => {
        const out = []; let row = '';
        K.pieces(line).split(' ').forEach((wd) => { if (row && cv.textWidth(row + ' ' + wd, z, { font: 'label', literal: true }) > 480) { out.push(row); row = ''; } row = row ? row + ' ' + wd : wd; });
        return row ? out.concat(row) : out;
    });
    const endOf = (z) => 204 + rowsAt(z).reduce((a, r) => a + r.length * (z + 8) + z - 10, 0);
    const z = [22, 20].find((q) => endOf(q) - 24 < 450 + ex) || 18;
    let y = 204;
    rowsAt(z).forEach((rows) => { rows.forEach((row) => { K.text(cv, row, 1064, y, z, t.text, { lit: true }); y += z + 8; }); y += z - 10; });
    ['General guidance for a 12 V battery,', 'not BMW\'s own limits.'].forEach((s1, i) => K.text(cv, s1, 1064, 478 + ex + i * 22, 18, t.dim, { max: 490 }));
}

function draw(cv, t, view, s) {
    if (view === 'history') history(cv, t, s);
    else today(cv, t, s);
}

module.exports = { draw, verdict, SCALES, band };

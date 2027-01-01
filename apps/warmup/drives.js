'use strict';
/**
 * drives.js - Warm-Up's Drives tab (issue #235, and Trip Recap folded in, #251), drawn for the modern theme (the
 * classic one: drives_classic.js), and what a trip and a comparison are: each drive summed up, compared, and what changed at a marked moment. Four views, chosen on the page (or with the Drives view button):
 *
 *   Drive          the drive going on now or the one chosen: six numbers, its speed over time, the most g each way,
 *                  and the lowest and highest oil, coolant and gearbox oil
 *   List           the latest drives in a table (start, length, km, average, the temperatures), km of each as bars
 *   Compare        the chosen drive against the one before it, or the average of the 10 drives before it (Settings;
 *                  a drive still going on is never part of it)
 *   Before / After the drives before a marked change (a service, a new part, tyres ...) against the drives after it,
 *                  each metric's change as a bar left or right of 0 over the band of normal variation, and the
 *                  biggest real changes in words on top (diff.js)
 *
 *   trip(record, trace) -> the drive as the views and diff.js use it (DriveLog keeps { at, ms, ch, s })
 *   draw(cv, t, s)   s = { view, list (trips, newest first), sel, compareWith, marks, markSel, kind, armed, now, T, tU,
 *                          csv, own, onView(i) }
 */
const G = require('./kit/gauges');
const K = require('./kit/look');
const { withAlpha } = require('./kit/canvas');
const D = require('./diff');

const VIEWS = ['Drive', 'List', 'Compare', 'Before / After'];
const GO = '#2fd27a', BAD = '#ff5a4f', GEAR_HOT = 125;
const isNum = (x) => typeof x === 'number' && isFinite(x);
const two = (n) => (n < 10 ? '0' : '') + n;
const hm = (ms) => { const d = new Date(ms); return two(d.getHours()) + ':' + two(d.getMinutes()); };
const day = (ms) => { const d = new Date(ms); return d.getDate() + '.' + (d.getMonth() + 1) + '.'; };
const dur = (s) => (isNum(s) ? (s >= 3600 ? Math.floor(s / 3600) + ' h ' + two(Math.floor(s % 3600 / 60)) : String(Math.round(s / 60))) : null);
const ceilTo = (v, s) => Math.max(s, Math.ceil(v / s) * s);

/** A DriveLog record as a trip: start, end, secs, km, speeds, g, power, the temperatures, warm-up, the speed trace. */
function trip(r, trace) {
    const s = r.s || {}, ch = r.ch || {}, c = (k, m) => (ch[k] && isNum(ch[k][m]) ? ch[k][m] : null);
    return { start: r.at, end: r.at + (r.ms || 0), secs: Math.round((r.ms || 0) / 1000), live: !!r.live, summed: !!r.s,
        km: isNum(s.km) ? s.km : null, moving: isNum(s.moving) ? s.moving : null, vAvg: isNum(s.vAvg) ? s.vAvg : null, vMax: isNum(s.vMax) ? s.vMax : null,
        gFwd: isNum(s.gFwd) ? s.gFwd : null, gBrake: isNum(s.gBrake) ? s.gBrake : null, gSide: isNum(s.gSide) ? s.gSide : null,
        brakes: isNum(s.brakes) ? s.brakes : null, kwMax: isNum(s.kwMax) ? s.kwMax : null, warm: isNum(s.warm) ? s.warm : null,
        oilMin: c('oil', 'min'), oilMax: c('oil', 'max'), coolMin: c('coolant', 'min'), coolMax: c('coolant', 'max'),
        gbMin: c('gearbox', 'min'), gbMax: c('gearbox', 'max'), trace: trace || [] };
}

/** The view switch at the top: tabs to tap on the full-screen layout, else the view's name. */
function viewRow(cv, t, s) {
    const l = VIEWS.slice(0, s.views);
    if (s.own && G.segment(cv, t, 24, 52, l.length * 170, 44, l.map((v, i) => ({ label: v, on: i === s.view, key: 'dview' + i, run: () => s.onView(i) })))) return;
    cv.text(VIEWS[s.view], 32, 82, 24, t.text, { font: 'bold', spacing: 0.3 });
}

/** The lowest to highest of a temperature on a thick 0 to 150 deg C bar, its hot end tinted. */
function range(cv, t, s, x, y, w, label, lo, hi, col, hotAt) {
    const has = isNum(lo) && isNum(hi), X = (v) => x + w * G.clamp(v / 150, 0, 1), hot = has && hi > hotAt, c = hot ? t.crit : col;
    K.text(cv, label, x, y, 23, t.dim);
    cv.text(has ? Math.round(s.T(lo)) + ' - ' + Math.round(s.T(hi)) + s.tU() : '--', x + w, y, 27, hot ? t.crit : has ? t.text : t.dim, { align: 'right', font: 'bold' });
    cv.roundRect(x, y + 14, w, 24, 4, withAlpha('#ffffff', 0.08));
    cv.fillRect(X(hotAt), y + 14, x + w - X(hotAt), 24, withAlpha(t.crit, 0.22));
    if (!has) return;
    const a = X(lo), b = Math.max(a + 8, X(hi));
    cv.roundRect(a, y + 14, b - a, 24, 4, c);
    K.glow(cv, b, y + 26, 34, c, 0.5); cv.fillRect(b - 2, y + 10, 4, 32, '#ffffff');
}

function speedChart(cv, t, x, y, w, h, d) {
    const tr = (d.trace || []).map((v, i) => [i * 10 / 60, v]);
    const mins = Math.max(1, (tr.length - 1) * 10 / 60);
    const top = ceilTo(Math.max(40, (d.vMax || 0) * 1.1), 40);
    G.chart(cv, t, x, y, w, h, { xMin: 0, xMax: mins, yMin: 0, yMax: top, xUnit: 'min', padTop: 20,
        marks: isNum(d.vAvg) ? [{ y: d.vAvg, color: GO }] : [],
        series: [{ pts: tr, color: G.hue(t), width: 3, fill: 0.16 }],
        empty: d.summed ? 'The speed line appears after the first minute' : 'Only the temperatures were recorded' });
    cv.text('km/h', x + 44, y + 8, 19, t.dim, { align: 'right', font: 'bold' });
}

/** nothing recorded yet, over the whole page */
function none(cv, t, s) {
    K.text(cv, s.empty || 'Recorded from the next engine start', 800, 290, 32, t.text, { align: 'center', bold: true });
}
const title = (d) => (d.live ? 'Now  ·  ' : '') + day(d.start) + '  ' + hm(d.start) + ' - ' + (d.live ? '' : hm(d.end));

/* Drive: the one going on now or the one chosen. */
function drive(cv, t, s) {
    const d = s.list[s.sel], ex = G.pageBottom(cv) - G.BOTTOM, one = (v, u, k) => (isNum(v) ? v.toFixed(k || 0) + ' ' + u : '--');
    if (!d) return none(cv, t, s);
    const y0 = 110, facts = [
        ['Time', d.secs >= 3600 ? dur(d.secs) : dur(d.secs) + ' min'],
        isNum(d.moving) && d.secs ? ['Moving', Math.round(100 * d.moving / d.secs) + ' %'] : null,
        ['Average', one(d.vAvg, 'km/h')],
        ['Top speed', one(d.vMax, 'km/h')],
        ['Most power', isNum(d.kwMax) ? Math.round(d.kwMax) + ' kW  ·  ' + Math.round(d.kwMax * 1.36) + ' hp' : '--'],
        ['Hard brakes', isNum(d.brakes) ? String(d.brakes) : '--', d.brakes ? 'warn' : null],
    ].filter(Boolean);
    if (isNum(d.warm)) facts.push(['Oil warm after', Math.round(d.warm / 60) + ' min']);
    K.tile(cv, 24, y0, 452, 402 + ex);
    K.text(cv, title(d), 56, y0 + 38, 23, d.live ? GO : t.dim, { lit: !d.live });
    const kw = cv.text(isNum(d.km) ? d.km.toFixed(1) : '--', 56, y0 + 100, 60, isNum(d.km) ? t.text : t.dim, { font: 'num' });
    cv.text('km', 66 + kw, y0 + 100, 28, t.dim);
    const h = (402 + ex - 128) / Math.max(6, facts.length);
    facts.forEach((f, i) => G.fact(cv, t, 56, y0 + 128 + (i + 0.55) * h, 388, f[0], f[1], f[2]));
    speedChart(cv, t, 500, y0 + 12, 1076, 250 + ex, d);
    // the most g each way
    const g = [['Accelerating', d.gFwd], ['Braking', d.gBrake], ['Sideways', d.gSide]].filter((q) => isNum(q[1])).map((q) => K.pieces(q[0]) + ' ' + q[1].toFixed(2) + ' g');
    if (g.length) K.text(cv, K.pieces('Most g') + ':  ' + g.join('  ·  '), 1568, y0 + 20, 22, t.text, { align: 'right', lit: true });
    const w = 336, y = 424 + ex;
    range(cv, t, s, 508, y, w, 'Engine oil', d.oilMin, d.oilMax, G.hue(t), 125);
    range(cv, t, s, 508 + w + 28, y, w, 'Coolant', d.coolMin, d.coolMax, G.hue(t), 118);
    range(cv, t, s, 508 + 2 * (w + 28), y, w, 'Gearbox oil', d.gbMin, d.gbMax, G.hue(t), GEAR_HOT);
}

/* List: a drive a row; the chosen one opens. */
function list(cv, t, s) {
    const l = s.list, ex = G.pageBottom(cv) - G.BOTTOM;
    if (!l.length) return none(cv, t, s);
    const cols = [[56, 'Start'], [260, 'Time'], [400, 'Distance'], [700, 'Average'], [860, 'Engine oil'], [1100, 'Coolant'], [1340, 'Gearbox oil']], y0 = 142;
    cols.forEach(([x, lab]) => K.text(cv, lab, x, 130, 21, t.dim));
    // the distance as a bar too, and what the latest came to
    const last = l.slice(0, 12), most = Math.max(1, ...l.map((d) => d.km || 0));
    K.text(cv, K.fill('{n} km in {m} drives', { n: Math.round(last.reduce((a, d) => a + (d.km || 0), 0)), m: last.length }), 500, 130, 21, t.dim, { max: 190 });
    const rg = (lo, hi) => (isNum(lo) ? Math.round(s.T(lo)) + ' - ' + Math.round(s.T(hi)) + s.tU() : '--');
    const h = 60, per = Math.floor((512 + ex - y0) / h), first = Math.max(0, Math.min(s.sel - per + 1, l.length - per));
    l.slice(first, first + per).forEach((d, k) => {
        const i = first + k, top = y0 + k * h, y = top + 39, put = (x, str, c) => cv.text(str, x, y, 26, c || t.text, { font: i === s.sel ? 'bold' : 'label' });
        if (i === s.sel) K.blade(cv, 24, top + 2, 1552, h - 4); else K.hair(cv, 40, top + h, 1500, 0.17);
        put(56, day(d.start) + '  ' + hm(d.start), d.live ? GO : null);
        put(260, d.secs >= 3600 ? dur(d.secs) : dur(d.secs) + ' min');
        put(400, isNum(d.km) ? d.km.toFixed(1) + ' km' : '--');
        if (isNum(d.km)) { cv.roundRect(530, y - 15, 140, 12, 3, withAlpha('#ffffff', 0.08)); cv.roundRect(530, y - 15, Math.max(4, 140 * d.km / most), 12, 3, withAlpha(G.hue(t), 0.8)); }
        put(700, isNum(d.vAvg) ? Math.round(d.vAvg) + ' km/h' : '--');
        put(860, rg(d.oilMin, d.oilMax), d.oilMax > 125 ? t.crit : null);
        put(1100, rg(d.coolMin, d.coolMax));
        put(1340, rg(d.gbMin, d.gbMax), d.gbMax > GEAR_HOT ? t.crit : null);
        if (s.own && s.onPick) cv.target(24, top + 2, 1552, h - 4, () => s.onPick(i), 'drv' + d.start, 0, 'line');
    });
}

const CMP = [
    ['Distance', 'km', (d) => d.km, 1, 0],
    ['Time', 'min', (d) => (isNum(d.secs) ? d.secs / 60 : null), 0, 0],
    ['Average speed', 'km/h', (d) => d.vAvg, 0, 0],
    ['Top speed', 'km/h', (d) => d.vMax, 0, 0],
    ['Hard brakes', '', (d) => d.brakes, 0, -1],
    ['Most power', 'kW', (d) => d.kwMax, 0, 0],
    ['Hottest oil', '°C', (d) => d.oilMax, 0, -1],
];

function average(l) {
    const out = {};
    CMP.forEach((m) => { const v = l.map(m[2]).filter(isNum); out[m[0]] = v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; });
    return out;
}

/**
 * What the chosen drive (l[sel], newest first) is compared with: the drive before it, or with avg the up to AVG_N
 * drives before it. Never the chosen drive itself, never one still going on.
 */
const AVG_N = 10;
function reference(l, sel, avg) {
    const before = l.slice(sel + 1).filter((d) => !d.live);
    return avg ? before.slice(0, AVG_N) : before.slice(0, 1);
}

/* Compare: the chosen drive and the one before it, or the average of the 10 before it. */
function compare(cv, t, s) {
    const l = s.list, d = l[s.sel], avg = s.compareWith === 'avg10', ex = G.pageBottom(cv) - G.BOTTOM;
    const refList = d ? reference(l, s.sel, avg) : [];
    if (!d || !refList.length) { K.text(cv, 'Needs an earlier drive to compare with', 800, 290, 32, t.text, { align: 'center', bold: true }); return; }
    const ref = avg ? average(refList) : null, by = 138, h = (512 + ex - by) / CMP.length;
    K.text(cv, title(d), 340, 130, 21, t.text, { lit: !d.live, bold: true });
    K.text(cv, avg ? K.fill('Average of {n} drives before', { n: refList.length }) : title(refList[0]), 1160, 130, 21, t.dim, { align: 'right', lit: true });
    CMP.forEach((m, i) => {
        const y = by + i * h, mid = y + h / 2, a = m[2](d), b = ref ? ref[m[0]] : m[2](refList[0]);
        const top = Math.max(isNum(a) ? Math.abs(a) : 0, isNum(b) ? Math.abs(b) : 0) || 1, bx = 340, bw = 620;
        if (i < CMP.length - 1) K.hair(cv, 32, y + h, 1530, 0.17);
        K.text(cv, m[0], 48, mid + 9, 25, '#ffffff', { bold: true, max: 280 });
        const put = (v, yy, bh, c) => {
            cv.roundRect(bx, yy, bw, bh, 3, withAlpha('#ffffff', 0.08));
            if (!isNum(v)) return;
            const w = Math.max(6, bw * Math.abs(v) / top);
            cv.roundRect(bx, yy, w, bh, 3, c); cv.fillRect(bx + w - 3, yy - 2, 3, bh + 4, '#ffffff');
        };
        put(a, mid - 17, 19, G.hue(t)); put(b, mid + 7, 9, withAlpha(t.dim, 0.7));
        const dec = ref && m[3] === 0 && isNum(b) && Math.abs(b) < 10 ? 1 : m[3];
        const unit = m[1] === '°C' ? s.tU() : m[1], cv1 = (v) => (m[1] === '°C' ? s.T(v) : v);
        const f = (v, k) => (isNum(v) ? cv1(v).toFixed(k) + (unit ? ' ' + unit : '') : '--');
        cv.text(f(a, m[3]), 1160, mid + 2, 26, t.text, { align: 'right', font: 'bold' });
        cv.text(f(b, dec), 1160, mid + 23, 20, t.dim, { align: 'right' });
        if (isNum(a) && isNum(b)) {
            const diff = a - b, small = Math.abs(diff) < Math.pow(10, -dec) / 2, good = m[4] === 0 ? null : diff * m[4] > 0;
            const c = small || good === null ? t.text : good ? GO : BAD, pct = b ? Math.round(100 * diff / Math.abs(b)) : null;
            const shown = m[1] === '°C' && s.tU() !== '°C' ? diff * 1.8 : diff;     // a difference in deg F is 1.8 times the one in deg C
            cv.text(small ? 'same' : (shown > 0 ? '+' : '') + shown.toFixed(dec) + (unit ? ' ' + unit : '') + (isNum(pct) && Math.abs(pct) < 1000 ? '  (' + (pct > 0 ? '+' : '') + pct + ' %)' : ''),
                1552, mid + 9, 25, small ? t.dim : c, { align: 'right', font: 'bold' });
        }
    });
}

/** which drives a mark's two sides are made of */
const KIND_WORDS = { all: 'all drives', length: 'drives of a similar length', speed: 'drives of a similar average speed' };
/* Before / After: what changed at a mark. */
function beforeAfter(cv, t, s) {
    const marks = s.marks || [], k = s.markSel, mk = isNum(k) ? marks[k] : null, ex = G.pageBottom(cv) - G.BOTTOM;
    if (!mk) {
        K.text(cv, s.armed ? 'Press again to mark' : 'Nothing marked yet', 800, 270, 34, s.armed ? t.warn : t.text, { align: 'center', bold: true });
        K.text(cv, 'After a service, new tyres or a new part: press Mark a change, then drive as usual.', 800, 318, 24, t.dim, { align: 'center' });
        return;
    }
    const sd = D.sides(s.list.filter((d) => !d.live && d.summed), marks, k, s.kind || 'all'), rs = D.rows(sd.before, sd.after), hl = D.headline(rs, mk.label);
    const col = (st) => (st === 'better' ? GO : st === 'worse' ? BAD : st === 'changed' ? G.hue(t) : t.dim);
    const kmTxt = isNum(mk.odo) ? '  ·  ' + String(Math.round(mk.odo)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' km' : '';
    K.text(cv, mk.label, 48, 142, 32, '#ffffff', { bold: true, max: 420 });
    cv.text(day(mk.at) + ' ' + hm(mk.at) + kmTxt + (marks.length > 1 ? '  ·  ' + (k + 1) + ' / ' + marks.length : ''), 48, 172, 21, t.dim);
    if (!sd.after.length || !sd.before.length) K.text(cv, !sd.before.length ? 'No drives before this mark' : 'Drive a few times: the change shows here', 520, 152, 26, t.warn, { bold: true });
    else if (!hl.length) K.text(cv, 'Nothing better or worse: normal variation', 520, 152, 26, t.text, { bold: true });
    else hl.forEach((h, i) => { const x = 520 + (i % 2) * 530, y = 134 + Math.floor(i / 2) * 32; cv.circle(x + 8, y - 8, 7, col(h.state)); cv.text(h.text, x + 26, y, 22, t.text, { font: 'bold' }); });
    const few = Math.min(sd.before.length, sd.after.length) < 3;
    K.text(cv, K.fill('{n} drives before, {m} after', { n: sd.before.length, m: sd.after.length }) + ' (' + K.pieces(KIND_WORDS[sd.kind]) + ')' + (few ? ': ' + K.pieces('few, clearer with more') : ''), 1552, 200, 20, few ? t.warn : t.dim, { align: 'right', lit: true });
    const cx = 960, half = 260, y0 = 240, rowH = Math.min(40, (506 + ex - y0) / Math.max(1, rs.length));
    const real = rs.filter((r) => isNum(r.pct)).map((r) => Math.abs(r.pct));
    const scale = Math.max(20, Math.ceil(Math.max.apply(null, real.concat([0])) / 10) * 10);
    const X = (pct) => cx + G.clamp(pct / scale, -1, 1) * half;
    K.text(cv, 'Before', 540, y0 - 12, 20, t.dim, { align: 'right' }); K.text(cv, 'After', 670, y0 - 12, 20, t.dim, { align: 'right' });
    [-scale, 0, scale].forEach((p) => { cv.fillRect(Math.round(X(p)), y0, 1, rs.length * rowH, withAlpha('#ffffff', p ? 0.12 : 0.4)); cv.text((p > 0 ? '+' : '') + p + ' %', X(p), y0 - 12, 19, t.dim, { align: 'center' }); });
    const f = (v, r) => (isNum(v) ? (r.unit === '°C' ? s.T(v) : v).toFixed(r.d) + (r.unit ? ' ' + (r.unit === '°C' ? s.tU() : r.unit) : '') : '--');
    rs.forEach((r, i) => {
        const y = y0 + i * rowH, mid = y + rowH / 2, base = mid + 7, still = r.state === 'same' || r.state === 'none';
        if (i < rs.length - 1) K.hair(cv, 32, y + rowH, 1530, 0.12);
        K.text(cv, r.name, 48, base, 22, still ? t.dim : '#ffffff', { bold: !still, max: 360 });
        cv.text(f(r.b, r), 540, base, 21, t.dim, { align: 'right' });
        cv.text(f(r.a, r), 670, base, 21, t.text, { align: 'right', font: 'bold' });
        if (isNum(r.spreadPct)) { const sw = Math.min(half, r.spreadPct / scale * half); cv.roundRect(cx - sw, mid - 11, sw * 2, 22, 4, withAlpha(t.dim, 0.18)); }
        if (isNum(r.pct)) { const x1 = X(r.pct), c = r.state === 'same' ? withAlpha(t.dim, 0.7) : col(r.state); cv.roundRect(Math.min(cx, x1), mid - 8, Math.max(4, Math.abs(x1 - cx)), 16, 3, c); if (!still) cv.fillRect(x1 - 1.5, mid - 10, 3, 20, '#ffffff'); }
        const word = r.state === 'none' ? '--' : r.state === 'same' ? 'normal'
            : (isNum(r.pct) && Math.abs(r.pct) < 1000 ? (r.pct > 0 ? '+' : '') + Math.round(r.pct) + ' %' : (r.change > 0 ? '+' : '') + r.change.toFixed(r.d))
              + (r.state === 'better' ? '  better' : r.state === 'worse' ? '  worse' : '  changed');
        cv.text(word, 1552, base, 22, still ? t.dim : col(r.state), { align: 'right', font: still ? 'label' : 'bold' });
    });
}

function draw(cv, t, s) {
    viewRow(cv, t, s);
    if (s.view === 1) list(cv, t, s);
    else if (s.view === 2) compare(cv, t, s);
    else if (s.view === 3) beforeAfter(cv, t, s);
    else drive(cv, t, s);
}

module.exports = { VIEWS, CMP, KIND_WORDS, trip, draw, average, reference, AVG_N };

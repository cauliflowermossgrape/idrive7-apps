'use strict';
/**
 * pages.js - Service's first two pages.
 *
 *   service(cv, t, s)   left the next service as a dial (what is left of it) and how the car stands; right every item,
 *                       the most urgent first: its name, a bar of what is left, the distance and the date
 *                       s = { next: { text, way, date, colour }, items, first (the top row), sel, open(i), move(n) }
 *   engine(cv, t, v, s) the engine unit's oil, spark plugs and particulate filter; s = { two (two engine units), note, bad }
 *   diesel(cv, t, v, s) a diesel's filter, its regenerations and what came since the last one; s also { regenTemp }
 *   order(items)        the items, the most urgent first
 *   left(item)          { km, months, frac }: what is left as numbers; frac 0..1 on a scale of 30 000 km / 24 months
 */
const G = require('./kit/gauges');
const K = require('./kit/look');

const GO = '#2fd27a', FULL_KM = 30000, FULL_MONTHS = 24, TOP = 44, ROW = 78;
const isNum = G.isNum;
const COL = ['dim', 'crit', 'warn', GO, 'warn'];
const WORD = ['', 'Due now', 'Due soon', '', 'Due soon'];
const RANK = [3, 0, 1, 2, 1];
const sp = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

function kmOf(way) {
    const m = /(-?\d[\d .,']*)\s*(km|mi)?/i.exec(String(way || ''));
    return m ? { n: Number(m[1].replace(/[ .,']/g, '')), text: m[1].trim(), unit: m[2] || '' } : null;
}
let dueOf = () => null;
function left(it) {
    const w = kmOf(it.way), d = dueOf(it.date), km = w && isNum(w.n) ? w.n : null, months = d ? d.months : null;
    const l = [km === null ? null : km / (w.unit.toLowerCase() === 'mi' ? FULL_KM / 1.609 : FULL_KM), months === null ? null : months / FULL_MONTHS].filter(isNum);
    return { km, months, way: w, due: d, frac: l.length ? G.clamp(Math.min.apply(null, l), 0, 1) : null };
}
const order = (items) => items.map((it, i) => ({ it, i, r: RANK[it.colour] === undefined ? 3 : RANK[it.colour], f: left(it).frac }))
    .sort((a, b) => a.r - b.r || (a.f === null ? 2 : a.f) - (b.f === null ? 2 : b.f) || a.i - b.i).map((x) => x.it);

function service(cv, t, s) {
    const ex = G.pageBottom(cv) - G.BOTTOM, n = s.next, car = s.items.filter((i) => !i.own);
    /* the next service */
    K.tile(cv, 24, TOP, 452, 468 + ex);
    const l = n ? left(n) : null, c = n ? COL[n.colour] || 'dim' : 'dim';
    const way = l && l.way, due = l && l.due;
    G.dial(cv, t, 250, 232 + ex / 3, 166, { label: 'Next service', value: l ? (l.frac === null ? 1 : l.frac) : null, min: 0, max: 1, ends: false, color: c,
        text: way ? way.text : due ? String(Math.abs(due.months)) : n && (n.way || n.date) || '--',
        unit: way ? way.unit || 'km' : due ? (Math.abs(due.months) === 1 ? 'month' : 'months') + (due.months < 0 ? ' overdue' : '') : '' });
    if (n) {
        K.text(cv, n.text, 250, 404 + ex * 0.6, 32, '#ffffff', { align: 'center', bold: true, max: 410 });
        if (way && due) K.text(cv, due.text, 250, 436 + ex * 0.6, 22, t.dim, { align: 'center', lit: true });
    } else K.text(cv, 'Waiting for the car', 250, 404 + ex * 0.6, 26, t.dim, { align: 'center', max: 410 });
    // how many are due now and due soon, each in its colour; else that nothing is
    const red = car.filter((i) => i.colour === 1).length, soon = car.filter((i) => i.colour === 2 || i.colour === 4).length, y = 494 + ex;
    const say = [red && [red + ' ' + K.pieces('due now'), t.crit], soon && [soon + ' ' + K.pieces('due soon'), t.warn]].filter(Boolean);
    if (car.length && !say.length) say.push([K.pieces('Nothing due'), GO]);
    if (say.length) {
        const GAP = 46, wide = (z) => say.map((q) => cv.textWidth(q[0], z, { font: 'bold', literal: true })), sum = (a) => a.reduce((p, q) => p + q, 0) + (a.length - 1) * GAP;
        const z = Math.min(24, 24 * 390 / sum(wide(24))), ws = wide(z);
        let x0 = 250 + 10 - sum(ws) / 2;
        say.forEach(([line, tone], i) => {
            if (tone === GO) K.tick(cv, x0 - 18, y - 8, 8, tone); else cv.circle(x0 - 16, y - 8, 6, tone);
            K.text(cv, line, x0 + ws[i] / 2, y, z, tone, { align: 'center', bold: true, lit: true });
            x0 += ws[i] + GAP;
        });
    }
    /* every item */
    const list = s.items, x = 500, w = 1076;
    if (!list.length) {
        K.text(cv, 'Waiting for the service data from the instrument cluster (ignition on)...', x + w / 2, 270 + ex / 2, 26, t.dim, { align: 'center', max: w - 40 });
        return;
    }
    const line = s.line, shown = perPage(cv, line), more = list.length > shown, first = G.clamp(s.first, 0, Math.max(0, list.length - shown));
    list.slice(first, first + shown).forEach((it, k) => {
        const i = first + k, q = left(it), word = it.own ? 'Your own' + (it.colour === 1 ? ', due' : it.colour === 2 ? ', soon' : '') : it.native ? WORD[it.colour] : 'UDS / unverified';
        G.item(cv, t, x, TOP + k * ROW, w - (more ? 22 : 0), ROW, { name: it.name, sub: word, subColor: it.own && it.colour !== 1 && it.colour !== 2 ? 'dim' : COL[it.colour], frac: it.own ? it.left : q.frac,
            color: COL[it.colour] === 'dim' ? null : COL[it.colour], value: it.way || (q.due ? q.due.text : it.date) || '--', more: it.way ? (q.due ? q.due.text : it.date) : q.due ? q.due.left : '',
            on: !cv.own && i === s.sel, last: k === shown - 1, run: () => s.open(i), key: 'item' + (it.native ? it.id : it.key) });
    });
    if (more) {
        const h = shown * ROW - 20, bh = h * shown / list.length, by = TOP + 10 + (h - bh) * first / (list.length - shown);
        cv.roundRect(1568, TOP + 10, 5, h, 2.5, G.withAlpha('#ffffff', 0.08)); cv.roundRect(1568, by, 5, bh, 2.5, G.withAlpha('#ffffff', 0.45));
        if (cv.own) cv.scroll = { y: TOP, bar: { x: 1568, y: by, w: 5, h: bh } };
    }
    if (line) K.text(cv, line, x + 24, 500 + ex, 21, t.text, { max: w - 40 });
}
const perPage = (cv, line) => Math.floor((468 + (cv.extra || 0) - (line ? 40 : 0)) / ROW);

const num = (x, dec, unit) => (isNum(x) ? G.fmt(x, dec) + (unit ? ' ' + unit : '') : '--');
const km = (x) => (isNum(x) ? sp(x) + ' km' : '--');
/** a third of the page: a tile, its title, then a dial or nothing, then facts */
function column(cv, t, i, title, dial, facts) {
    const x = 24 + i * 524, w = 504, ex = G.pageBottom(cv) - G.BOTTOM;
    G.panel(cv, t, x, TOP, w, 468, title);
    if (dial) G.dial(cv, t, x + w / 2, 216 + ex / 4, 112, dial);
    const y0 = dial ? 372 + ex / 2 : 142, step = dial ? Math.min(50, (130 + ex / 2) / Math.max(1, facts.length - 1)) : 64 + ex / 6;
    facts.forEach((f, k) => G.fact(cv, t, x + 24, y0 + k * step, w - 48, f[0], f[1], f[2]));
}
const foot = (cv, t, s) => { if (s.note) K.text(cv, s.note, 1552, 502 + G.pageBottom(cv) - G.BOTTOM, 19, s.bad ? t.warn : t.dim, { align: 'right', max: 480 }); };

function engine(cv, t, v, s) {
    const life = [v.oilHours, v.oilFuel].filter(isNum), low = life.length ? Math.min.apply(null, life) : null;
    column(cv, t, 0, 'Oil', { value: low, max: 100, unit: '% left', color: GO, ends: false, zones: [{ from: 0, to: 10, color: 'crit' }, { from: 10, to: 25, color: 'warn' }] },
        [['By engine hours', num(v.oilHours, 0, '%')], ['By fuel used', num(v.oilFuel, 0, '%')], ['Driven on it', km(v.oilKm)], ['Engine hours on it', num(v.oilEngineH, 0, 'h')]]);
    const all = isNum(v.plugsLeft) && isNum(v.plugsDriven) ? v.plugsLeft + v.plugsDriven : 60000;
    column(cv, t, 1, 'Spark plugs', { value: v.plugsLeft, text: isNum(v.plugsLeft) ? sp(v.plugsLeft) : '--', max: Math.max(1, all), unit: 'km left', color: GO, ends: false,
        zones: [{ from: 0, to: 1000, color: 'crit' }, { from: 1000, to: 5000, color: 'warn' }] },
    [['Driven on them', km(v.plugsDriven)], ['Engine hours', num(v.engineHours, 0, 'h')]]);
    column(cv, t, 2, 'Particulate filter', null, [[s.two ? 'Soot, bank 1' : 'Soot', num(v.soot, 1, 'g')]].concat(s.two ? [['Soot, bank 2', num(v.soot2, 1, 'g')]] : [],
        [['Load (adapted)', num(v.opfLoad, 3)], ['Ash (adapted)', num(v.opfAsh, 3)]]));
    foot(cv, t, s);
}

function diesel(cv, t, v, s) {
    const hot = isNum(v.dpfTemp) && v.dpfTemp >= s.regenTemp;
    column(cv, t, 0, 'Particulate filter', null, [['Soot', num(v.soot, 1, 'g')], ['Oil ash', num(v.ash, 1, 'g')], ['Temperature before', num(v.dpfTemp, 0, '°C'), hot ? 'warn' : null],
        ['Pressure across', num(v.dpfDp, 1, 'hPa')]]);
    column(cv, t, 1, 'Regeneration', null, [['Now', !isNum(v.dpfTemp) ? '--' : hot ? 'Likely running' : 'Not running', hot ? 'warn' : null],
        ['Regenerations', num(v.regens, 0)], ['Average every', km(v.avgKm)]]);
    if (hot) K.text(cv, 'Hot filter: keep driving', 572, 370, 24, t.warn, { bold: true, max: 456 });
    column(cv, t, 2, 'Since the last one', null, [['Distance', km(v.sinceKm)], ['Engine time', num(v.sinceH, 1, 'h')], ['Fuel', num(v.sinceL, 1, 'l')]]);
    foot(cv, t, s);
}

module.exports = { service, engine, diesel, order, left, perPage, ROW, useDue: (f) => { dueOf = f; } };

'use strict';
/**
 * own_view.js - Service's "My items" page:
 *
 *   overview   every item with a bar of what is left of its interval; the chosen one large on the right: what is left,
 *              when it was last done, the way between its services, Mark done
 *   history    every service marked, newest first, and for the chosen item a chart of the way between its services
 *   driving    how the car was driven since each item's last service and how much harder that was on it than the km
 *              say: an estimate from common guidance (own_wear.js); the km left on the items do not change
 *
 *   draw(cv, t, view, s)   s = { l: [{ it, every, done, s }], sel, armed, note, odo, store, wear, wearOf(it, done), act }
 *   s.act = { pick(i), done() }: the on-screen controls where the kit runs the screen (cv.own)
 */
const G = require('./kit/gauges');
const K = require('./kit/look');
const { withAlpha } = require('./kit/canvas');
const { ITEMS } = require('./own_items');
const Wear = require('./own_wear');

const GO = '#2fd27a', DAY = 86400000;
const two = (n) => (n < 10 ? '0' : '') + n;
const day = (ms) => { const d = new Date(ms); return two(d.getDate()) + '.' + two(d.getMonth() + 1) + '.' + d.getFullYear(); };
const km = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const WORD = { due: 'Due', soon: 'Soon', ok: 'Fine', unknown: 'Not marked' };

/** An item's record: { km, at, history: [{ km, at }] } (an older file held only { km, at }). */
function record(store, key) {
    const r = store && store[key];
    if (!r) return null;
    if (!Array.isArray(r.history)) r.history = [{ km: r.km, at: r.at }];
    return r;
}
const colOf = (t, s) => (s.state === 'due' ? t.crit : s.state === 'soon' ? t.warn : s.state === 'ok' ? GO : t.dim);
const leftText = (x) => (x.it.unit === 'km' ? km(Math.abs(x.s.left)) : String(Math.abs(x.s.left)));
const leftUnit = (x) => (x.it.unit === 'km' ? 'km' : 'days');
/** One line for an item: "4 200 km left", "12 days overdue", "not marked yet". */
function leftLine(x) {
    if (x.s.state === 'unknown') return x.done ? 'needs the odometer' : 'not marked yet';
    return leftText(x) + ' ' + leftUnit(x) + (x.s.left > 0 ? ' left' : ' overdue');
}

const WHERE = { due: 'Due now', soon: 'Due soon', ok: '', unknown: '' };
/** left the items, each with a bar of what is left; right the chosen one: what is left of it, its last service, Mark done */
function overview(cv, t, s) {
    const l = s.l, ex = G.pageBottom(cv) - G.BOTTOM, H = 468 + ex;
    if (!l.length) { K.text(cv, 'No interval set: choose them in Settings', 800, 280, 28, t.dim, { align: 'center' }); return; }
    // how many are due, soon and fine, and what is next
    const n = { due: 0, soon: 0, ok: 0, unknown: 0 };
    l.forEach((x) => { n[x.s.state]++; });
    let px = 48;
    [['due', t.crit], ['soon', t.warn], ['ok', GO], ['unknown', t.dim]].forEach(([k, c]) => { if (n[k] || k !== 'unknown') px += K.text(cv, n[k] + ' ' + K.pieces(WORD[k]), px, 72, 23, n[k] ? c : t.dim, { bold: true, lit: true }) + 26; });
    const next = l.filter((x) => G.isNum(x.s.left)).sort((a, b) => b.s.frac - a.s.frac)[0];
    if (next) K.text(cv, K.pieces('Next') + ': ' + K.pieces(next.it.name) + ', ' + K.pieces(leftLine(next)), 868, 72, 22, t.text, { align: 'right', max: 868 - px, lit: true });
    const LW = 860, rh = Math.min(74, Math.floor((H - 44) / Math.max(6, l.length)));
    l.forEach((x, i) => {
        const un = x.s.state === 'unknown';
        G.item(cv, t, 24, 88 + i * rh, LW, rh, { name: x.it.name, frac: un ? null : Math.max(0, 1 - x.s.frac), color: colOf(t, x.s), on: i === s.sel, last: i === l.length - 1,
            value: un ? (x.done ? 'No odometer' : 'Not marked') : leftLine(x), valueColor: un ? 'dim' : x.s.state === 'ok' ? null : colOf(t, x.s),
            run: s.act ? () => s.act.pick(i) : null, key: 'own-card-' + x.it.key });
    });
    const x = l[s.sel], c = colOf(t, x.s), X = 908, un = x.s.state === 'unknown', of = x.it.unit === 'km' ? x.every : Math.round(x.every * 30.44);
    G.panel(cv, t, X, 44, 668, 468, x.it.name);
    G.dial(cv, t, 1072, 246 + ex / 4, 132, { value: un ? null : Math.max(0, x.s.left), text: un ? '--' : leftText(x), min: 0, max: of, color: c, ends: false,
        unit: un ? '' : (x.it.unit === 'km' ? 'km' : 'days') + (x.s.left > 0 ? ' left' : ' overdue') });
    const used = G.isNum(x.s.frac) ? K.fill('{n} % used', { n: Math.round(Math.min(x.s.frac, 9.99) * 100) }) : '';
    K.text(cv, [WHERE[x.s.state] ? K.pieces(WHERE[x.s.state]) : '', used].filter(Boolean).join(', '), 1072, 384 + ex / 4, 24, c, { align: 'center', bold: true, lit: true });
    const w = s.wear ? s.wearOf(x.it, x.done) : null, u = x.it.unit === 'km' ? ' km' : ' months';
    [['Every', (x.it.unit === 'km' ? km(x.every) : x.every) + u], ['Last done', x.done ? day(x.done.at) : '--'], x.done && G.isNum(x.done.km) ? ['At', km(x.done.km) + ' km'] : null,
        ['Odometer now', G.isNum(s.odo) ? km(s.odo) + ' km' : '--'],
        w && w.applies && w.enough && !un ? ['Wear from driving', w.extra >= 1 ? '+' + Math.round(w.extra) + ' %' : 'Normal', w.extra >= 20 ? 'warn' : null] : null]
        .filter(Boolean).forEach((f, i) => G.fact(cv, t, 1240, 132 + i * 50, 312, f[0], f[1], f[2]));
    // its earlier services: the way between them against the interval
    const r = record(s.store, x.it.key), hist = r ? r.history : [], gaps = [];
    for (let i = 1; i < hist.length; i++) gaps.push(x.it.unit === 'km' ? hist[i].km - hist[i - 1].km : (hist[i].at - hist[i - 1].at) / DAY / 30.44);
    if (gaps.length) {
        const list = gaps.slice(-5), top = Math.max(x.every, Math.max.apply(null, list)) * 1.05, by = 490 + ex, bh = 62 + ex / 2;
        K.text(cv, 'Between services', X + 24, by - bh - 16, 19, t.dim, { max: 300 });
        list.forEach((v, i) => {
            const bx = X + 24 + i * 70, h = Math.max(3, v / top * bh), over = v > x.every, bc = over ? t.warn : GO;
            cv.roundRect(bx, by - h, 56, h, 4, withAlpha(bc, 0.5)); cv.fillRect(bx, by - h, 56, 3, bc);
            cv.text(x.it.unit === 'km' ? (v / 1000).toFixed(1) + 'k' : v.toFixed(0), bx + 28, by - 8, 18, t.text, { align: 'center', font: 'bold' });
        });
        cv.fillRect(X + 24, Math.round(by - x.every / top * bh), list.length * 70 - 14, 2, withAlpha(t.text, 0.55));
    }
    const y = 444 + ex;
    if (s.note) K.text(cv, s.note, 1552, y - 20, 20, t.warn, { align: 'right', max: 330 });
    if (cv.own && s.act) G.button(cv, t, 1300, y, 252, 50, 'Mark done', s.act.done, { confirm: true, primary: true, key: 'own-done-' + x.it.key });
    else K.text(cv, s.armed ? 'Reset service again: done today' : 'Reset service: mark it done', 1552, y + 34, 20, s.armed ? t.warn : t.dim, { align: 'right', max: 330 });
}

function history(cv, t, s) {
    const l = s.l, all = [], ex = G.pageBottom(cv) - G.BOTTOM;
    ITEMS.forEach((it) => { const r = record(s.store, it.key); if (r) r.history.forEach((h) => all.push({ it, h })); });
    all.sort((a, b) => b.h.at - a.h.at);
    G.panel(cv, t, 24, 44, 640, 468, 'Every service marked (' + all.length + ')');
    G.table(cv, t, 48, 92, 592, [{ label: 'Date', w: 170 }, { label: 'Item', w: 260 }, { label: 'Odometer', w: 162, align: 'right' }],
        all.slice(0, 9 + Math.floor(ex / 40)).map((x) => [day(x.h.at), { text: x.it.name, color: x.it === (l[s.sel] && l[s.sel].it) ? 'accent' : null }, G.isNum(x.h.km) ? km(x.h.km) + ' km' : '']),
        { rowH: 40, size: 22, empty: 'Nothing marked yet: Mark done' });
    const x = l[s.sel], it = x && x.it, r = it && record(s.store, it.key), hist = r ? r.history : [];
    G.panel(cv, t, 680, 44, 896, 468, it ? it.name + ': between services' : 'Between services');
    if (!it) return;
    const gaps = [];
    for (let i = 1; i < hist.length; i++) {
        gaps.push({ v: it.unit === 'km' ? hist[i].km - hist[i - 1].km : (hist[i].at - hist[i - 1].at) / DAY / 30.44, at: hist[i].at });
    }
    if (G.isNum(x.s.left) && x.done) gaps.push({ v: it.unit === 'km' ? x.every - x.s.left : x.s.frac * x.every, at: s.now, now: true });
    const unit = it.unit === 'km' ? 'km' : 'months';
    if (gaps.length < 2) {
        cv.text('Two or more services of ' + it.name.toLowerCase() + ' give a chart here:', 704, 140, 21, t.dim);
        cv.text('how far you drove between them, against your interval.', 704, 172, 21, t.dim);
        cv.text(cv.own ? 'Choose another item on Overview.' : 'Next item chooses another item.', 704, 220, 20, t.dim);
        return;
    }
    const bx = 760, bw = 780, by = 110, bh = 330 + ex, top = Math.max(x.every, ...gaps.map((g) => g.v)) * 1.15;
    const Y = (v) => by + bh - v / top * bh, step = G.niceStep(top, 4);
    for (let v = 0; v <= top; v += step) {
        cv.fillRect(bx, Math.round(Y(v)), bw, 1, withAlpha(t.tick, v ? 0.25 : 0.6));
        cv.text(it.unit === 'km' ? km(v) : String(Math.round(v)), bx - 10, Y(v) + 6, 20, t.dim, { align: 'right' });
    }
    const n = gaps.length, slot = bw / n, w = Math.min(90, slot * 0.6);
    gaps.forEach((g, i) => {
        const gx = bx + i * slot + (slot - w) / 2, c = g.now ? t.accent : g.v > x.every ? t.warn : GO;
        cv.roundRect(gx, Y(g.v), w, by + bh - Y(g.v), 6, withAlpha(c, g.now ? 0.35 : 0.55));
        cv.text(it.unit === 'km' ? km(g.v) : g.v.toFixed(0), gx + w / 2, Y(g.v) - 8, 20, t.text, { align: 'center', font: 'bold' });
        cv.text(g.now ? 'so far' : day(g.at).slice(3), gx + w / 2, by + bh + 22, 20, t.dim, { align: 'center' });
    });
    cv.fillRect(bx, Math.round(Y(x.every)), bw, 2, t.crit);
    cv.text('your interval ' + (it.unit === 'km' ? km(x.every) : x.every) + ' ' + unit, bx + bw, Y(x.every) - 8, 20, t.crit, { align: 'right', font: 'bold' });
    cv.text('Green: done in time. Yellow: later than the interval. The last bar: since the last service.', 704, 496 + ex, 20, t.dim);
}

/* Driving: since each item's last service, how it was driven and what that means for it (an estimate). */
function driving(cv, t, s) {
    const l = s.l, items = l.filter((x) => Wear.ITEM_RULES[x.it.key]), ex = G.pageBottom(cv) - G.BOTTOM;
    let x = l[s.sel]; if (items.indexOf(x) < 0) x = items[0];
    const w = x ? s.wearOf(x.it, x.done) : null, tone = (e) => (e >= 20 ? t.warn : e >= 5 ? t.accent : GO);
    if (!x) { K.text(cv, 'No item with a driving factor is followed: Settings', 800, 280, 26, t.dim, { align: 'center' }); return; }
    items.slice(0, 6).forEach((y, i) => {
        const e = s.wearOf(y.it, y.done);
        G.item(cv, t, 24, 44 + i * 72, 640, 72, { name: y.it.name, frac: e.enough ? e.extra / Wear.CAP : null, color: tone(e.extra), value: e.enough ? '+' + Math.round(e.extra) + ' %' : 'Too few drives',
            valueColor: e.enough ? null : 'dim', on: y === x, last: i === items.length - 1, barX: 280, barW: 230, run: s.act ? () => s.act.pick(l.indexOf(y)) : null, key: 'own-wear-' + y.it.key });
    });
    K.text(cv, 'Extra wear since each service: an estimate, not BMW data', 48, 500 + ex, 20, t.dim, { max: 616 });
    G.panel(cv, t, 688, 44, 888, 468, x.it.name);
    if (!w.enough) {
        K.text(cv, 'Not enough driving recorded since the last service yet (' + Math.round(w.km) + ' of ' + Wear.MIN_KM + ' km).', 712, 150, 24, t.text, { max: 840 });
        return;
    }
    [['Driven', km(w.km) + ' km'], ['Counts as about', km(w.wearKm) + ' km'], ['Drives', String(w.drives)]].forEach((q, i) => {
        K.text(cv, q[0], 712 + i * 290, 122, 20, t.dim); K.text(cv, q[1], 712 + i * 290, 158, 34, i === 1 && w.extra >= 5 ? tone(w.extra) : t.text, { bold: true, lit: true });
    });
    const rh = Math.min(60, Math.floor((284 + ex) / w.parts.length));
    w.parts.forEach((q, i) => { G.item(cv, t, 688, 180 + i * rh, 888, rh, { name: q.rule.name, sub: q.rule.fmt(q.value), frac: q.frac, color: q.extra >= q.rule.cap * 0.6 ? t.warn : q.extra > 0 ? t.accent : GO,
        value: q.extra > 0.5 ? '+' + Math.round(q.extra) + ' %' : 'Normal', valueColor: q.extra > 0.5 ? null : 'dim', last: i === w.parts.length - 1, size: 24, barX: 1050, barW: 330 });
        cv.fillRect(Math.round(1050 + 330 * q.normalFrac) - 1, 180 + i * rh + rh / 2 - 18, 3, 36, '#ffffff'); });
    const why = w.parts.filter((q) => q.extra > 0.5).sort((a, b) => b.extra - a.extra).slice(0, 2);
    K.text(cv, why.length ? why.map((q) => K.pieces(q.rule.text)).join(' ') : 'Nothing unusual: this driving is easy on it.', 712, 482 + ex, 20, why.length ? t.text : GO, { max: 840, lit: why.length > 0 });
    K.text(cv, 'White line: what counts as normal', 712, 505 + ex, 19, t.dim);
}

function draw(cv, t, view, s) {
    if (view === 'history') history(cv, t, s);
    else if (view === 'driving') driving(cv, t, s);
    else overview(cv, t, s);
}

module.exports = { draw, record, leftLine, leftText, leftUnit, colOf, WORD, km, day };

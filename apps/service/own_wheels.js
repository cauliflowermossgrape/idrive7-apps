'use strict';
/**
 * own_wheels.js - Service's Wheels tab: which set of wheels is on the car (Summer, Winter, All-season), since when,
 * how far each set has gone this season and in all, its tread depth against the usual advice, and after a swap the
 * reminder to check the wheel bolts and the pressures once 50 to 100 km are driven.
 *
 *   SETS                      [{ key, name, tread: setting key, advice: mm }]
 *   setsOn(settings)          the sets in use (Settings > Wheel sets)
 *   stints(w, odo)            each swap's stretch: [{ set, from, to, at, now }] (to = the next swap, or the odometer now)
 *   perSet(w, odo)            { <set>: { season, total } }  season = its latest stretch
 *   reminder(w, odo)          null, or { km: driven since the swap, left: to 100 km }
 *   swap(w, set, odo, now)    a new swap on w (the file's `wheels`), kept to the last 40
 *   draw(cv, t, s)            the tab; s = { w, odo, sets, pick, armed, settings, note }
 *
 * The bolt torque is the car's own (the owner's manual or the wheel bolt cap): the app never names a figure.
 */
const G = require('./kit/gauges');
const K = require('./kit/look');

const SETS = [
    { key: 'summer', name: 'Summer', tread: 'treadSummer', advice: 3, color: '#ffb02e' },
    { key: 'winter', name: 'Winter', tread: 'treadWinter', advice: 4, color: '#4fb3ff' },
    { key: 'all', name: 'All-season', tread: 'treadAll', advice: 4, color: '#b07cff' },
];
const CHECK_FROM = 50, CHECK_TO = 100, GO = '#2fd27a';
const isNum = (x) => typeof x === 'number' && isFinite(x);
const two = (n) => (n < 10 ? '0' : '') + n;
const day = (ms) => { const d = new Date(ms); return two(d.getDate()) + '.' + two(d.getMonth() + 1) + '.' + d.getFullYear(); };
const km = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

const setsOn = (settings) => (settings.get('wheelSets') === 'three' ? SETS : SETS.slice(0, 2));
const byKey = (k) => SETS.find((s) => s.key === k) || SETS[0];

function stints(w, odo) {
    const l = (w && w.swaps) || [];
    return l.map((s, i) => {
        const next = l[i + 1], to = next ? next.km : odo;
        return { set: s.set, from: s.km, to: isNum(to) ? to : s.km, at: s.at, now: !next };
    });
}

function perSet(w, odo) {
    const out = {};
    SETS.forEach((s) => { out[s.key] = { season: 0, total: 0 }; });
    stints(w, odo).forEach((x) => {
        const d = Math.max(0, x.to - x.from), o = out[x.set];
        if (!o) return;
        o.total += d; o.season = d;
    });
    return out;
}

function reminder(w, odo) {
    const l = (w && w.swaps) || [], last = l[l.length - 1];
    if (!last || !isNum(odo) || !isNum(last.km)) return last && !isNum(odo) ? { km: null, left: null } : null;
    const d = odo - last.km;
    return d > CHECK_TO ? null : { km: Math.max(0, d), left: CHECK_TO - Math.max(0, d) };
}

function swap(w, set, odo, now) {
    const out = w || { swaps: [] };
    out.swaps = (out.swaps || []).concat([{ set, km: odo, at: now }]).slice(-40);
    return out;
}

function draw(cv, t, s) {
    const w = s.w, odo = s.odo, l = (w && w.swaps) || [], last = l[l.length - 1], on = last && byKey(last.set), ex = G.pageBottom(cv) - G.BOTTOM;
    const ps = perSet(w, odo), rem = reminder(w, odo), sets = s.sets;
    /* what is on the car */
    G.panel(cv, t, 24, 44, 560, 468, 'On the car now');
    if (on) {
        cv.roundRect(48, 104, 6, 66, 3, on.color); K.glow(cv, 51, 137, 60, on.color, 0.4);
        K.text(cv, on.name + ' wheels', 74, 142, 42, '#ffffff', { bold: true, max: 480 });
        K.text(cv, K.pieces('since') + ' ' + day(last.at) + (isNum(last.km) ? K.fill(', at {n} km', { n: km(last.km) }) : ''), 74, 172, 22, t.dim, { lit: true });
        G.fact(cv, t, 48, 226, 512, 'Driven on them', isNum(odo) && isNum(last.km) ? km(odo - last.km) + ' km' : '--');
    } else {
        K.text(cv, 'No swap marked yet', 48, 142, 34, '#ffffff', { bold: true });
        K.text(cv, 'Choose the set that is on the car', 48, 176, 22, t.dim, { max: 512 });
    }
    // after a swap: the wheel bolts once 50 to 100 km are driven
    if (rem) {
        const due = isNum(rem.km) && rem.km >= CHECK_FROM;
        G.bar(cv, t, 48, 290, 512, 90, { label: 'Since the swap', value: rem.km, unit: 'km', min: 0, max: CHECK_TO, color: due ? t.crit : t.warn, zones: [{ from: CHECK_FROM, to: CHECK_TO, color: 'crit', tintOnly: true }] });
        K.text(cv, due ? 'Check the wheel bolts and pressures now' : 'After 50 to 100 km: check the wheel bolts', 48, 430, 24, due ? t.crit : t.warn, { bold: true, max: 512 });
        K.text(cv, 'Torque: owner\'s manual. Set the pressures for these tyres', 48, 460, 21, t.dim, { max: 512 });
    } else if (last) { K.tick(cv, 60, 292, 9, GO); K.text(cv, 'Bolts and pressures: nothing due', 82, 300, 23, GO, { max: 480 }); }
    if (s.note) K.text(cv, s.note, 48, 498 + ex, 21, t.warn, { max: 512 });
    /* the sets */
    const h = Math.min(190, (468 + ex) / sets.length), pick = s.pick;
    sets.forEach((x, i) => {
        const y = 44 + i * h, mm = s.settings.get(x.tread) || 0, p = ps[x.key], c = !mm ? t.dim : mm < x.advice ? t.crit : mm < x.advice + 1 ? t.warn : GO;
        if (!cv.own && i === pick) K.blade(cv, 608, y + 4, 968, h - 8); else if (i) K.hair(cv, 632, y, 920, 0.17);
        cv.roundRect(632, y + 24, 5, 34, 2.5, x.color);
        K.text(cv, x.name, 654, y + 52, 32, '#ffffff', { bold: true, max: 300 });
        K.text(cv, 'This season', 654, y + 92, 20, t.dim); K.text(cv, km(p.season) + ' km', 654, y + 120, 26, t.text, { bold: true, lit: true });
        K.text(cv, 'In all', 844, y + 92, 20, t.dim); K.text(cv, km(p.total) + ' km', 844, y + 120, 26, t.text, { bold: true, lit: true });
        if (mm) G.bar(cv, t, 1030, y + 34, 300, 90, { label: 'Tread depth', value: mm, unit: 'mm', min: 0, max: 8, color: c, zones: [{ from: 0, to: x.advice, color: 'crit', tintOnly: true }] });
        if (mm) K.text(cv, K.fill('Change below {n} mm', { n: x.advice }), 1030, y + 152, 20, mm < x.advice ? t.crit : t.dim, { max: 330 });
        else { K.text(cv, 'Tread depth', 1030, y + 46, 20, t.dim); K.text(cv, 'Not measured: Settings', 1030, y + 78, 22, t.dim, { max: 300 }); K.text(cv, K.fill('Change below {n} mm', { n: x.advice }), 1030, y + 110, 20, t.dim, { max: 330 }); }
        if (on === x) { K.tick(cv, 1384, y + 56, 9, GO); K.text(cv, 'On the car', 1404, y + 64, 24, GO, { bold: true, max: 150 }); }
        else if (cv.own) G.button(cv, t, 1372, y + 32, 180, 50, 'Put on', () => s.put(i), { confirm: true, key: 'wheel-set-' + x.key });
        else if (i === pick && s.armed) K.text(cv, 'Again: on', 1552, y + 64, 24, t.warn, { bold: true, align: 'right' });
    });
}

module.exports = { SETS, setsOn, stints, perSet, reminder, swap, draw, CHECK_FROM, CHECK_TO, byKey, km, day };

'use strict';
/**
 * screens.js - the Gauges pages: screens of your own (up to 6 gauges each), a layout of gauges (kit/look.js in the app's
 * modern theme, else kit/gauges.js), each showing one value (a car signal, the trip computer's or the engine
 * unit's). Drawn full screen in the app and, the one Settings > Home-screen widget names, on the
 * home-screen widget (a picture of about 384 x 256).
 *
 *   layout   the gauges it holds, one value each: 'dial' (270-degree dial), 'bar' (sport display bar),
 *            'num' (big number, full screen with the last 5 minutes as a trace and their min / max)
 *   scale    a value's dial / bar range: by its car signal or engine value, else by its unit, else from
 *            the values seen so far
 *   DEFAULTS the screens a new install starts with: made of car signals only, so they work on any car
 */
const UNITS = require('./units');
const { modern } = require('./kit/design');
const LOOK = require('./kit/look');

const LAYOUTS = [
    { id: 'dial2', name: 'Dial + 2 numbers', slots: ['dial', 'num', 'num'] },
    { id: 'dial3', name: 'Dial + 3 numbers', slots: ['dial', 'num', 'num', 'num'] },
    { id: 'dials2', name: '2 dials', slots: ['dial', 'dial'] },
    { id: 'dials3', name: '3 dials', slots: ['dial', 'dial', 'dial'] },
    { id: 'bars2', name: '2 bars', slots: ['bar', 'bar'] },
    { id: 'bar3', name: 'Bar + 3 numbers', slots: ['bar', 'num', 'num', 'num'] },
    { id: 'nums4', name: '4 numbers', slots: ['num', 'num', 'num', 'num'] },
    { id: 'dial5', name: 'Dial + 4 numbers', slots: ['dial', 'num', 'num', 'num', 'num'] },
    { id: 'nums6', name: '6 numbers', slots: ['num', 'num', 'num', 'num', 'num', 'num'] },
];
const MAX_SLOTS = 6, MAX_SCREENS = 6;
const PEAK_MS = 3000;           // the peak mark stays this long after the last new high (OEM "hang")
const KINDS = { dial: 'dial', bar: 'bar', num: 'number' };

// [layout, car signals in its order] (signals.js ids)
const DEFAULTS = [
    ['bar3', ['rpm', 'oil', 'coolant', 'boost']],
    ['dial3', ['flow', 'tcAvg', 'tcKm', 'tcCost']],
];

const layout = (id) => LAYOUTS.find((l) => l.id === id) || LAYOUTS[0];
const nextLayout = (id) => LAYOUTS[(LAYOUTS.indexOf(layout(id)) + 1) % LAYOUTS.length].id;

/* ---------- scales: [min, max, { warn, red (zones from there), div (dial numbers / div), grow }] ---------- */
const OIL = [40, 150, { warn: 130, red: 140 }], COOLANT = [40, 130, { warn: 112, red: 120 }];
const RPM = [0, 7000, { red: 6500, div: 1000 }];        // B58: limiter at about 7000 rpm
// torque, power and the tank start at a B58's and grow with what the car shows (a V8: 750 Nm, 460 kW, 68-83 l)
const TQ = [0, 600, { grow: true }], KW = [0, 300, { grow: true }], TANK = [0, 59, { grow: true }];
const BY_SIGNAL = {
    rpm: RPM, torque: TQ, power: KW, powerPct: [0, 100], torquePct: [0, 100], pedal: [0, 100],
    boost: [0, 2, { grow: true }], coolant: COOLANT, oil: OIL, oil2: OIL,
    tank: TANK, tankL: [0, 30], tankR: [0, 30], range: [0, 800], flow: [0, 40, { grow: true }], instant: [0, 30, { grow: true }],
    speed: [0, 260], gLong: [-1.2, 1.2], gLat: [-1.5, 1.5], steer: [-540, 540], outside: [-30, 50], battery: [0, 100],
    tcKm: [0, 50, { grow: true }], tcFuel: [0, 5, { grow: true }], tcAvg: [0, 20, { grow: true }],
};
['FL', 'FR', 'RL', 'RR'].forEach((c) => { BY_SIGNAL['p' + c] = [1.5, 3.5]; BY_SIGNAL['pt' + c] = [1.5, 3.5]; BY_SIGNAL['t' + c] = [-20, 100]; });
const BY_USEFUL = {
    'Engine speed': RPM, 'Engine load': [0, 100], 'Accelerator pedal': [0, 100], 'Throttle': [0, 100],
    'Engine torque': TQ, 'Engine power (engine unit)': KW, 'Vehicle speed': [0, 260],
    'Coolant': COOLANT, 'Coolant, radiator outlet': [20, 120], 'Engine oil (after filter)': OIL, 'Engine oil in the sump': OIL,
    'Intake air': [-20, 80], 'Charge air before throttle': [-20, 100], 'Gearbox': [20, 130, { warn: 110, red: 120 }],
    'Oil pressure': [0, 6], 'Boost': [0, 2, { grow: true }], 'Charge pressure (absolute)': [0.8, 3, { grow: true }],
    'High pressure fuel (rail)': [0, 350], 'Low pressure fuel': [0, 8], 'Fuel consumption': [0, 40, { grow: true }],
    'Fuel mass flow': [0, 30, { grow: true }], 'Fuel in the tank': TANK, 'Ignition angle': [-10, 50],
};
const BY_UNIT = {
    '°C': [0, 150], bar: [0, 3, { grow: true }], '%': [0, 100], 'km/h': [0, 260], rpm: RPM, V: [10, 16], l: [0, 60],
    kW: KW, Nm: TQ, 'l/h': [0, 40, { grow: true }], 'l/100 km': [0, 30, { grow: true }], g: [-1.5, 1.5], km: [0, 1000],
    mpg: [0, 60, { grow: true }],
};
/** the smallest 1 / 2 / 2.5 / 5 x 10^n at or above v */
function niceCeil(v) {
    if (!(v > 0)) return 1;
    const e = Math.pow(10, Math.floor(Math.log10(v)));
    return [1, 2, 2.5, 5, 10].map((m) => m * e).find((x) => x >= v * 0.9999);
}
/** v rounded up to a whole number of a round step (about a fifth of it): 50.7 -> 60, 1.2 -> 1.25 */
function niceUp(v) {
    if (!(v > 0)) return 1;
    const st = niceCeil(v / 5);
    return Math.ceil(v / st - 1e-9) * st;
}
/**
 * A value's range: { min, max, zones, div, red }. key = its gauge value's key ('sig:rpm', '18:useful:Coolant' ...),
 * useful = its Useful entry's name, seen = { lo, hi } of the values so far (ranges that grow, and values without one).
 */
function scale(key, useful, unit, seen) {
    // in °F: the °C scale, its ends rounded out to tens of °F (the zones where they are)
    if (unit === '°F') {
        const F = (c) => c * 1.8 + 32, C = (f) => (f - 32) / 1.8;
        const c = scale(key, useful, '°C', seen ? { lo: C(seen.lo), hi: C(seen.hi) } : null);
        return {
            min: Math.floor(F(c.min) / 10) * 10, max: Math.ceil(F(c.max) / 10) * 10,
            zones: c.zones.map((z) => ({ from: F(z.from), to: z.to === c.max ? Math.ceil(F(c.max) / 10) * 10 : F(z.to), color: z.color })),
            div: c.div, red: c.red !== undefined ? F(c.red) : undefined,
        };
    }
    // another unit Settings converts to (psi, lb-ft, hp, mph, gal ...): the scale in the car's unit, its ends rounded
    // out to round numbers; mpg runs the other way round from l/100 km: its own scale, or from the values seen
    const conv = UNITS.back(unit);
    if (conv && !conv.inverse && conv.base !== unit) {
        const to = (x) => x * conv.k + conv.o, from = (x) => (x - conv.o) / conv.k;
        const c = scale(key, useful, conv.base, seen ? { lo: from(seen.lo), hi: from(seen.hi) } : null);
        const step = niceCeil((to(c.max) - to(c.min)) / 10), lo = Math.floor(to(c.min) / step + 1e-9) * step, hi = Math.ceil(to(c.max) / step - 1e-9) * step;
        return {
            min: lo, max: hi, zones: c.zones.map((z) => ({ from: to(z.from), to: z.to === c.max ? hi : to(z.to), color: z.color })),
            div: c.div, red: c.red !== undefined ? to(c.red) : undefined,
        };
    }
    const sig = /^sig:/.test(key || '') ? key.slice(4) : null;
    const s = conv && conv.inverse ? BY_UNIT[unit] || null : (sig && BY_SIGNAL[sig]) || (useful && BY_USEFUL[useful]) || BY_UNIT[unit] || null;
    let min, max;
    const o = (s && s[2]) || {};
    if (s) {
        min = s[0]; max = s[1];
        if (o.grow && seen && seen.hi > max) max = niceUp(seen.hi * 1.05);
    } else {
        // nothing known: from 0 (or the lowest value, when below 0) to a round number above the highest
        const lo = seen ? seen.lo : 0, hi = seen ? seen.hi : 1;
        min = lo < 0 ? -niceUp(-lo * 1.1) : 0;
        max = niceUp(Math.max(hi * 1.2, min < 0 ? -min : 0, 1e-6));
    }
    const zones = [];
    if (o.warn !== undefined) zones.push({ from: o.warn, to: o.red !== undefined ? o.red : max, color: 'warn' });
    if (o.red !== undefined) zones.push({ from: o.red, to: max, color: 'crit' });
    return { min, max, zones, div: o.div, red: o.red };
}

/* ---------- drawing ---------- */
const isNum = (x) => typeof x === 'number' && isFinite(x);
const numText = (s) => {
    const v = s.n.toFixed(s.d || 0);
    return /^-0(\.0+)?$/.test(v) ? v.slice(1) : v;
};
/** the slot boxes of a layout in (x, y, w, h); small = the widget's arrangement */
function boxes(L, x, y, w, h, small) {
    const g = small ? 8 : 12, n = L.slots.length;
    const row = (k, yy, hh, x0, ww) => Array.from({ length: k }, (_, i) => {
        const bw = (ww - g * (k - 1)) / k;
        return { x: x0 + i * (bw + g), y: yy, w: bw, h: hh };
    });
    const half = (h - g) / 2;
    switch (L.id) {
        case 'dial2': {
            const dw = small ? Math.min(h, w * 0.5) : Math.min(560, w * 0.38);
            return [{ x, y, w: dw, h }].concat(row(1, y, half, x + dw + g, w - dw - g), row(1, y + half + g, half, x + dw + g, w - dw - g));
        }
        case 'dial3': {
            // the dial on the left, the first number over the other two
            const dw = small ? Math.min(h, w * 0.45) : Math.min(560, w * 0.38), rx = x + dw + g, rw = w - dw - g;
            return [{ x, y, w: dw, h }].concat(row(1, y, half, rx, rw), row(2, y + half + g, half, rx, rw));
        }
        case 'bars2': return [{ x, y, w, h: half }, { x, y: y + half + g, w, h: half }];
        case 'bar3': return [{ x, y, w, h: half }].concat(row(3, y + half + g, half, x, w));
        case 'nums4': return small ? row(2, y, half, x, w).concat(row(2, y + half + g, half, x, w)) : row(4, y, h, x, w);
        case 'dial5': {
            // the dial on the left, four numbers two by two next to it
            const dw = small ? Math.min(h, w * 0.4) : Math.min(520, w * 0.34), rx = x + dw + g, rw = w - dw - g;
            return [{ x, y, w: dw, h }].concat(row(2, y, half, rx, rw), row(2, y + half + g, half, rx, rw));
        }
        case 'nums6': return row(3, y, half, x, w).concat(row(3, y + half + g, half, x, w));
        default: return row(n, y, h, x, w);          // dials side by side
    }
}

/**
 * Draws a screen. slots: what each gauge shows - { empty } or { name, text, dim, warn, n (number or
 * null), u, d, sc (scale), peak, hist, more ({ label, text }: a second figure, small, modern theme) } - in the layout's order; hl = the gauge to mark (browsing) or -1.
 * fit(cv, text, size, width, opt) shortens a text to a width. -> true while a gauge full screen still moves.
 */
function draw(cv, t, G, L, slots, box, small, hl, fit) {
    moving = false;
    boxes(L, box.x, box.y, box.w, box.h, small).forEach((b, i) => {
        const s = slots[i] || { empty: true };
        // a text (gear 'D4', 'standing' ...) shows as a number would, whatever the gauge
        // every cylinder's misfires: their cells, whatever the gauge
        const kind = s.empty ? 'empty' : s.cyls && isNum(s.n) ? 'cyls' : !isNum(s.n) && s.text && !s.dim ? 'num' : L.slots[i];
        (small ? SMALL : modern() ? FULL : CLASSIC)[kind](cv, t, G, s, b, fit, i);
        if (i === hl) cv.strokeRoundRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8, 8, 3, t.sel || t.accent);
    });
    return moving;
}

const valueOf = (s) => (isNum(s.n) ? s.n : null);
/** a cylinder well ahead of the others: 5 or more, and at least 3 times the cylinders' median */
function standsOut(c, cyls) {
    const v = cyls.filter(isNum).sort((a, b) => a - b), med = v.length ? v[Math.floor((v.length - 1) / 2)] : 0;
    return isNum(c) && c >= 5 && c >= 3 * med;
}
/** a cell per cylinder in (x, y, w, h): its number over its count (names: the cylinders' numbers; small: the count only) */
function cylCells(cv, t, G, s, x, y, w, h, small) {
    const n = s.cyls.length, gap = small ? 4 : 8, cw = (w - gap * (n - 1)) / n;
    s.cyls.forEach((c, i) => {
        const cx = x + i * (cw + gap), hit = standsOut(c, s.cyls), name = String((s.names && s.names[i]) || i + 1);
        cv.roundRect(cx, y, cw, h, small ? 5 : 8, G.withAlpha(hit ? t.warn : t.track, hit ? 0.25 : 0.9));
        const cz = Math.max(12, Math.round(Math.min(small ? 26 : 56, cw * 0.42, h * (small ? 0.62 : 0.42))));
        if (!small) cv.text((cw > 84 ? 'Cyl ' : '') + name, cx + cw / 2, y + Math.min(30, h * 0.36), Math.min(22, Math.max(14, Math.round(cw * 0.26))), t.dim, { align: 'center', font: 'bold' });
        cv.text(isNum(c) ? String(c) : '-', cx + cw / 2, small ? y + h / 2 + cz * 0.36 : y + h - Math.max(6, h * 0.14), cz, !isNum(c) ? t.dim : hit ? t.warn : t.text, { align: 'center', font: 'num' });
    });
}
/*
 * Full screen in the modern theme (kit/look.js): each gauge stands open in the room, a corner of light around it. Its number and arc glide to
 * the value; while one still does, draw() says so (true), else nothing on the page moves.
 */
let moving = false;
/** a value on its way to where it is now */
function glide(G, key, v) {
    if (!isNum(v)) { G.smooth(key, null); return null; }
    const x = G.smooth(key, v, 14);
    if (Math.abs(x - v) < 0.002 * Math.max(1, Math.abs(v))) return v;
    moving = true;
    return x;
}
const SIDE = 24;
/** the colour of a value: its zone's (warning, limit), else dflt */
function colourOf(s, dflt) {
    for (const z of (s.sc && s.sc.zones) || []) if (isNum(s.n) && s.n >= z.from && s.n <= z.to) return z.color === 'crit' ? LOOK.RED : LOOK.ORANGE;
    return dflt;
}
const share = (s, v) => Math.max(0, Math.min(1, (v - s.sc.min) / (s.sc.max - s.sc.min || 1)));
const name = (cv, s, b, x, y, o) => LOOK.text(cv, short(s.name), x, y, 27, LOOK.SOFT, Object.assign({ bold: true, max: b.w - 2 * SIDE }, o));
/** a number with its unit, as large as size and w let it be, its left end (or middle) at x */
function figure(cv, s, x, y, w, size, align) {
    const v = isNum(s.n) ? numText(s) : s.text || '--', text = !isNum(s.n), font = { font: 'bold', literal: true }, uf = { font: 'label', literal: true };
    if (text && (s.dim || s.warn)) size = Math.min(size, 40);
    const wide = (z) => cv.textWidth(v, z, font) + (s.u && !text ? cv.textWidth(s.u, z * 0.34, uf) + z * 0.1 : 0);
    const all = wide(size);
    if (all > w) size = Math.max(22, size * w / all);
    const x0 = align === 'center' ? x - Math.min(w, wide(size)) / 2 : x;
    const nw = LOOK.text(cv, v, x0, y, size, text && s.warn ? LOOK.ORANGE : text && s.dim ? LOOK.DIM : colourOf(s, LOOK.WHITE), { bold: true, lit: !text, max: w });
    if (s.u && !text) LOOK.text(cv, s.u, x0 + nw + size * 0.1, y, size * 0.34, LOOK.DIM, { lit: true });
}
/** the second figure a gauge may have, small and dim: its label over it, right-aligned at x; its width */
const MORE_W = 126;
function second(cv, s, x, y) {
    LOOK.text(cv, s.more.label, x, y - 30, 18, LOOK.DIM, { align: 'right', max: MORE_W - 6 });
    LOOK.text(cv, s.more.text, x, y, 28, LOOK.DIM, { lit: true, align: 'right', max: MORE_W - 6 });
}
const FULL = {
    empty(cv, t, G, s, b) {
        const cx = b.x + b.w / 2, cy = b.y + b.h / 2 - 14;
        cv.line(cx - 17, cy, cx + 17, cy, 4, LOOK.SOFT); cv.line(cx, cy - 17, cx, cy + 17, 4, LOOK.SOFT);
        LOOK.text(cv, 'Choose a value', cx, cy + 58, 25, LOOK.DIM, { align: 'center', max: b.w - 40 });
    },
    dial(cv, t, G, s, b, fit, i) {
        const r = Math.max(60, Math.min(b.w / 2 - 40, (b.h - 40) / 1.78)), cx = b.x + b.w / 2, cy = b.y + 20 + r, th = 11;
        const v = glide(G, 'liveGauge:' + i + ':' + s.name, valueOf(s)), A = (f) => -135 + 270 * f;
        cv.arc(cx, cy, r - th, r, -135, 135, LOOK.white(0.09), { round: true });
        ((s.sc && s.sc.zones) || []).forEach((z) => cv.arc(cx, cy, r + 5, r + 8, A(share(s, z.from)), A(share(s, z.to)), z.color === 'crit' ? LOOK.RED : LOOK.ORANGE));
        if (v !== null) {
            const a = A(share(s, v)), k = a * Math.PI / 180, c = colourOf(s, LOOK.C.line), tx = cx + Math.sin(k) * (r - th / 2), ty = cy - Math.cos(k) * (r - th / 2);
            if (a > -134) cv.arc(cx, cy, r - th, r, -135, a, c, { round: true });
            LOOK.glow(cv, tx, ty, 46, c, 0.55);
            cv.circle(tx, ty, 8, LOOK.WHITE);
        }
        if (isNum(s.peak) && (v === null || s.peak > v)) { const p = A(share(s, s.peak)); cv.arc(cx, cy, r - th - 5, r + 3, p - 0.9, p + 0.9, t.hang || LOOK.RED); }
        const div = s.sc.div || 1, d = s.sc.div ? 0 : s.sc.max - s.sc.min < 5 ? 1 : 0, e = (r - th / 2) * 0.7071;
        // the scale's numbers round the dial, inside the arc
        const st = G.niceStep(s.sc.max - s.sc.min, 8);
        if (r > 110) for (let q = Math.ceil(s.sc.min / st - 1e-9) * st; q <= s.sc.max + 1e-9; q += st) {
            const k = A(share(s, q)) * Math.PI / 180, sn = Math.sin(k), cs = -Math.cos(k);
            cv.line(cx + sn * (r - th - 4), cy + cs * (r - th - 4), cx + sn * (r - th - 12), cy + cs * (r - th - 12), 2, LOOK.white(0.35));
            if (q > s.sc.min + st * 0.3 && q < s.sc.max - st * 0.3) LOOK.text(cv, (q / div).toFixed(st / div % 1 ? 1 : 0), cx + sn * (r - th - 28), cy + cs * (r - th - 28) + 7, 19, LOOK.DIM, { lit: true, align: 'center' });
        }
        LOOK.text(cv, (s.sc.min / div).toFixed(d), cx - e - 2, cy + e + 32, 22, LOOK.DIM, { lit: true, align: 'center' });
        LOOK.text(cv, (s.sc.max / div).toFixed(d), cx + e + 2, cy + e + 32, 22, LOOK.DIM, { lit: true, align: 'center' });
        figure(cv, isNum(s.n) ? Object.assign({}, s, { u: '' }) : s, cx, cy + r * 0.17, r * 1.4, r * 0.56, 'center');
        if (isNum(s.n) && s.u) LOOK.text(cv, s.u, cx, cy + r * 0.45, 27, LOOK.DIM, { lit: true, align: 'center' });
        if (s.more) LOOK.text(cv, LOOK.pieces(s.more.label) + ' ' + s.more.text, cx, cy + r * 0.45 + 28, 20, LOOK.DIM, { lit: true, align: 'center', max: r * 1.2 });
        name(cv, s, b, cx, cy + e + 32, { align: 'center', max: Math.max(120, 2 * e - 70) });
    },
    bar(cv, t, G, s, b, fit, i) {
        LOOK.tile(cv, b.x, b.y, b.w, b.h);
        const x = b.x + SIDE, w = b.w - 2 * SIDE, y = b.y + b.h - 66, h = 18, v = glide(G, 'liveGauge:' + i + ':' + s.name, valueOf(s));
        name(cv, s, b, x, b.y + 42);
        figure(cv, s, x, y - 26, w - (s.more ? MORE_W : 0), Math.min(92, b.h - 140));
        if (s.more) second(cv, s, b.x + b.w - SIDE, y - 26);
        cv.roundRect(x, y, w, h, 4, LOOK.white(0.08));
        ((s.sc && s.sc.zones) || []).forEach((z) => { const a = share(s, z.from), e = share(s, z.to); cv.fillRect(x + a * w, y + h + 4, (e - a) * w, 3, z.color === 'crit' ? LOOK.RED : LOOK.ORANGE); });
        if (v !== null) {
            const f = share(s, v), c = colourOf(s, LOOK.C.line), e = x + f * w;
            if (f > 0.004) { if (cv.gradientRect) cv.gradientRect(x, y, f * w, h, [[0, c + '30'], [1, c]]); else cv.fillRect(x, y, f * w, h, c); }
            LOOK.glow(cv, e, y + h / 2, 48, c, 0.55);
            cv.roundRect(e - 2, y - 5, 5, h + 10, 2, LOOK.WHITE);
        }
        if (isNum(s.peak) && (v === null || s.peak > v)) cv.fillRect(x + share(s, s.peak) * w - 1.5, y - 4, 3, h + 8, t.hang || LOOK.RED);
        const step = G.niceStep(s.sc.max - s.sc.min, 8), div = s.sc.div || 1, d = s.sc.div ? 0 : step % 1 ? 1 : 0;
        for (let q = Math.ceil(s.sc.min / step - 1e-9) * step; q <= s.sc.max + 1e-9; q += step) {
            LOOK.text(cv, (q / div).toFixed(d), x + share(s, q) * w, y + h + 32, 22, LOOK.DIM, { lit: true, align: q <= s.sc.min ? 'left' : q >= s.sc.max - step * 0.2 ? 'right' : 'center' });
        }
    },
    // the total big, a cell per cylinder below it
    cyls(cv, t, G, s, b) {
        LOOK.tile(cv, b.x, b.y, b.w, b.h);
        const ch = Math.max(44, Math.min(150, b.h * 0.42)), big = Math.max(34, Math.min(110, b.h - ch - 90));
        name(cv, s, b, b.x + SIDE, b.y + 42);
        LOOK.text(cv, numText(s), b.x + SIDE, b.y + 54 + big * 0.8, big, s.n && s.cyls.some((c) => standsOut(c, s.cyls)) ? LOOK.ORANGE : LOOK.WHITE, { bold: true, lit: true });
        cylCells(cv, t, G, s, b.x + SIDE, b.y + b.h - 16 - ch, b.w - 2 * SIDE, ch, false);
    },
    num(cv, t, G, s, b) {
        LOOK.tile(cv, b.x, b.y, b.w, b.h);
        const x = b.x + SIDE, w = b.w - 2 * SIDE, h = (s.hist || []).filter(isNum), trace = h.length > 2 && b.h > 150 && isNum(s.n), size = Math.min(104, b.h * 0.44);
        name(cv, s, b, x, b.y + 42, trace ? { max: w - 100 } : null);
        figure(cv, s, x, b.y + 58 + size * 0.86, w - (s.more ? MORE_W : 0), size);
        if (s.more) second(cv, s, b.x + b.w - 12, b.y + 58 + size * 0.86);
        if (!trace) return;
        LOOK.text(cv, 'last 5 min', b.x + b.w - 12, b.y + 40, 18, LOOK.DIM, { align: 'right' });
        // the last 5 minutes as a line, their lowest and highest at its end
        const lo = Math.min.apply(null, h), hi = Math.max.apply(null, h), top = b.y + 58 + size + 14, room = b.y + b.h - 16 - top, th = Math.min(110, room);
        if (th < 18) return;
        // too low for both at its end: the lowest before it, the highest after it
        const low = th <= 34, x0 = low ? x + 110 : x;
        const y = top + (room - th) / 2, tw = w - 110 - (x0 - x), f = (v) => y + th - (hi > lo ? (v - lo) / (hi - lo) : 0.5) * th;
        cv.polyline(h.map((v, k) => [x0 + k / (h.length - 1) * tw, f(v)]), 2.5, LOOK.white(0.5));
        LOOK.glow(cv, x0 + tw, f(h[h.length - 1]), 18, LOOK.C.line, 0.6); cv.circle(x0 + tw, f(h[h.length - 1]), 4, LOOK.WHITE);
        LOOK.text(cv, LOOK.pieces('max') + ' ' + numText({ n: hi, d: s.d }), b.x + b.w - 12, y + (th > 34 ? 12 : th / 2 + 7), 20, LOOK.DIM, { lit: true, align: 'right' });
        if (low) LOOK.text(cv, LOOK.pieces('min') + ' ' + numText({ n: lo, d: s.d }), x, y + th / 2 + 7, 20, LOOK.DIM, { lit: true });
        else LOOK.text(cv, LOOK.pieces('min') + ' ' + numText({ n: lo, d: s.d }), b.x + b.w - 12, y + th + 2, 20, LOOK.DIM, { lit: true, align: 'right' });
    },
};

/** full screen in the classic theme: kit/gauges.js panels */
const CLASSIC = {
    empty(cv, t, G, s, b, fit, i) {
        G.panel(cv, t, b.x, b.y, b.w, b.h, 'Gauge ' + (i + 1));
        cv.text(fit(cv, 'Tap or press here to choose its value', 22, b.w - 40), b.x + b.w / 2, b.y + b.h / 2 + 20, 22, t.dim, { align: 'center' });
    },
    dial(cv, t, G, s, b, fit) {
        G.panel(cv, t, b.x, b.y, b.w, b.h, fit(cv, s.name, 26, b.w - 36, { font: 'bold' }));
        const r = Math.max(60, Math.min(b.w / 2 - 40, (b.h - 70) / 2 - 8));
        G.radial(cv, t, b.x + b.w / 2, b.y + 60 + (b.h - 60) / 2, r, {
            value: valueOf(s), min: s.sc.min, max: s.sc.max, zones: s.sc.zones, decimals: s.d, peak: s.peak, showPeak: false,
            unit: s.u, tickDiv: s.sc.div, tickDecimals: s.sc.div ? 0 : s.sc.max - s.sc.min < 5 ? 1 : 0, limit: s.sc.red,
        });
    },
    bar(cv, t, G, s, b, fit) {
        const step = G.niceStep(s.sc.max - s.sc.min, 8);
        G.segBar(cv, t, b.x, b.y, b.w, b.h, {
            label: fit(cv, s.name, 26, b.w - 360, { font: 'bold' }), value: valueOf(s), unit: s.u, decimals: s.d, min: s.sc.min, max: s.sc.max,
            step: step / 2, scale: { every: step, div: s.sc.div, decimals: s.sc.div ? 0 : step % 1 ? 1 : 0 }, peak: s.peak,
            ramp: 'hot', limit: s.sc.red !== undefined ? s.sc.red : s.sc.max,
        });
    },
    // the total big, a cell per cylinder below it
    cyls(cv, t, G, s, b, fit) {
        G.panel(cv, t, b.x, b.y, b.w, b.h, fit(cv, s.name, 26, b.w - 36, { font: 'bold' }));
        const ch = Math.max(44, Math.min(150, b.h * 0.42)), big = Math.max(34, Math.min(110, b.h - ch - 90));
        const tw = cv.text(numText(s), b.x + 18, b.y + 52 + big * 0.8, big, s.n === 0 ? t.text : s.cyls.some((c) => standsOut(c, s.cyls)) ? t.warn : t.text, { font: 'num' });
        if (b.w - tw > 180) cv.text('total', b.x + 30 + tw, b.y + 52 + big * 0.8, 24, t.dim);
        cylCells(cv, t, G, s, b.x + 18, b.y + b.h - 16 - ch, b.w - 36, ch, false);
    },
    num(cv, t, G, s, b, fit) {
        const name = fit(cv, s.name, 26, b.w - 36, { font: 'bold' });
        if (isNum(s.n)) {
            const h = (s.hist || []).filter(isNum), lo = h.length ? Math.min.apply(null, h) : null, hi = h.length ? Math.max.apply(null, h) : null;
            const sub = h.length > 2 && b.h > 150 ? 'last 5 min  ·  min ' + numText({ n: lo, d: s.d }) + '  max ' + numText({ n: hi, d: s.d }) : null;
            G.stat(cv, t, b.x, b.y, b.w, b.h, { label: name, value: s.n, unit: s.u, decimals: s.d, history: s.hist, zones: s.sc && s.sc.zones, sub });
            return;
        }
        G.panel(cv, t, b.x, b.y, b.w, b.h, name);
        // a text the value has (gear 'D4') big; what there is instead ('no data', 'calibrating') smaller
        const size = s.dim || s.warn ? 30 : Math.min(80, b.h * 0.36);
        cv.text(fit(cv, s.text, size, b.w - 36, { font: 'bold' }), b.x + 18, b.y + 52 + Math.min(80, b.h * 0.36) * 0.85, size, s.warn ? t.warn : s.dim ? t.dim : t.text, { font: 'bold' });
    },
};

/** the widget's (both themes): no light (the home screen draws the widget's background), small labels */
// (letter spacing isn't in the measured width: 15 % kept for it)
// (bright: over the home screen's background the theme's dim grey is hard to read)
const label = (cv, t, G, s, x, y, w, fit, align) => cv.text(fit(cv, short(s), 13, w * 0.85, { font: 'bold' }), x, y, 13, G.withAlpha(t.text, 0.78), { align: align || 'left', font: 'bold', spacing: 0.3 });
/** a name without its explanation in brackets, for the widget's small labels */
const short = (name) => String(name).replace(/\s*\([^)]*\)\s*$/, '') || String(name);
/** a number and its unit as big as fits in w (at most `size`); returns nothing */
function bigNumber(cv, t, s, x, y, w, size, fit, align) {
    if (!isNum(s.n)) {
        const sz = Math.min(size, s.dim || s.warn ? 18 : 30);
        cv.text(fit(cv, s.text, sz, w, { font: 'bold' }), x, y, sz, s.warn ? t.warn : s.dim ? t.dim : t.text, { align: align || 'left', font: 'bold' });
        return;
    }
    const v = numText(s), us = s.u ? ' ' + s.u : '';
    let sz = size;
    const width = (z) => cv.textWidth(v, z, { font: 'num' }) + (us ? cv.textWidth(us, Math.max(12, Math.round(z * 0.4))) : 0);
    while (sz > 18 && width(sz) > w) sz -= 2;
    const uz = Math.max(12, Math.round(sz * 0.4)), vw = cv.textWidth(v, sz, { font: 'num' }), all = width(sz);
    const x0 = align === 'center' ? x - all / 2 : align === 'right' ? x - all : x;
    let c = t.text;
    for (const z of (s.sc && s.sc.zones) || []) if (s.n >= z.from && s.n <= z.to) c = t[z.color] || c;
    cv.text(v, x0, y, sz, c, { font: 'num' });
    if (us) cv.text(us, x0 + vw, y, uz, t.dim);
}
const SMALL = {
    empty() {},
    cyls(cv, t, G, s, b, fit) {
        label(cv, t, G, s.name, b.x, b.y + 16, b.w, fit);
        const h = Math.max(22, Math.min(64, b.h - 28));
        cylCells(cv, t, G, s, b.x, b.y + 24 + Math.max(0, (b.h - 28 - h) / 2), b.w, h, true);
    },
    dial(cv, t, G, s, b, fit) {
        const r = Math.min(b.w / 2 - 4, b.h / 2 - 6), cx = b.x + b.w / 2, cy = b.y + b.h / 2 - 2;
        G.radial(cv, t, cx, cy, r, {
            value: valueOf(s), min: s.sc.min, max: s.sc.max, zones: s.sc.zones, decimals: s.d, peak: s.peak, showPeak: false,
            tickLabels: false, ticks: r < 60 ? 6 : 10, limit: s.sc.red,
        });
        if (s.u) cv.text(s.u, cx, cy + Math.round(r * 0.62) * 0.32 + Math.max(14, r * 0.2), Math.max(12, Math.round(r * 0.17)), t.dim, { align: 'center' });
        label(cv, t, G, s.name, cx, cy + r * 0.92, b.w - 4, fit, 'center');
    },
    bar(cv, t, G, s, b, fit) {
        // the sport display bar, its label shortened to leave room for the value
        const vw = cv.textWidth(isNum(s.n) ? numText(s) : '--', 44, { font: 'num' }) + (s.u ? cv.textWidth(' ' + s.u, 26) : 0);
        G.bar(cv, t, b.x, b.y + Math.max(0, (b.h - 92) / 2), b.w, 92, {
            label: fit(cv, short(s.name), 22, (b.w - vw - 24) * 0.88, { font: 'bold' }), value: valueOf(s), unit: s.u, decimals: s.d,
            min: s.sc.min, max: s.sc.max, niceMax: true, ramp: 'hot', peak: s.peak, zones: s.sc.zones,
        });
    },
    num(cv, t, G, s, b, fit) {
        if (b.h > 130) {
            // a whole column (a text in a dial's place): label and value in its middle
            const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
            label(cv, t, G, s.name, cx, cy - 26, b.w, fit, 'center');
            bigNumber(cv, t, s, cx, cy + 30, b.w, 56, fit, 'center');
            return;
        }
        label(cv, t, G, s.name, b.x, b.y + 16, b.w, fit);
        bigNumber(cv, t, s, b.x, b.y + Math.min(b.h - 8, 16 + Math.min(56, b.h - 30)), b.w, Math.min(56, b.h - 34), fit);
    },
};

/*
 * The widget's picture: the HMI scales it up (about 2x on the G20) and crops a share of each edge
 * (app.json startWidget.safe: [x, y] or [left, top, right, bottom]); next to the edges it fades the
 * picture, at the top most. fit (Settings) keeps the gauges that much further in: [left, top, right, bottom].
 */
const FIT = { large: [0, 0.03, 0, 0], medium: [0.06, 0.1, 0.06, 0.03], small: [0.11, 0.16, 0.11, 0.07] };
function widgetBox(w, h, safe, fit) {
    const sf = Array.isArray(safe) && safe.length === 4 ? safe : Array.isArray(safe) && safe.length === 2 ? [safe[0], safe[1], safe[0], safe[1]] : [0.09, 0.1, 0.09, 0.1];
    const f = FIT[fit] || FIT.medium;
    const l = Math.round(w * (sf[0] + f[0])), tp = Math.round(h * (sf[1] + f[1])), r = Math.round(w * (sf[2] + f[2])), b = Math.round(h * (sf[3] + f[3]));
    return { x: l, y: tp, w: w - l - r, h: h - tp - b };
}

module.exports = { LAYOUTS, DEFAULTS, MAX_SLOTS, MAX_SCREENS, PEAK_MS, KINDS, layout, nextLayout, scale, niceCeil, niceUp, boxes, draw, numText, short, FIT, widgetBox };

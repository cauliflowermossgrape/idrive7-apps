'use strict';
/**
 * ready.js - is the car ready for harder driving (from Ready Check, #252)? Apart from the drawing, so it can be tested.
 *
 *   checks(s, set) -> [{ key, label, value, unit, state: 'ok' | 'cold' | 'check' | 'hot' | 'none', scale, zones, temp, warm, word, which, fuel }]
 *       s   = { oil, coolant, gearbox, soc12, range, fuel, tyres: { lowest, which } } (deg C, %, km, l, share of target)
 *       set = { warmOil, warmCoolant, warmGearbox }
 *   verdict(list) -> { state, hot: [key], cold: [key] }
 *
 * Temperatures decide the verdict (cold, too hot). The 12 V battery, fuel and tyres never block it: they are things to
 * check.
 */
const isNum = (v) => typeof v === 'number' && isFinite(v);
// above these the value is no longer "fine" (check) and then too hot; the Warm-up tab eases off the gearbox at 125 deg C
const HOT = { oil: [115, 125], coolant: [110, 118], gearbox: [110, 125] };

function temp(key, label, v, warm) {
    const [check, hot] = HOT[key];
    const zones = [{ from: -40, to: warm, color: 'cold' }, { from: warm, to: check, color: 'go' }, { from: check, to: hot, color: 'warn' }, { from: hot, to: 160, color: 'crit' }];
    const base = { key, label, value: v, unit: 'C', scale: [0, 150], zones, temp: true, warm };
    return Object.assign(base, { state: !isNum(v) ? 'none' : v < warm ? 'cold' : v >= hot ? 'hot' : v >= check ? 'check' : 'ok' });
}

function checks(s, set) {
    const out = [
        temp('oil', 'Engine oil', s.oil, set.warmOil),
        temp('coolant', 'Coolant', s.coolant, set.warmCoolant),
        temp('gearbox', 'Gearbox oil', s.gearbox, set.warmGearbox),
    ];
    const b = s.soc12;
    out.push({ key: 'battery', label: '12 V battery', value: b, unit: '%', scale: [0, 100],
        zones: [{ from: 0, to: 50, color: 'crit' }, { from: 50, to: 70, color: 'warn' }, { from: 70, to: 100, color: 'go' }],
        state: !isNum(b) ? 'none' : b < 70 ? 'check' : 'ok', word: b < 50 ? 'Low charge' : 'A little low' });
    const r = s.range;
    out.push({ key: 'fuel', label: 'Fuel', value: r, unit: 'km', scale: [0, 800],
        zones: [{ from: 0, to: 80, color: 'crit' }, { from: 80, to: 150, color: 'warn' }, { from: 150, to: 800, color: 'go' }],
        state: !isNum(r) ? 'none' : r < 150 ? 'check' : 'ok', word: r < 80 ? 'Fill up soon' : 'Running low', fuel: s.fuel });
    const ty = s.tyres || {}, lo = ty.lowest;
    out.push({ key: 'tyres', label: 'Tyre pressure', value: isNum(lo) ? Math.round(lo * 100) : null, unit: '%', scale: [70, 110],
        zones: [{ from: 70, to: 90, color: 'crit' }, { from: 90, to: 95, color: 'warn' }, { from: 95, to: 110, color: 'go' }],
        state: !isNum(lo) ? 'none' : lo < 0.95 ? 'check' : 'ok', which: ty.which || '' });
    return out;
}

function verdict(list) {
    const temps = list.filter((c) => c.temp), of = (st) => temps.filter((c) => c.state === st).map((c) => c.key), hot = of('hot'), cold = of('cold');
    return { state: temps.every((c) => c.state === 'none') ? 'none' : hot.length ? 'hot' : cold.length ? 'cold' : 'ok', hot, cold };
}

module.exports = { checks, verdict, HOT };

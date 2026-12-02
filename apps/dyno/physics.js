'use strict';
/**
 * physics.js - Virtual Dyno: power and torque from a pull, as a road-load model (no car, no screen: tested by
 * kit/tools/test_dyno.js against a made-up car whose power is known).
 *
 * At the wheels, every moment of a pull:
 *     P_wheel = (m_eff * a + m * g * sin(slope)) * v  +  1/2 * rho * CdA * v^3  +  Crr * m * g * v
 *     m_eff   = m + J_wheels / r^2 + J_engine * (w_engine / v)^2      the car plus its spinning parts, seen at the wheels
 *     P_crank = P_wheel / (1 - drivetrain loss),  torque = P_crank / w_engine
 *
 * - a: from the wheel speed: the slope of a least-squares line through the speed samples within +-ACC_MS of the
 *   moment (centred, so it lags nothing). The body's acceleration sensor reads a + g * sin(slope) + g * sin(pitch):
 *   the body squats under hard acceleration (about a degree: 2-4 % of the power at 0.4 g) and the reading is filtered
 *   (shifting the curve along the rpm), so the sensor gives only the road's slope, from the cruise just before the
 *   pull (sensor minus wheel speed, where the body is level). accel 'sensor' keeps the old way (the sensor alone).
 * - m_eff: w_engine / v is the overall gear ratio over the tyre radius (rpm / speed), so the engine side's share needs
 *   no gear and no tyre size: 4-8 % in 3rd gear, 10-20 % in 2nd, more in 1st. Leaving it out read low, by gear.
 * - rho: from the outside temperature and pressure (dry air), the drag term only.
 * - Weather correction to standard air: SAE J1349 (99 kPa dry, 25 deg C) or DIN 70020 (101.3 kPa, 20 deg C), so pulls
 *   on a hot day and a cold one compare.
 *
 *   analyse(pts, pre, o) -> { curve: [{ rpm, p, t, ecu }], peakP, peakPrpm, peakT, peakTrpm, slope, slopeKnown, cf, ecuLoss }
 *       pts: one gear's samples [{ t (ms), rpm, v (km/h), g (sensor, in g), ecu (Nm or null) }], in time order
 *       pre: the samples from the seconds before the pull (the same shape), for the road's slope
 *       o:   { m (kg), loss (%), cda, rho, crr, accel: 'wheel' | 'sensor', inertia: { wheelsKg, engineJ } | null, cf }
 *   slopeOf(pre) -> { slope (m/s^2 along the road: g * sin), known }
 *   powerAt(s, a, slope, o) -> crank power (W) of one sample
 *   regress(ts, vs, t, half) -> acceleration (m/s^2) at t, or null
 *   airDensity(tempC, kPa), sae(tempC, kPa), din(tempC, kPa), inertia(engine)
 */
const G0 = 9.80665, R_DRY = 287.05;
const BIN = 100, ACC_MS = 250, PRE_MS = 3000, CRUISE_A = 0.6;
// the spinning parts: four wheels with tyres and brake discs (~1.1 kg m^2 each at ~0.33 m: about 40 kg seen at the
// road), and the engine side (crank, flywheel or converter, gearbox input: kg m^2)
const INERTIA = { petrol: { wheelsKg: 40, engineJ: 0.2 }, diesel: { wheelsKg: 40, engineJ: 0.26 } };
const isNum = (x) => typeof x === 'number' && isFinite(x);

/** Dry air's density (kg/m^3); standard 20 deg C, 101.325 kPa for what isn't known. */
function airDensity(tempC, kPa) {
    const T = (isNum(tempC) && tempC > -45 && tempC < 65 ? tempC : 20) + 273.15;
    const p = (isNum(kPa) && kPa >= 50 && kPa <= 115 ? kPa : 101.325) * 1000;
    return p / (R_DRY * T);
}

/** SAE J1349 (2004) correction factor: 1 at 25 deg C, 99 kPa (dry); null without both. */
function sae(tempC, kPa) {
    if (!isNum(tempC) || !isNum(kPa) || kPa < 50 || kPa > 115) return null;
    return 1.176 * (99 / kPa) * Math.sqrt((tempC + 273) / 298) - 0.176;
}

/** DIN 70020 correction factor: 1 at 20 deg C, 101.3 kPa; null without both. */
function din(tempC, kPa) {
    if (!isNum(tempC) || !isNum(kPa) || kPa < 50 || kPa > 115) return null;
    return (101.3 / kPa) * Math.sqrt((tempC + 273) / 293);
}

function inertia(engine) { return INERTIA[engine === 'diesel' ? 'diesel' : 'petrol']; }

/** Acceleration (m/s^2) at t: the slope of the least-squares line of speed (m/s) over time within t +- half ms. */
function regress(ts, vs, t, half) {
    let n = 0, st = 0, sv = 0, stt = 0, stv = 0;
    for (let i = 0; i < ts.length; i++) {
        const dt = (ts[i] - t) / 1000;
        if (Math.abs(dt) > half / 1000) continue;
        n++; st += dt; sv += vs[i]; stt += dt * dt; stv += dt * vs[i];
    }
    const den = n * stt - st * st;
    if (n < 3 || den <= 1e-9) return null;
    return (n * stv - st * sv) / den;
}

/** The road's slope from the cruise before a pull: sensor minus wheel-speed acceleration where the body is level. */
function slopeOf(pre) {
    if (!pre || pre.length < 6) return { slope: 0, known: false };
    const ts = pre.map((s) => s.t), vs = pre.map((s) => s.v / 3.6), d = [];
    pre.forEach((s) => {
        if (!isNum(s.g) || !(s.v > 10)) return;
        const a = regress(ts, vs, s.t, 400);
        if (a !== null && Math.abs(a) < CRUISE_A) d.push(s.g * G0 - a);
    });
    if (d.length < 6) return { slope: 0, known: false };
    d.sort((x, y) => x - y);
    const slope = d[Math.floor(d.length / 2)];
    // more than ~10 %: not a road to measure on (or a bad reading)
    return Math.abs(slope) > 1 ? { slope: 0, known: false } : { slope, known: true };
}

/** Crank power (W) of one sample s ({ rpm, v km/h, g }) with acceleration a (m/s^2, wheel speed) on slope (m/s^2). */
function powerAt(s, a, slope, o) {
    const v = s.v / 3.6, m = o.m, w = s.rpm * Math.PI / 30;
    if (!(v > 1) || !isNum(a)) return null;
    const spin = o.inertia ? o.inertia.wheelsKg + o.inertia.engineJ * (w / v) * (w / v) : 0;
    // the sensor way: its reading carries the slope (and the squat) itself
    const push = o.accel === 'sensor' && isNum(s.g) ? m * s.g * G0 + spin * a : (m + spin) * a + m * slope;
    const wheel = push * v + 0.5 * o.rho * o.cda * v * v * v + o.crr * m * G0 * v;
    return wheel / (1 - o.loss / 100);
}

function analyse(pts, pre, o) {
    const sl = o.accel === 'sensor' ? { slope: 0, known: false } : slopeOf(pre);
    const ts = pts.map((s) => s.t), vs = pts.map((s) => s.v / 3.6), cf = isNum(o.cf) && o.cf > 0 ? o.cf : 1;
    const per = [], t0 = ts[0] + ACC_MS, t1 = ts[ts.length - 1] - ACC_MS;
    pts.forEach((s) => {
        // (the pull's first and last moments: the throttle steps there, a centred slope can't be fair to them)
        if (s.t < t0 || s.t > t1) return;
        const a = regress(ts, vs, s.t, ACC_MS);
        const p = powerAt(s, a, sl.slope, o);
        // (torque from each sample's own rpm: a bin's samples needn't sit at its middle)
        const w = s.rpm * Math.PI / 30;
        if (p !== null) per.push({ rpm: s.rpm, t: p * cf / w, ecu: s.ecu, wt: p * (1 - o.loss / 100) / w });
    });
    // 100 rpm bins, then a running mean over 5 of them
    const bins = {};
    per.forEach((x) => { const b = Math.round(x.rpm / BIN) * BIN; (bins[b] = bins[b] || []).push(x); });
    const mean = (xs, k) => { const v = xs.filter((x) => isNum(x[k])); return v.length ? v.reduce((a, x) => a + x[k], 0) / v.length : null; };
    const raw = Object.keys(bins).map(Number).sort((a, b) => a - b).map((k) => ({ rpm: k, t: mean(bins[k], 't'), ecu: mean(bins[k], 'ecu'), wt: mean(bins[k], 'wt') }));
    // (centred at the ends too: a one-sided window there leaned on the higher or lower rpm next to it, and power over
    // the bin's own rpm read some % off as torque)
    const curve = raw.map((c, i) => {
        const k = Math.min(2, i, raw.length - 1 - i), win = raw.slice(i - k, i + k + 1);
        const t = Math.max(0, win.reduce((a, x) => a + x.t, 0) / win.length);
        return { rpm: c.rpm, p: t * c.rpm * Math.PI / 30, t, ecu: c.ecu, wt: win.reduce((a, x) => a + x.wt, 0) / win.length };
    });
    if (!curve.length) return null;
    const pk = curve.reduce((a, c) => (c.p > a.p ? c : a), curve[0]);
    const tk = curve.reduce((a, c) => (c.t > a.t ? c : a), curve[0]);
    // the loss the engine unit's own torque implies: wheel torque (at the crank) over its torque, middle of the pull
    const ratios = curve.filter((c) => isNum(c.ecu) && c.ecu > 50 && c.wt > 0).map((c) => c.wt / c.ecu).sort((a, b) => a - b);
    const ecuLoss = ratios.length >= 5 ? Math.round((1 - ratios[Math.floor(ratios.length / 2)]) * 1000) / 10 : null;
    curve.forEach((c) => { delete c.wt; });
    return { curve, peakP: pk.p, peakPrpm: pk.rpm, peakT: tk.t, peakTrpm: tk.rpm, slope: sl.slope, slopeKnown: sl.known, cf, ecuLoss };
}

module.exports = { analyse, slopeOf, powerAt, regress, airDensity, sae, din, inertia, INERTIA, ACC_MS, PRE_MS, G0 };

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
 * - a ('fused'): the body's acceleration sensor gives the shape, the wheel speed the offset. The sensor (50 times a
 *   second) reads a + g * sin(slope) + g * sin(pitch) + its bias, filtered: the body squats under hard acceleration
 *   (about a degree: 2-4 % of the power at 0.4 g) and the filter lags. The speed (only 10 times a second on the car,
 *   each value stamped when it arrives, 10-25 ms late) is too coarse for its own slope over a short window (the peak
 *   spread over several % between runs of one pull), but over the whole pull it pins down what the sensor is off by:
 *   the speed at its every arrival is fitted as the sensor's integral, a lag later, minus an offset that may drift
 *   (squat, slope, bias). That offset and lag are taken off the sensor; the road's slope (and the bias) is put back from
 *   the cruise just before the pull, where the body is level. 'sensor': the sensor alone (as before 1.7); 'wheel': the
 *   speed's own slope over +-ACC_MS (fine with a fast speed signal; the fallback when a pull has too few arrivals).
 * - m_eff: w_engine / v is the overall gear ratio over the tyre radius (rpm / speed), so the engine side's share needs
 *   no gear and no tyre size: 4-8 % in 3rd gear, 10-20 % in 2nd, more in 1st. Leaving it out read low, by gear.
 * - rho: from the outside temperature and pressure (dry air), the drag term only.
 * - Weather correction to standard air: SAE J1349 (99 kPa dry, 25 deg C) or DIN 70020 (101.3 kPa, 20 deg C), so pulls
 *   on a hot day and a cold one compare.
 *
 *   analyse(pts, pre, o) -> { curve: [{ rpm, p, t, ecu }], peakP, peakPrpm, peakT, peakTrpm, slope, slopeKnown, cf, ecuLoss }
 *       pts: one gear's samples [{ t (ms), rpm, v (km/h), g (sensor, in g), ecu (Nm or null) }], in time order
 *       pre: the samples from the seconds before the pull (the same shape), for the road's slope
 *       o:   { m (kg), loss (%), cda, rho, crr, accel: 'fused' | 'wheel' | 'sensor', inertia: { wheelsKg, engineJ } | null, cf }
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
    // (the sensor way without spinning parts needs no acceleration of its own)
    if (!(v > 1) || (!isNum(a) && !(o.accel === 'sensor' && !o.inertia))) return null;
    const spin = o.inertia ? o.inertia.wheelsKg + o.inertia.engineJ * (w / v) * (w / v) : 0;
    // the sensor way: its reading carries the slope (and the squat) itself
    const push = o.accel === 'sensor' && isNum(s.g) ? m * s.g * G0 + (spin ? spin * a : 0) : (m + spin) * a + m * slope;
    const wheel = push * v + 0.5 * o.rho * o.cda * v * v * v + o.crr * m * G0 * v;
    return wheel / (1 - o.loss / 100);
}

/* ---------- the sensor's shape, the wheel speed's offset ('fused') ---------- */

/** The moments a value arrived: [[t, x], ...] (between arrivals the app's samples repeat the value held). */
function arrivals(pts, key) {
    const out = [];
    let last;
    pts.forEach((s) => { if (isNum(s[key]) && s[key] !== last) { out.push([s.t, s[key]]); last = s[key]; } });
    return out;
}

/** The sensor's acceleration (m/s^2) as a function of time, and its integral from its first arrival. */
function sensorSeries(pts) {
    const S = arrivals(pts, 'g').map(([t, g]) => [t, g * G0]);
    if (S.length < 10) return null;
    const I = [0];
    for (let i = 1; i < S.length; i++) I.push(I[i - 1] + (S[i][1] + S[i - 1][1]) / 2 * (S[i][0] - S[i - 1][0]) / 1000);
    const find = (u) => { let lo = 0, hi = S.length - 2; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (S[m][0] <= u) lo = m; else hi = m - 1; } return lo; };
    const inRange = (u) => u >= S[0][0] && u <= S[S.length - 1][0];
    const at = (u) => { const i = find(u), d = S[i + 1][0] - S[i][0], f = d > 0 ? (u - S[i][0]) / d : 0; return S[i][1] + (S[i + 1][1] - S[i][1]) * f; };
    const integral = (u) => { const i = find(u); return I[i] + (S[i][1] + at(u)) / 2 * (u - S[i][0]) / 1000; };
    return { inRange, at, integral };
}

/** Least squares: the coefficients c of y ~ X c (a few columns), or null. */
function lsq(X, y) {
    const n = X[0].length, A = [], b = [];
    for (let i = 0; i < n; i++) { A.push(new Array(n).fill(0)); b.push(0); }
    X.forEach((row, k) => { for (let i = 0; i < n; i++) { b[i] += row[i] * y[k]; for (let j = 0; j < n; j++) A[i][j] += row[i] * row[j]; } });
    for (let i = 0; i < n; i++) {
        let p = i;
        for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
        if (Math.abs(A[p][i]) < 1e-12) return null;
        [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
        for (let r = 0; r < n; r++) {
            if (r === i) continue;
            const f = A[r][i] / A[i][i];
            for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
            b[r] -= f * b[i];
        }
    }
    return b.map((x, i) => x / A[i][i]);
}

/**
 * The speed explained by the sensor: v(t) = v0 + integral of sensor(t + lag) - offset, the offset (squat, slope, the
 * sensor's bias: o0 + o1 * tau, tau s from tFrom) fitted to every speed arrival from tFrom to tTo. The lag (the sensor's
 * filter, and its arrival against the speed's) is the one that fits best, 0-300 ms. -> { lag, v0, o0, o1, n } or null
 */
function anchor(pts, S, tFrom, tTo, sloped, fixedLag) {
    const V = arrivals(pts, 'v').filter(([t]) => t >= tFrom && t <= tTo).map(([t, v]) => [t, v / 3.6]);
    if (V.length < 8) return null;
    let best = null;
    for (let lag = fixedLag === undefined ? 0 : fixedLag; lag <= (fixedLag === undefined ? 300 : fixedLag); lag += 10) {
        const X = [], y = [];
        V.forEach(([t, v]) => {
            if (!S.inRange(t + lag)) return;
            const tau = (t - tFrom) / 1000;
            X.push(sloped ? [1, tau, tau * tau / 2] : [1, tau]); y.push(v - S.integral(t + lag));
        });
        if (X.length < 8) continue;
        const c = lsq(X, y);
        if (!c) continue;
        let sse = 0;
        X.forEach((row, k) => { const e = y[k] - row.reduce((a, x, i) => a + x * c[i], 0); sse += e * e; });
        if (!best || sse < best.sse) best = { sse, lag, v0: c[0], o0: -c[1], o1: sloped ? -c[2] : 0, n: X.length };
    }
    return best;
}

/** Per-sample power the 'fused' way: [{ rpm, t (Nm, corrected), ecu, wt }] and the road's slope, or null. */
function fusedSamples(pts, pre, o, cf) {
    const all = (pre || []).concat(pts), S = sensorSeries(all);
    if (!S || pts.length < 10) return null;
    // the lag with a steady offset (a changing one could take some of the lag's part), then the offset's drift at it
    const tA = pts[0].t, tB = pts[pts.length - 1].t, lagFit = anchor(pts, S, tA, tB, false);
    const fit = lagFit && anchor(pts, S, tA, tB, true, lagFit.lag);
    if (!fit) return null;
    const tau = (t) => (t - tA) / 1000;
    const vAt = (t) => fit.v0 + S.integral(t + fit.lag) - fit.o0 * tau(t) - fit.o1 * tau(t) * tau(t) / 2;
    const aAt = (t) => S.at(t + fit.lag) - fit.o0 - fit.o1 * tau(t);
    // the slope (and the sensor's bias) from the cruise before, where the body is level
    // (cruising, the speed barely changes, so few of its arrivals show; over the whole window: the sensor's mean minus
    // the speed's change over the time, both held values at its ends a whole window apart)
    let sl = { slope: 0, known: false };
    const cruise = (pre || []).filter((x) => isNum(x.g) && isNum(x.v));
    if (cruise.length >= 10) {
        const c0 = cruise[0], c1 = cruise[cruise.length - 1], T = (c1.t - c0.t) / 1000;
        if (T >= 1 && c0.v > 10) {
            const kin = (c1.v - c0.v) / 3.6 / T, gm = cruise.reduce((acc, x) => acc + x.g, 0) / cruise.length * G0;
            if (Math.abs(kin) < CRUISE_A && Math.abs(gm - kin) < 1) sl = { slope: gm - kin, known: true };
        }
    }
    // the engine speed from the speed (rpm per m/s held steady in one gear): no rpm sample's age or jitter in it
    const ks = arrivals(pts, 'rpm').map(([t, r]) => r / vAt(t)).filter(isNum).sort((a, b) => a - b);
    if (!ks.length) return null;
    const k = ks[Math.floor(ks.length / 2)];
    const ecuAt = (t) => { let e = null; for (const s of pts) { if (s.t > t) break; e = s.ecu; } return e; };
    // (the ends left out: the throttle steps there; at the end the sensor, read lag ms ahead, would see the lift)
    const per = [], t0 = tA + ACC_MS, t1 = tB - ACC_MS - fit.lag;
    arrivals(pts, 'g').forEach(([t]) => {
        if (t < t0 || t > t1 || !S.inRange(t + fit.lag)) return;
        const v = vAt(t), rpm = k * v, a = aAt(t);
        const p = powerAt({ rpm, v: v * 3.6 }, a, sl.slope, Object.assign({}, o, { accel: 'wheel' }));
        const w = rpm * Math.PI / 30;
        if (p !== null && w > 0) per.push({ rpm, t: p * cf / w, ecu: ecuAt(t), wt: p * (1 - o.loss / 100) / w });
    });
    return { per, sl, lag: fit.lag };
}

/* ---------- a pull ---------- */

function analyse(pts, pre, o) {
    const cf = isNum(o.cf) && o.cf > 0 ? o.cf : 1;
    let per = [], sl = { slope: 0, known: false }, lag = null;
    const fused = o.accel === 'fused' ? fusedSamples(pts, pre, o, cf) : null;
    if (fused) { per = fused.per; sl = fused.sl; lag = fused.lag; } else {
        // 'wheel': the speed's own slope; 'sensor': the sensor alone (as before 1.7); 'fused' without enough data: 'wheel'
        const mode = o.accel === 'sensor' ? 'sensor' : 'wheel';
        if (mode === 'wheel') sl = slopeOf(pre);
        const ts = pts.map((s) => s.t), vs = pts.map((s) => s.v / 3.6), t0 = ts[0] + ACC_MS, t1 = ts[ts.length - 1] - ACC_MS;
        pts.forEach((s) => {
            // (the pull's first and last moments: the throttle steps there, a centred slope can't be fair to them)
            if (s.t < t0 || s.t > t1) return;
            const a = regress(ts, vs, s.t, ACC_MS);
            const p = powerAt(s, a, sl.slope, Object.assign({}, o, { accel: mode }));
            // (torque from each sample's own rpm: a bin's samples needn't sit at its middle)
            const w = s.rpm * Math.PI / 30;
            if (p !== null) per.push({ rpm: s.rpm, t: p * cf / w, ecu: s.ecu, wt: p * (1 - o.loss / 100) / w });
        });
    }
    // 100 rpm bins, then a running mean over 5 of them
    const bins = {};
    per.forEach((x) => { const b = Math.round(x.rpm / BIN) * BIN; (bins[b] = bins[b] || []).push(x); });
    const mean = (xs, k) => { const v = xs.filter((x) => isNum(x[k])); return v.length ? v.reduce((a, x) => a + x[k], 0) / v.length : null; };
    const raw = Object.keys(bins).map(Number).sort((a, b) => a - b).map((k) => ({ rpm: k, t: mean(bins[k], 't'), ecu: mean(bins[k], 'ecu'), wt: mean(bins[k], 'wt') }));
    // (centred at the ends too: a one-sided window there leaned on the higher or lower rpm next to it, and power over
    // the bin's own rpm read some % off as torque)
    // (the end bins, alone in their window, are left out: the fewest samples, nothing to average them with)
    const curve = raw.map((c, i) => {
        const k = Math.min(2, i, raw.length - 1 - i), win = raw.slice(i - k, i + k + 1);
        const t = Math.max(0, win.reduce((a, x) => a + x.t, 0) / win.length);
        return k < 1 ? null : { rpm: c.rpm, p: t * c.rpm * Math.PI / 30, t, ecu: c.ecu, wt: win.reduce((a, x) => a + x.wt, 0) / win.length };
    }).filter(Boolean);
    if (!curve.length) return null;
    const pk = curve.reduce((a, c) => (c.p > a.p ? c : a), curve[0]);
    const tk = curve.reduce((a, c) => (c.t > a.t ? c : a), curve[0]);
    // the loss the engine unit's own torque implies: wheel torque (at the crank) over its torque, middle of the pull
    const ratios = curve.filter((c) => isNum(c.ecu) && c.ecu > 50 && c.wt > 0).map((c) => c.wt / c.ecu).sort((a, b) => a - b);
    const ecuLoss = ratios.length >= 5 ? Math.round((1 - ratios[Math.floor(ratios.length / 2)]) * 1000) / 10 : null;
    curve.forEach((c) => { delete c.wt; });
    return { curve, peakP: pk.p, peakPrpm: pk.rpm, peakT: tk.t, peakTrpm: tk.rpm, slope: sl.slope, slopeKnown: sl.known, cf, ecuLoss,
        accel: fused ? 'fused' : o.accel === 'sensor' ? 'sensor' : 'wheel', lag };
}

module.exports = { analyse, anchor, arrivals, sensorSeries, slopeOf, powerAt, regress, airDensity, sae, din, inertia, INERTIA, ACC_MS, PRE_MS, G0 };

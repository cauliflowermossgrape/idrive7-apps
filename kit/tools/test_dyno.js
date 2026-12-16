'use strict';
/**
 * test_dyno.js - Virtual Dyno's physics (apps/dyno/physics.js) against a made-up car whose power is known.
 *
 * The car: a torque curve, a gearbox (2nd and 3rd), spinning parts (wheels, engine side), drag, rolling resistance,
 * a 3 % hill, and the signals as the car sends them: speed in 1/64 km/h steps (10 times a second on the car, as
 * apps/brake_test's test has it), the body's acceleration sensor with gravity, squat, filtering lag and noise (50
 * times), each value stamped on arrival 10-25 ms after it was sent, held in the samples between. A pull through it must
 * come out at the engine's power, every one of 30 runs of the same pull.
 *
 *   node kit/tools/test_dyno.js
 */
const path = require('path');
const P = require(path.join(__dirname, '..', '..', 'apps', 'dyno', 'physics'));

let failures = 0;
const tests = [];
function test(name, fn) { tests.push([name, fn]); }
function ok(c, msg) { if (!c) throw new Error(msg || 'not ok'); }
function near(a, b, tol, msg) { if (!(Math.abs(a - b) <= tol)) throw new Error((msg || 'expected') + ' ~' + b + ' (+-' + tol + '), got ' + a); }

const G0 = 9.80665;
// the engine: 500 Nm from 1800 to 5000 rpm, falling to 390 Nm at 7000 (about 280 kW at 6000)
function torque(rpm) {
    if (rpm < 1800) return 300 + (rpm - 1000) / 800 * 200;
    if (rpm <= 5000) return 500;
    return 500 - (rpm - 5000) / 2000 * 110;
}
const CAR = { m: 1750, r: 0.33, final: 3.15, gears: { 2: 3.2, 3: 2.14 }, Jw: 4 * 1.1, Je: 0.2, loss: 15, cda: 0.62, crr: 0.013, rho: 1.2 };
const truePower = (rpm) => torque(rpm) * rpm * Math.PI / 30;

/**
 * A full-throttle pull from 2000 rpm to 7000 in a gear, after 3 s cruising; returns { pts, pre } as the app records
 * them. slopePct: the road (+ uphill); pitchDeg: the body's squat while accelerating; lagMs: the sensor's filter.
 * The signals arrive as the car sends them (the defaults: every signal 50 times a second, all at once, no jitter): each at its own rate (speedHz, accelHz, rpmHz), each value timestamped on
 * arrival, jitterMs [min, max] after it was sent, and every arrival is a sample with the other values held (kit/car).
 */
function pull(gear, o) {
    o = Object.assign({ slopePct: 0, pitchDeg: 1, pitchPerG: 0, lagMs: 100, noise: 0.01, speedHz: 50, accelHz: 50, rpmHz: 50, jitterMs: [0, 0], seed: 7 }, o);
    let seed = o.seed;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
    const ratio = CAR.gears[gear] * CAR.final, th = Math.atan(o.slopePct / 100);
    const mEff = CAR.m + CAR.Jw / (CAR.r * CAR.r) + CAR.Je * (ratio / CAR.r) * (ratio / CAR.r);
    const resist = (v) => 0.5 * CAR.rho * CAR.cda * v * v + CAR.crr * CAR.m * G0 + CAR.m * G0 * Math.sin(th);
    // the car, every ms: 3 s of cruise (a = 0) on the hill, then the pull to 7000 rpm
    const hist = [];          // [t ms, v m/s, rpm, sensor (g)]
    let v = 2000 * Math.PI / 30 / ratio * CAR.r, t = 0, sensor = Math.sin(th);
    const lagK = 1 / (o.lagMs + 1), PULL_AT = 3000;
    for (;;) {
        const rpm = v / CAR.r * ratio * 30 / Math.PI, pulling = t >= PULL_AT;
        if (pulling && rpm >= 7000) break;
        const drive = pulling ? torque(rpm) * ratio * (1 - CAR.loss / 100) / CAR.r : resist(v);
        const a = (drive - resist(v)) / mEff;
        // the sensor: acceleration + gravity along the road + the squat, filtered
        // (pitchPerG: a squat that grows with the acceleration, degrees per g, on top of pitchDeg)
        const pitch = pulling ? o.pitchDeg + o.pitchPerG * a / G0 : 0;
        sensor += (a / G0 + Math.sin(th) + Math.sin(pitch * Math.PI / 180) - sensor) * lagK;
        hist.push([t, v, rpm, sensor]);
        v += a * 0.001; t += 1;
    }
    // what arrives: [arrival ms, signal, value]
    const jit = () => o.jitterMs[0] + (o.jitterMs[1] - o.jitterMs[0]) * (rnd() + 0.5);
    const ev = [];
    const send = (hz, phase, kind, f) => { for (let ts = phase; ts < hist.length; ts += 1000 / hz) { const h = hist[Math.floor(ts)]; ev.push([ts + jit(), kind, f(h)]); } };
    send(o.speedHz, 3, 'v', (h) => Math.round(h[1] * 3.6 * 64) / 64);
    send(o.accelHz, 11, 'g', (h) => h[3] + o.noise * rnd());
    send(o.rpmHz, 7, 'rpm', (h) => Math.round(h[2] * 4) / 4);
    ev.sort((x, y) => x[0] - y[0]);
    const held = { v: null, g: null, rpm: null }, pre = [], pts = [];
    ev.forEach(([ta, kind, val]) => {
        held[kind] = val;
        if (held.v === null || held.g === null || held.rpm === null) return;
        const s = { t: Math.round(ta), rpm: held.rpm, v: held.v, g: held.g, ecu: ta >= PULL_AT ? torque(held.rpm) : 20 };
        (ta < PULL_AT ? pre : pts).push(s);
    });
    return { pts, pre };
}
const opts = (o) => Object.assign({ m: CAR.m, loss: CAR.loss, cda: CAR.cda, rho: CAR.rho, crr: CAR.crr, accel: 'fused', inertia: { wheelsKg: CAR.Jw / (CAR.r * CAR.r), engineJ: CAR.Je }, cf: 1 }, o);
/** the worst error of a curve against the engine's own power, 2500-6500 rpm, in % */
function worst(run) {
    let w = 0;
    run.curve.filter((c) => c.rpm >= 2500 && c.rpm <= 6500).forEach((c) => { w = Math.max(w, Math.abs(c.p / truePower(c.rpm) - 1) * 100); });
    return w;
}

test('regress: the slope of a line, centred; too few points: null', () => {
    const ts = [], vs = [];
    for (let i = 0; i < 50; i++) { ts.push(i * 20); vs.push(5 + 3 * i * 0.02); }
    near(P.regress(ts, vs, 500, 250), 3, 1e-9);
    near(P.regress(ts, vs, 0, 250), 3, 1e-9, 'one-sided at the start');
    ok(P.regress([0, 10], [1, 2], 5, 250) === null);
});
test('air: standard densities; SAE and DIN factors 1 in their standard air, > 1 in thin hot air', () => {
    near(P.airDensity(15, 101.325), 1.225, 0.001);
    near(P.airDensity(null, null), 1.204, 0.001, 'unknown: 20 deg C at sea level');
    near(P.sae(25, 99), 1, 1e-9); near(P.din(20, 101.3), 1, 1e-9);
    ok(P.sae(35, 90) > 1.1 && P.din(35, 90) > 1.1);
    ok(P.sae(null, 99) === null && P.din(20, 200) === null);
});
test('a 3rd gear pull on a flat road comes out within 1.5 % of the engine\'s power, 2500-6500 rpm', () => {
    const { pts, pre } = pull(3, {});
    const run = P.analyse(pts, pre, opts());
    const e = worst(run);
    ok(e < 1.5, 'worst ' + e.toFixed(2) + ' %');
    near(run.peakP / truePower(run.peakPrpm), 1, 0.015, 'peak power ' + (run.peakP / 1000).toFixed(1) + ' kW at ' + run.peakPrpm + ' rpm');
    near(run.peakT, 500, 10, 'peak torque Nm');
});
test('the old way (the sensor, no spinning parts) reads several % off: the squat high, the inertia low', () => {
    const { pts, pre } = pull(3, {});
    const old = P.analyse(pts, pre, opts({ accel: 'sensor', inertia: null }));
    const now = P.analyse(pts, pre, opts());
    ok(worst(old) > 3 * worst(now) && worst(old) > 3, 'old ' + worst(old).toFixed(1) + ' %, new ' + worst(now).toFixed(1) + ' %');
});
test('2nd and 3rd gear agree (the spinning parts counted); without them 2nd reads far lower', () => {
    const a = P.analyse(pull(2, {}).pts, pull(2, {}).pre, opts()), b = P.analyse(pull(3, {}).pts, pull(3, {}).pre, opts());
    near(a.peakP / b.peakP, 1, 0.02, 'with inertia');
    const a0 = P.analyse(pull(2, {}).pts, pull(2, {}).pre, opts({ inertia: null })), b0 = P.analyse(pull(3, {}).pts, pull(3, {}).pre, opts({ inertia: null }));
    // (the engine side weighs about 186 kg at the road in 2nd, 83 kg in 3rd)
    ok(a0.peakP / b0.peakP < 0.97, 'without: 2nd ' + ((1 - a0.peakP / b0.peakP) * 100).toFixed(1) + ' % lower');
});
test('a 3 % hill: found from the cruise before, counted; the power still within 1.5 %', () => {
    const { pts, pre } = pull(3, { slopePct: 3 });
    const run = P.analyse(pts, pre, opts());
    ok(run.slopeKnown, 'slope known');
    near(run.slope / G0 * 100, 3, 0.3, 'slope %');
    ok(worst(run) < 1.5, 'worst ' + worst(run).toFixed(2) + ' %');
    const flat = P.analyse(pts, [], opts());
    ok(!flat.slopeKnown && worst(flat) > 4, 'no cruise before: counted flat, ' + worst(flat).toFixed(1) + ' % low');
});
test('a slower speed signal (20 Hz) and more sensor noise: still within 2 %', () => {
    const { pts, pre } = pull(3, { speedHz: 20, noise: 0.03 });
    ok(worst(P.analyse(pts, pre, opts())) < 2, 'worst ' + worst(P.analyse(pts, pre, opts())).toFixed(2) + ' %');
});
// the car as it sends: speed 10 times a second (held between), the sensor and rpm 50 times, each stamped on arrival
// 10-25 ms after it was sent; over 30 runs of the same pull
const CAR_TIMING = { speedHz: 10, accelHz: 50, rpmHz: 50, jitterMs: [10, 25] };
function spread(gear, o, accel) {
    const errs = [], worsts = [];
    for (let k = 1; k <= 30; k++) {
        const { pts, pre } = pull(gear, Object.assign({}, CAR_TIMING, o, { seed: k * 7919 }));
        const run = P.analyse(pts, pre, opts({ accel }));
        errs.push((run.peakP / truePower(run.peakPrpm) - 1) * 100); worsts.push(worst(run));
    }
    return { min: Math.min.apply(null, errs), max: Math.max.apply(null, errs), worst: Math.max.apply(null, worsts) };
}
const pct = (r) => r.min.toFixed(2) + ' .. ' + r.max.toFixed(2) + ' %, curve within ' + r.worst.toFixed(2) + ' %';
test('the car\'s timing (speed at 10 Hz, 10-25 ms jitter): the sensor\'s shape anchored to the speed holds the peak within 1 % over 30 runs', () => {
    const r = spread(3, {}, 'fused');
    ok(r.min > -1 && r.max < 1 && r.worst < 1.5, pct(r));
});
test('... where the speed\'s own slope spreads several times as far, and the sensor alone reads 4-6 % high', () => {
    const f = spread(3, {}, 'fused'), w = spread(3, {}, 'wheel'), s = spread(3, {}, 'sensor');
    ok(w.max - w.min > 2 * (f.max - f.min), 'wheel speed ' + pct(w) + '; fused ' + pct(f));
    ok(s.min > 3, 'sensor ' + pct(s));
});
test('... in 2nd gear, on a 3 % hill, and with a squat that grows with the acceleration: still within 1.5 %', () => {
    [[2, {}], [3, { slopePct: 3 }], [3, { slopePct: -3 }], [3, { pitchDeg: 0.3, pitchPerG: 2.5 }]].forEach(([g, o]) => {
        const r = spread(g, o, 'fused');
        ok(r.min > -1.5 && r.max < 1.5 && r.worst < 2, 'gear ' + g + ' ' + JSON.stringify(o) + ': ' + pct(r));
    });
});
test('weather correction scales the power; the engine unit\'s torque implies the loss set', () => {
    const { pts, pre } = pull(3, {});
    const a = P.analyse(pts, pre, opts()), b = P.analyse(pts, pre, opts({ cf: 1.05 }));
    near(b.peakP / a.peakP, 1.05, 1e-9);
    near(a.ecuLoss, CAR.loss, 1, 'ECU loss %');
});

(async () => {
    for (const [name, fn] of tests) {
        try { await fn(); console.log('ok   ' + name); } catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + (e && e.message || e)); }
    }
    console.log(failures ? '\n' + failures + ' failed' : '\nall passed');
    process.exit(failures ? 1 : 0);
})();

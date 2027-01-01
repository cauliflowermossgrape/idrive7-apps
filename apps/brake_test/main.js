'use strict';
/**
 * Brake Test - stopping distance the way magazines measure it.
 *
 *   Get above the test speed, then brake hard. Timing starts the instant the
 *   speed crosses 100 (or 200) km/h while decelerating harder than the trigger,
 *   distance is integrated from the speed signal until the car stops.
 *   One stop from 200 also gives the 100-0 result.
 *
 * Every stop is saved (data/brake_runs.json). The fade chart compares the
 * last stops: distance growing stop after stop = hot brakes.
 *
 * Slope: once the car stands still after a stop (SETTLE_MS, the car rocking on
 * its springs first), the acceleration sensor's reading over STAND_MS is the
 * road's slope (it reads gravity's share along the road; standing, nothing
 * else). With "Stops corrected to a flat road" distances and times are shown
 * as on a flat road (flatStop), with best stops of their own: uphill, gravity
 * helped the brakes, so the flat stop is longer; downhill, shorter. The slope
 * is read at the end of the stop, not during it: braking pitches the body
 * forward, which the sensor would read as a downhill.
 */
const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const { withAlpha } = require('./kit/canvas');
const G = require('./kit/gauges');
const { modern } = require('./kit/design');
const K = require('./kit/look');
const { qrLogSheet } = require('./kit/qrlog');
const Car = require('./kit/car');

const SPEED_MS = 100;   // speed readout: 10 times a second
const SETTLE_MS = 700, STAND_MS = 1000, G0 = 9.80665;

/** A stop of m metres in s seconds from v km/h on a road of pct % (+ uphill) as on a flat road: gravity's share along
 * the road (g * sin(slope)) taken out of the average deceleration. null without a slope or past belief. */
function flatStop(r, v, pct) {
    if (!r || typeof pct !== 'number' || !isFinite(pct) || !(v > 0)) return null;
    const v0 = v / 3.6, ga = G0 * Math.sin(Math.atan(pct / 100));
    const kd = 1 - 2 * ga * r.m / (v0 * v0), ks = 1 - ga * r.s / v0;
    return kd > 0.5 && kd < 2 && ks > 0.5 && ks < 2 ? { m: r.m / kd, s: r.s / ks } : null;
}

const W = 1600, H = 520;
const MPH = 1.609344, FT = 3.28084;
const GO = '#2fd27a';
const TESTS = {
    kmh: [{ key: '200-0', label: '200-0 km/h', v: 200 }, { key: '100-0', label: '100-0 km/h', v: 100 }],
    mph: [{ key: '100-0mph', label: '100-0 mph', v: 100 * MPH }, { key: '60-0mph', label: '60-0 mph', v: 60 * MPH }],
};

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const car = new Car(ctx, ['speed', 'accel']);

        const FILE = path.join(ctx.dataDir, 'brake_runs.json');
        let saved = { best: {}, bestFlat: {}, runs: [] };
        try { saved = Object.assign(saved, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { /* first start */ }
        if (!saved.bestFlat || typeof saved.bestFlat !== 'object') saved.bestFlat = {};
        const demoStore = { best: {}, bestFlat: {}, runs: [] };
        let store = saved;
        const save = () => { if (store === saved) try { fs.writeFileSync(FILE, JSON.stringify(saved)); } catch (e) { log.warn('save: ' + e); } };

        const tests = () => TESTS[settings.get('speedUnit')];
        // stops as on a flat road (setting): a run's own (r.flat) once its slope is read; best stops of their own
        const flatOn = () => settings.get('flat') === true;
        const bests = () => (flatOn() ? store.bestFlat : store.best);
        /** a run's result for test k as shown: { m, s, noSlope } */
        const shown = (r, k) => {
            const x = r.result[k];
            if (!x || !flatOn()) return x;
            return r.flat && r.flat[k] ? r.flat[k] : Object.assign({ noSlope: true }, x);
        };
        const isNewBest = (r, k) => !!(flatOn() ? r.newBestFlat && r.newBestFlat[k] : r.newBest[k]);
        // the slope read after a stop: { r, from, sum, n }
        let settle = null;
        function slopeRead(pct) {
            const r = settle.r;
            settle = null;
            r.slope = Math.round(Math.max(-30, Math.min(30, pct)) * 10) / 10;
            r.flat = {}; r.newBestFlat = {};
            tests().forEach((x) => {
                const f = flatStop(r.result[x.key], x.v, r.slope);
                if (!f) return;
                r.flat[x.key] = f;
                const b = store.bestFlat[x.key];
                if (!b || f.m < b.m) { store.bestFlat[x.key] = { m: f.m, s: f.s, at: r.at, slope: r.slope }; r.newBestFlat[x.key] = true; }
            });
            save();
            log.info('stop slope ' + r.slope + ' % ' + JSON.stringify(r.flat));
        }
        const mainTest = () => tests()[1];

        /* ---------- measurement ---------- */
        let state = 'arm', prev = null, run = null, last = null, msg = null, msgUntil = 0;
        // the speed lost since the last speed sample (or since the braking began; till then the held speed was
        // still true), by the measured deceleration: [t, km/h]. Speed comes at ~10 Hz, accel at ~50 Hz: this
        // places the 100 km/h crossing between speed samples, also while the brake pressure still builds.
        let curve = [];
        const KMH_PER_G = 9.80665 * 3.6;      // km/h per second at 1 g
        /** When the speed had dropped by need: on the curve scaled to the drop measured by t (lost); without
         * a deceleration on it, straight from its start. */
        function crossAt(need, lost, t) {
            const t1 = curve.length ? curve[0][0] : prev.t, end = curve.length ? curve[curve.length - 1][1] : 0;
            if (!(end > 0)) return t1 + need / lost * (t - t1);
            const k = lost / end;
            for (let i = 1; i < curve.length; i++) {
                const [ta, a] = curve[i - 1], [tb, b] = curve[i];
                if (k * b >= need) return ta + (need - k * a) / (k * (b - a)) * (tb - ta);
            }
            return t;
        }
        // run: { t0, dist, cross: {key: {t, d}}, trace: [[d, v, g]], peakG, released }

        function finish(t) {
            const res = {};
            tests().forEach((x) => {
                const c = run.cross[x.key];
                if (c) res[x.key] = { m: run.dist - c.d, s: (t - c.t) / 1000 };
            });
            const r = { at: Date.now(), unit: settings.get('speedUnit'), result: res, peakG: run.peakG, trace: run.trace.filter((_, i) => i % 2 === 0), vStart: run.vStart };
            const newBest = {};
            Object.keys(res).forEach((k) => {
                const b = store.best[k];
                if (!b || res[k].m < b.m) { store.best[k] = { m: res[k].m, s: res[k].s, at: r.at }; newBest[k] = true; }
            });
            r.newBest = newBest;
            store.runs.unshift(r); store.runs = store.runs.slice(0, 40);
            save();
            last = r; run = null; state = 'done';
            settle = { r, from: t + SETTLE_MS, sum: 0, n: 0 };
            log.info('stop ' + JSON.stringify(res));
        }

        car.onSample((d, t) => {
            const v = d.speed, g = d.gLong;
            if (!G.isNum(v)) return;
            store = d.demo ? demoStore : saved;
            const top = tests()[0], low = mainTest();
            if (settle) {
                if (v >= 0.5 || state !== 'done') settle = null;          // moving again: no slope for that stop
                else if (t >= settle.from && G.isNum(g)) {
                    settle.sum += g; settle.n++;
                    if (t - settle.from >= STAND_MS && settle.n >= 5) slopeRead(settle.sum / settle.n * 100);
                }
            }
            // accel samples come in between with the last speed held (speed is sent on change): prev is the
            // last speed sample, distance and crossings go from speed sample to speed sample only
            const fresh = !prev || v !== prev.v, braking = G.isNum(g) && -g >= 0.1;
            const c = curve[curve.length - 1];
            if (c && t > c[0]) curve.push([t, c[1] + (braking ? -g * KMH_PER_G * (t - c[0]) / 1000 : 0)]);
            if (state === 'braking') {
                const dt = (t - prev.t) / 1000;
                if (dt <= 0) return;
                if (G.isNum(g)) run.peakG = Math.max(run.peakG, -g);
                if (fresh) {
                    run.dist += (prev.v + v) / 2 / 3.6 * dt;
                    // later (lower) test speeds crossed during the same stop
                    tests().forEach((x) => {
                        if (!run.cross[x.key] && prev.v >= x.v && v < x.v) {
                            const f = (prev.v - x.v) / (prev.v - v);
                            run.cross[x.key] = { t: prev.t + f * (t - prev.t), d: run.dist - (1 - f) * (prev.v + v) / 2 / 3.6 * dt };
                        }
                    });
                    run.trace.push([run.dist, v, G.isNum(g) ? -g : null]);
                }
                if (G.isNum(g) && -g < 0.1) { run.released = run.released || t; } else run.released = 0;
                if (v < 0.5) finish(t);
                else if (run.released && t - run.released > 1200) { state = 'arm'; run = null; msg = 'Brake released - stop not counted'; msgUntil = Date.now() + 4000; }
            } else {
                if (v > low.v + 3) state = 'ready';
                else if (state === 'ready' && v < low.v - 3) state = 'arm';
                if (state === 'ready' && prev && G.isNum(g) && -g >= settings.get('trigger')) {
                    const hit = [top, low].find((x) => prev.v >= x.v && v < x.v);
                    if (hit) {
                        // on the deceleration since the speed was last known (a steady cruise sends none: prev.t is old)
                        const t0 = crossAt(prev.v - hit.v, prev.v - v, t), d0 = (hit.v + v) / 2 / 3.6 * (t - t0) / 1000;
                        run = { t0, dist: d0, cross: { [hit.key]: { t: t0, d: 0 } }, trace: [[0, hit.v, -g], [d0, v, -g]], peakG: -g, vStart: hit.v };
                        state = 'braking'; last = null;
                    }
                }
                if (state === 'done' && v > 5) state = v > low.v + 3 ? 'ready' : 'arm';
                // up to speed for the next stop: the page is the speed's again (the last stop is in History)
                if (last && state === 'ready' && modern()) last = null;
            }
            if (fresh || !braking) curve = [[t, 0]];
            if (fresh) prev = { t, v };
        }, () => { state = 'arm'; run = null; prev = null; });

        /* ---------- format ---------- */
        const ftU = () => settings.get('distUnit') === 'ft';
        const D = (m) => (G.isNum(m) ? (ftU() ? m * FT : m) : null);
        const dU = () => (ftU() ? 'ft' : 'm');
        const mph = () => settings.get('speedUnit') === 'mph';
        const V = (k) => (mph() ? k / MPH : k);
        const when = (ms) => { const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return p(d.getDate()) + '.' + p(d.getMonth() + 1) + '. ' + p(d.getHours()) + ':' + p(d.getMinutes()); };

        /* ---------- drawing ---------- */
        let page = 0;
        const sU = () => (mph() ? 'mph' : 'km/h');
        const bars = () => store.runs.filter((x) => x.unit === settings.get('speedUnit'));

        /* ---------- the classic theme's pages (design.js) ---------- */
        const classic = (() => {
            const STATE = { arm: 'Get above ', ready: 'Brake hard', braking: 'Stopping', done: 'Stopped' };

            function drawLive(cv, t, now) {
                const d = car.data(), low = mainTest();
                // ---- result / live panel
                const pr = G.panel(cv, t, 24, 44, 470, 468, run ? 'Stopping' : last ? 'Last stop' : 'Ready');
                // room below the page (where the kit gives it; all three panels reach it): the status lines move
                // down with the panels' bottom, the charts get taller
                // (each panel's last line then ends G.MARGIN over its bottom: dl status, dc chart, df fade)
                const dy = pr.y + pr.h - G.BOTTOM, dl = G.toMargin(dy, 13), dc = G.toMargin(dy, 63), df = G.toMargin(dy, 30);
                // the panel's own button (where the kit runs the screen; else the bar's Cancel run)
                G.button(cv, t, 494 - 20 - 170, 56, 170, 40, 'Cancel run', act, { key: 'cancel', busy: !run && !last });
                const showKey = last ? (last.result[low.key] ? low.key : Object.keys(last.result)[0]) : low.key;
                const lab = tests().find((x) => x.key === showKey) || low;
                const r = last && shown(last, showKey);
                const dist = run ? run.dist : r ? r.m : null;
                cv.text(run ? 'From ' + Math.round(V(run.vStart)) : lab.label, 48, 121, 24, t.dim, { font: 'bold', spacing: 0.3 });
                const dw = cv.text(G.fmt(D(dist), 1), 48, 242, 120, G.isNum(dist) ? t.text : t.dim, { font: 'num' });
                cv.text(dU(), 56 + dw, 242, 32, t.dim);
                if (r) {
                    cv.text(r.s.toFixed(2) + ' s', 48, 295, 36, t.text, { font: 'num' });
                    cv.text('Peak ' + last.peakG.toFixed(2) + ' g', 210, 295, 24, t.accent2, { font: 'bold', spacing: 0.3 });
                    const b = bests()[showKey];
                    if (flatOn()) {
                        const sl = r.noSlope ? (settle ? 'Slope: stand still' : 'No slope: shown as measured') : 'Flat road (slope ' + (last.slope > 0 ? '+' : '') + last.slope.toFixed(1) + ' %)';
                        cv.text(sl, 470, 121, 20, t.dim, { align: 'right', font: 'bold' });
                    }
                    if (isNewBest(last, showKey)) cv.text('New best', 48, 340, 24, GO, { font: 'bold', spacing: 0.3 });
                    else if (b) cv.text('+' + D(r.m - b.m).toFixed(1) + ' ' + dU() + ' vs best ' + D(b.m).toFixed(1), 48, 340, 22, t.dim, { font: 'bold' });
                    const other = tests().find((x) => x.key !== showKey && last.result[x.key]);
                    const o = other && shown(last, other.key);
                    if (o) cv.text(other.label + ':  ' + D(o.m).toFixed(1) + ' ' + dU() + '  ·  ' + o.s.toFixed(2) + ' s', 48, 380, 22, t.text);
                } else if (run) {
                    cv.text(G.fmt(V(G.hold('speed', d.speed, SPEED_MS)), 0) + (mph() ? ' mph' : ' km/h') + '  ·  ' + G.fmt(-d.gLong, 2) + ' g', 48, 295, 30, t.text, { font: 'bold' });
                }
                const st = state === 'arm' ? STATE.arm + Math.ceil(V(low.v + 3)) + (mph() ? ' mph' : ' km/h') : STATE[state];
                const col = state === 'ready' ? GO : state === 'braking' ? t.crit : t.dim;
                cv.roundRect(48, 412 + dl, 422, 44, 8, withAlpha(col, state === 'ready' ? 0.25 + 0.2 * Math.sin(now / 160) : 0.18));
                cv.text(msg && now < msgUntil ? msg : st, 259, 445 + dl, msg && now < msgUntil ? 18 : 24, col, { align: 'center', font: 'bold', spacing: 0.3 });
                cv.text('Speed ' + G.fmt(V(G.hold('speed', d.speed, SPEED_MS)), 0) + '   ·   ' + G.fmt(d.gLong, 2) + ' g', 48, 495 + dl, 22, t.dim, { font: 'bold', spacing: 0.3 });

                // ---- decel trace (g over distance)
                G.panel(cv, t, 518, 44, 620, 468, 'Deceleration');
                const tr = run ? run.trace : last ? last.trace : [];
                const px = 584, py = 104, pw = 520, ph = 319 + dc;
                const dMax = Math.max(40, Math.ceil(((tr.length ? tr[tr.length - 1][0] : 0) + 5) / 20) * 20);
                const gMax = 1.5;
                const X = (m) => px + (m / dMax) * pw, Y = (g) => py + ph - (G.clamp(g, 0, gMax) / gMax) * ph;
                for (let i = 0; i <= 3; i++) {
                    const gg = gMax * (1 - i / 3), yy = Y(gg);
                    cv.fillRect(px, yy, pw, 1, withAlpha(t.tick, 0.35));
                    cv.text(gg.toFixed(1), px - 10, yy + 7, 20, t.dim, { align: 'right' });
                }
                for (let m = 0; m <= dMax; m += dMax > 100 ? 40 : 20) cv.text(String(Math.round(D(m))), X(m), py + ph + 26, 20, t.dim, { align: 'center' });
                cv.text(dU(), px + pw + 10, py + ph + 26, 20, t.dim);
                const gp = tr.filter((p) => G.isNum(p[2])).map((p) => [X(p[0]), Y(p[2])]);
                if (gp.length > 1) { cv.fillUnder(gp, py + ph, withAlpha(t.accent, 0.16)); cv.polyline(gp, 3, t.accent); }
                const vp = tr.map((p) => [X(p[0]), py + ph - (p[1] / Math.max(1, tr[0] ? tr[0][1] : 1)) * ph]);
                if (vp.length > 1) cv.polyline(vp, 2, withAlpha(t.text, 0.5));
                if (!tr.length) cv.text('Brake hard from above ' + Math.round(V(low.v)) + (mph() ? ' mph' : ' km/h'), px + pw / 2, py + ph / 2, 26, t.dim, { align: 'center' });
                else {
                    cv.fillRect(px + pw - 262, 76, 22, 3, t.accent); cv.text('Decel g', px + pw - 234, 85, 20, t.dim, { font: 'bold', spacing: 0.3 });
                    cv.fillRect(px + pw - 110, 76, 22, 2, withAlpha(t.text, 0.5)); cv.text('Speed', px + pw - 82, 85, 20, t.dim, { font: 'bold', spacing: 0.3 });
                }

                // ---- fade chart + bests
                G.panel(cv, t, 1162, 44, 414, 468, 'Brake fade');
                const runs = store.runs.filter((x) => x.unit === settings.get('speedUnit') && x.result[low.key]).slice(0, 8).reverse();
                cv.text(low.label + ', last ' + runs.length, 1186, 114, 22, t.dim, { font: 'bold', spacing: 0.3 });
                if (runs.length) {
                    const ms = runs.map((x) => x.result[low.key].m), lo = Math.min.apply(null, ms), hi = Math.max.apply(null, ms);
                    const bw = 40, gap = 8, base = 327 + df;
                    runs.forEach((x, i) => {
                        const m = x.result[low.key].m, f = hi > lo ? (m - lo) / (hi - lo) : 0.5;
                        const h = 60 + f * (120 + df), col = m - lo > lo * 0.08 ? t.crit : m - lo > lo * 0.04 ? t.warn : GO;
                        cv.roundRect(1186 + i * (bw + gap), base - h, bw, h, 5, col);
                        cv.text(D(m).toFixed(0), 1186 + i * (bw + gap) + bw / 2, base + 26, 20, t.dim, { align: 'center' });
                    });
                    const n = ms.length, fade = n >= 3 ? (ms[n - 1] - Math.min.apply(null, ms.slice(0, n - 1))) / Math.min.apply(null, ms.slice(0, n - 1)) : 0;
                    const fc = fade > 0.08 ? t.crit : fade > 0.04 ? t.warn : GO;
                    cv.text(n < 3 ? 'need 3 stops' : fade > 0.08 ? 'Fading  +' + (fade * 100).toFixed(0) + '%' : fade > 0.04 ? 'Warm  +' + (fade * 100).toFixed(0) + '%' : 'Consistent', 1186, 393 + df, 26, n < 3 ? t.dim : fc, { font: 'bold', spacing: 0.3 });
                } else cv.text('no stops yet', 1186, 242, 24, t.dim);
                tests().forEach((x, i) => {
                    const b = bests()[x.key];
                    cv.text('Best ' + x.label, 1186, 444 + df + i * 34, 22, t.dim, { font: 'bold' });
                    cv.text(b ? D(b.m).toFixed(1) + ' ' + dU() : '--', 1552, 444 + df + i * 34, 24, b ? t.accent2 : t.dim, { align: 'right', font: 'num' });
                });
            }

            function drawHistory(cv, t) {
                const p = G.panel(cv, t, 24, 44, 1552, 468, flatOn() ? 'All stops (flat road)' : 'All stops');
                G.button(cv, t, 1576 - 20 - 200, 56, 200, 40, clearArmed ? 'Yes, clear' : 'Clear log', act, { key: 'clear', color: clearArmed ? t.crit : null, busy: !store.runs.length });
                const ts = tests();
                const cols = [48, 330, 640, 950, 1180, 1400];
                ['When', ts[1].label, ts[0].label, 'Peak decel', 'From', ''].forEach((h, i) => cv.text(h, cols[i], 127, 22, t.dim, { font: 'bold', spacing: 0.3 }));
                // another row where the panel reaches further down (room below the page) and one fits whole
                const runs = store.runs.filter((x) => x.unit === settings.get('speedUnit')).slice(0, 8 + Math.floor((p.y + p.h - G.BOTTOM) / 41));
                if (!runs.length) cv.text('No stops yet.', 48, 210, 26, t.dim);
                runs.forEach((r, i) => {
                    const y = 174 + i * 41;
                    cv.text(when(r.at), cols[0], y, 24, t.text);
                    [ts[1], ts[0]].forEach((x, j) => {
                        const v = shown(r, x.key);
                        cv.text(v ? D(v.m).toFixed(1) + ' ' + dU() + '  ·  ' + v.s.toFixed(2) + ' s' + (v.noSlope ? ' *' : '') : '--', cols[1 + j], y, 24, v ? (isNewBest(r, x.key) ? GO : v.noSlope ? t.dim : t.text) : t.dim, { font: v ? 'bold' : 'label' });
                    });
                    cv.text(r.peakG.toFixed(2) + ' g', cols[3], y, 24, t.accent2, { font: 'bold' });
                    cv.text(Math.round(V(r.vStart)) + (mph() ? ' mph' : ' km/h'), cols[4], y, 24, t.dim);
                    if (i < runs.length - 1) cv.fillRect(48, y + 12, 1504, 1, withAlpha(t.tick, 0.25));
                });
            }
            return { drawLive, drawHistory };
        })();

        /* ---------- the modern theme's pages ---------- */
        /* The speed on the dial until the car stands, then the stop's distance with the best one marked; what to do as
           the headline, the deceleration over the distance, the best stops under it. */
        function drawLive(cv, t, now) {
            const d = car.data(), low = mainTest(), ex = G.pageBottom(cv) - G.BOTTOM;
            const showKey = last ? (last.result[low.key] ? low.key : Object.keys(last.result)[0]) : low.key;
            const lab = tests().find((x) => x.key === showKey) || low, r = last && shown(last, showKey), best = bests()[showKey];
            const speed = V(G.hold('speed', d.speed, SPEED_MS));
            K.tile(cv, 24, 44, 452, 468 + ex);
            if (r) {
                const max = Math.max(10, Math.ceil(Math.max(r.m, best ? best.m : 0) * 1.4 / 10) * 10);
                G.dial(cv, t, 250, 250 + ex / 3, 176, { id: 'stop', label: lab.label, value: D(r.m), text: D(r.m).toFixed(1), unit: dU(), min: 0, max: Math.round(D(max)), ready: best ? D(best.m) : null, color: isNewBest(last, showKey) ? GO : null });
            } else {
                G.dial(cv, t, 250, 250 + ex / 3, 176, { id: 'speed', label: run ? K.fill('From {n}', { n: Math.round(V(run.vStart)) }) : 'Speed', value: speed, unit: sU(), decimals: 0, min: 0, max: Math.round(V(tests()[0].v) * 1.2 / 10) * 10, ready: V(low.v), color: state === 'ready' ? GO : state === 'braking' ? 'crit' : null });
            }
            K.text(cv, r ? r.s.toFixed(2) + ' s' : run ? D(run.dist).toFixed(1) + ' ' + dU() : '', 250, 474 + ex * 0.7, 32, t.text, { align: 'center', bold: true, lit: true });

            // what to do, or how it went
            const note = msg && now < msgUntil ? msg : null, fresh = r && isNewBest(last, showKey);
            const word = note || (state === 'braking' ? 'Stopping' : r ? (fresh ? 'New best' : best && r.m - best.m >= 0.05 ? '+' + D(r.m - best.m).toFixed(1) + ' ' + dU() : best ? 'As good as your best' : 'Stopped')
                : state === 'ready' ? 'Brake hard' : K.fill('Get above {n}', { n: Math.ceil(V(low.v + 3)) + ' ' + sU() }));
            const col = note ? t.warn : state === 'ready' || fresh ? GO : state === 'braking' ? t.crit : t.text;
            if (col !== t.text) K.glow(cv, 640, 90, 190, col, 0.16);
            K.text(cv, word, 524, 108, note ? 36 : 52, col, { bold: true, max: 820 });
            const line = r ? (flatOn() ? (r.noSlope ? (settle ? 'Slope: stand still' : 'No slope read: as measured') : K.fill('Flat road (slope {n} %)', { n: (last.slope > 0 ? '+' : '') + last.slope.toFixed(1) })) : best && r.m - best.m >= 0.05 ? 'Behind your best' : '')
                : state === 'arm' ? 'Then brake hard to a stop' : state === 'ready' ? 'To a full stop' : '';
            // a stop from higher up has both results: the other one beside it
            const other = r && tests().find((x) => x.key !== showKey && last.result[x.key]), o = other && shown(last, other.key);
            const lw = line ? K.text(cv, line, 526, 146, 25, t.dim, { max: 480 }) + 28 : 0;
            if (o) K.text(cv, other.label + ':  ' + D(o.m).toFixed(1) + ' ' + dU() + '  ·  ' + o.s.toFixed(2) + ' s', 526 + lw, 146, 25, isNewBest(last, other.key) ? GO : t.text, { max: 540 });
            if (run || last) G.button(cv, t, 1406, 56, 150, 46, run ? 'Cancel' : 'Again', act, { key: 'cancel' });

            // g over the distance, the speed behind it
            const tr = run ? run.trace : last ? last.trace : [], v0 = Math.max(1, tr[0] ? tr[0][1] : 1);
            const dMax = Math.max(40, Math.ceil(((tr.length ? tr[tr.length - 1][0] : 0) + 5) / 20) * 20);
            G.chart(cv, t, 500, 168, 1076, 230 + ex, { xMin: 0, xMax: D(dMax), xUnit: dU(), yMin: 0, yMax: 1.5, yStep: 0.5, yFmt: (v) => v.toFixed(1),
                series: [{ pts: tr.map((q) => [D(q[0]), q[1] / v0 * 1.5]), color: withAlpha(t.dim, 0.6), width: 2 },
                    { pts: tr.filter((q) => G.isNum(q[2]) && (run || q[1] > 3)).map((q) => [D(q[0]), Math.max(0, q[2])]), color: G.hue(t), width: 4, fill: 0.2 }] });
            if (tr.length) { cv.text('g', 1500, 190, 22, G.hue(t), { align: 'right', font: 'bold' }); K.text(cv, 'Speed', 1568, 190, 22, t.dim, { align: 'right' }); }

            const cell = (i, name, value, c) => { const x = 524 + i * 212; K.text(cv, name, x, 444 + ex, 22, t.dim, { max: 176 }); K.text(cv, value, x, 486 + ex, 34, c || (value === '--' ? t.dim : t.text), { bold: true, lit: true }); if (i) cv.fillRect(x - 22, 424 + ex, 1, 66, withAlpha('#ffffff', 0.14)); };
            const [top] = tests(), txt = (k) => (bests()[k] ? D(bests()[k].m).toFixed(1) + ' ' + dU() : '--');
            cell(0, 'Best ' + low.label, txt(low.key)); cell(1, 'Best ' + top.label, txt(top.key));
            cell(2, 'Peak', run || last ? (run || last).peakG.toFixed(2) + ' g' : '--');
            cell(3, 'Speed', G.fmt(speed, 0) + ' ' + sU()); cell(4, 'g-force', G.fmt(d.gLong, 2) + ' g');
        }

        let more0 = null;        // where the HMI's bar has the buttons: to the list's next page, if there is one
        let top0 = 0;            // the first stop on the list
        /* Every stop as a bar: a longer bar is a longer stop, so fading brakes show at once. */
        function drawHistory(cv, t) {
            const ex = G.pageBottom(cv) - G.BOTTOM, ts = tests(), low = ts[1], top = ts[0], runs = bars(), done = runs.filter((x) => x.result[low.key]).slice(0, 8);
            const ms = done.map((x) => x.result[low.key].m), n = ms.length, first = n >= 3 ? Math.min.apply(null, ms.slice(1)) : 0, fade = n >= 3 ? (ms[0] - first) / first : 0;
            const word = !runs.length ? 'No stops yet' : n < 3 ? 'All stops' : fade > 0.04 ? 'Brakes fading' : 'Brakes consistent';
            K.text(cv, word, 48, 88, 30, n < 3 ? '#ffffff' : fade > 0.08 ? t.crit : fade > 0.04 ? t.warn : GO, { bold: true });
            if (fade > 0.04) cv.text('+' + (fade * 100).toFixed(0) + ' %', 48 + cv.textWidth(K.pieces(word), 30, { font: 'bold' }) + 16, 88, 30, t.dim);
            if (flatOn() && runs.length) K.text(cv, 'Flat road', 1000, 88, 22, t.dim, { align: 'right' });
            if (runs.length) G.button(cv, t, 1406, 56, 150, 46, clearArmed ? 'Yes, clear' : 'Clear', act, { key: 'clear', color: clearArmed ? t.crit : null, primary: !!clearArmed });
            const h = 66, y0 = 142, per = Math.floor((512 + ex - y0) / h);
            top0 = G.clamp(top0, 0, Math.max(0, runs.length - per));
            const rows = runs.slice(top0, top0 + per);
            G.pager(cv, t, 1390, 56, top0, per, runs.length, (n) => { top0 = n; return render(); });
            more0 = !cv.own && top0 + per < runs.length ? () => { top0 += per; return render(); } : null;
            if (!rows.length) return;
            const best = Math.min.apply(null, rows.map((x) => (x.result[low.key] ? x.result[low.key].m : 1e9))), long = Math.max.apply(null, rows.map((x) => (x.result[low.key] ? x.result[low.key].m : 0)).concat([1]));
            K.text(cv, low.label, 330, 130, 21, t.dim); K.text(cv, top.label, 1140, 130, 21, t.dim); K.text(cv, 'From', 1452, 130, 21, t.dim, { align: 'right' }); K.text(cv, 'Peak', 1552, 130, 21, t.dim, { align: 'right' });
            rows.forEach((r, i) => {
                const y = y0 + i * h, mid = y + h / 2, v = shown(r, low.key), o = shown(r, top.key);
                if (i < rows.length - 1) K.hair(cv, 32, y + h, 1530, 0.17);
                cv.text(when(r.at), 48, mid + 9, 25, t.text);
                if (v) {
                    const off = r.result[low.key].m / best - 1, c = off > 0.08 ? t.crit : off > 0.04 ? t.warn : GO, w = 420 * G.clamp(v.m / long, 0.05, 1);
                    cv.roundRect(330, mid - 13, 420, 26, 4, withAlpha('#ffffff', 0.08));
                    cv.roundRect(330, mid - 13, w, 26, 4, withAlpha(c, 0.75)); K.glow(cv, 330 + w, mid, 34, c, 0.5); cv.fillRect(328 + w, mid - 17, 4, 34, '#ffffff');
                    cv.text(D(v.m).toFixed(1) + ' ' + dU(), 780, mid + 10, 30, isNewBest(r, low.key) ? GO : t.text, { font: 'bold' });
                    cv.text(v.s.toFixed(2) + ' s' + (v.noSlope ? ' *' : ''), 960, mid + 9, 24, t.dim);
                } else cv.text('--', 330, mid + 9, 25, t.dim);
                const ow = cv.text(o ? D(o.m).toFixed(1) + ' ' + dU() : '--', 1140, mid + 9, 26, o ? (isNewBest(r, top.key) ? GO : t.text) : t.dim);
                if (o) cv.text(o.s.toFixed(2) + ' s' + (o.noSlope ? ' *' : ''), 1156 + ow, mid + 9, 24, t.dim);
                cv.text(Math.round(V(r.vStart)) + ' ' + sU(), 1452, mid + 9, 23, t.dim, { align: 'right' });
                cv.text(r.peakG.toFixed(2) + ' g', 1552, mid + 9, 26, t.text, { align: 'right' });
            });
        }

        /** G20-style frame: tab bar with the page names along the top. */
        function header(cv, t) {
            G.frame(cv, t, ['Brake test', 'History'], page, [car.data().demo && { text: 'DEMO' }]);
        }

        async function render() {
            const t = ctx.theme(), cv = G.page(ctx.canvas(W, H), t);
            const P = modern() ? { drawLive, drawHistory } : classic;
            if (page === 0) P.drawLive(cv, t, Date.now()); else P.drawHistory(cv, t);
            header(cv, t);
            await ui.image('MAIN_GFX', cv);
        }

        /* ---------- buttons ---------- */
        let clearArmed = null;
        const actionLabel = () => ui.text('BTN_ACTION', page === 0 ? 'Cancel run' : clearArmed ? 'Yes, clear' : 'Clear log');
        const flip = () => { page = 1 - page; actionLabel(); return render(); };
        ui.onClick('BTN_PAGE', () => { if (page === 1 && modern() && more0) return more0(); top0 = 0; return flip(); });
        ui.onClick('BTN_PREV', flip);
        ctx.onTab((i) => i !== page && flip());
        // Cancel run (Brake test) / Clear log, pressed twice (History): on the page, or the bar's button
        function act() {
            if (page === 0) { run = null; last = null; state = 'arm'; return render(); }
            if (!clearArmed) { clearArmed = setTimeout(() => { clearArmed = null; actionLabel(); }, 5000); return actionLabel(); }
            clearTimeout(clearArmed); clearArmed = null;
            store.best = {}; store.bestFlat = {}; store.runs = []; save(); actionLabel();
            return render();
        }
        ui.onClick('BTN_ACTION', act);
        ctx.hideButton('BTN_ACTION');
        // every screen refresh (60 fps) with the GPU renderer; 8 fps in software (PNG frames)
        /** Settings > Results as QR: best stops and the latest runs as plain text a phone camera reads (kit/qrlog.js plainPages). */
        function resultsText() {
            const qrDate = (ms) => { const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); };
            const lab = (k) => ((TESTS.kmh.concat(TESTS.mph)).find((x) => x.key === k) || { label: k }).label;
            const out = ['Best stops' + (store === saved ? '' : ' (demo data)')];
            const keys = Object.keys(store.best);
            if (!keys.length) out.push('none yet');
            keys.forEach((k) => { const b = store.best[k]; out.push(lab(k) + ': ' + b.m.toFixed(1) + ' m, ' + b.s.toFixed(2) + ' s, ' + qrDate(b.at)); });
            (store.runs || []).slice(0, 10).forEach((r, i) => {
                if (!i) out.push('', 'Latest runs');
                const res = Object.keys(r.result || {}).map((k) => lab(k) + ' ' + r.result[k].m.toFixed(1) + ' m').join(', ');
                out.push(qrDate(r.at) + ': ' + (res || '-') + (G.isNum(r.peakG) ? ', peak ' + Math.abs(r.peakG).toFixed(2) + ' g' : ''));
            });
            return out.join('\n');
        }
        if (ctx.settingsRow) {
            ctx.settingsRow({
                label: 'Results as QR', value: 'For a phone camera, as plain text',
                open: () => qrLogSheet({ title: 'Results as QR', plain: true, text: resultsText, app: 'Brake Test', version: ctx.spec.version,
                    help: ['Point the phone camera at the code:', 'it reads as plain text, no app needed.', 'Several pages: one photo each.'] }),
            });
        }
        ctx.loop('MAIN', 8, render);
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});

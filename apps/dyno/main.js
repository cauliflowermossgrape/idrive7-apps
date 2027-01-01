'use strict';
/**
 * Virtual Dyno - power and torque from a full-throttle pull.
 *
 *   wheel power = (m_eff * a + m * g * slope) * v  +  air drag  +  rolling resistance
 *   crank power = wheel power / (1 - drivetrain loss)
 *   torque      = power / engine angular speed
 *
 * physics.js has the model: the acceleration from the wheel speed (centred, so no lag and no body squat), the spinning
 * parts in m_eff (by the gear's ratio, from rpm / speed), the road's slope from the cruise before the pull, the air's
 * density from the outside temperature and pressure, and the correction to standard air (SAE J1349 or DIN 70020). The
 * pressure is read from the engine unit (OBD PID 0x33, as Drag Timer), never during a pull.
 *
 * A pull is recorded automatically: accelerate hard (> 0.12 g) in one gear
 * (rpm/speed ratio steady) across at least 1500 rpm. 3rd gear on a flat road
 * gives the best numbers. Runs are saved in data/dyno_runs.json; one can be
 * pinned as the baseline and is drawn behind every new run.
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
const Engine = require('./kit/engine');
const { Diag } = require('./kit/diag');
const { DidReader } = require('./kit/dids');
const Phys = require('./physics');

const W = 1600, H = 520;
const MIN_SPAN = 1500;
const CDA = { coupe: 0.62, wagon: 0.72, suv: 0.95 }, CRR = 0.013;
const CORR = { sae: 'SAE J1349', din: 'DIN 70020' };
const GO = '#2fd27a';

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        // engine profile (diesel / petrol): the graph's rpm axis on Auto
        const engine = new Engine({ settings, dataDir: ctx.dataDir, log });
        const car = new Car(ctx, ['rpm', 'speed', 'accel', 'torque', 'gear'], { [Engine.SIGNAL[0]]: engine.handlers() });
        car.setRedline(engine.redline());
        engine.onChange(() => car.setRedline(engine.redline()));

        /* ---------- storage ---------- */
        const FILE = path.join(ctx.dataDir, 'dyno_runs.json');
        let saved = { runs: [], baseline: null };
        try { saved = Object.assign(saved, JSON.parse(fs.readFileSync(FILE, 'utf8'))); } catch (e) { /* first start */ }
        const demoStore = { runs: [], baseline: null };
        const store = () => (car.data().demo ? demoStore : saved);
        const save = () => { try { fs.writeFileSync(FILE, JSON.stringify(saved)); } catch (e) { log.warn('save: ' + e); } };

        /* ---------- units ---------- */
        const PU = { hp: [745.7, 'hp'], ps: [735.5, 'PS'], kw: [1000, 'kW'] };
        const pw = (w) => (G.isNum(w) ? w / PU[settings.get('powerUnit')][0] : null);
        const pU = () => PU[settings.get('powerUnit')][1];
        // torque: [factor from Nm, unit, decimals, plot axis at least, axis rounded to] (1 Nm = 0.73756 lb-ft = 1 / 9.80665 kgm)
        const TU = { nm: [1, 'Nm', 0, 150, 50], lbft: [0.73756, 'lb-ft', 0, 150, 50], kgm: [1 / 9.80665, 'kgm', 1, 15, 5] };
        const tUnit = () => TU[settings.get('torqueUnit')] || TU.nm;
        const tq = (nm) => (G.isNum(nm) ? nm * tUnit()[0] : null);
        const tU = () => tUnit()[1];

        /* ---------- the outside air: temperature (sent on change), pressure from the engine unit ---------- */
        const air = { c: null, kPa: null, pT: 0 };
        const airMode = () => (CORR[settings.get('air')] ? settings.get('air') : 'off');
        const full = () => settings.get('calc') === 'full';
        let shown = false;          // the Dyno screen is on: the only time the engine unit is asked for the pressure
        if (ui.onVisible) ui.onVisible((name, v) => { if (name === 'MAIN') shown = !!v; });
        if (ui.isVisible && ui.isVisible('MAIN')) shown = true;
        ctx.signals.watch('de.bmw.infrastructure.EnvironmentalInformation', '1', {
            // 0.5 deg C per bit from -40, 255 = no value (as Drag Timer, Car Vitals)
            ExteriorTemperature: (v) => { const raw = v && v.temperatureExterior; if (typeof raw === 'number' && raw !== 255) air.c = raw * 0.5 - 40; },
        }, log);
        /** { c, kPa } now: demo air in the demo; a pressure older than an hour doesn't count */
        const airNow = () => (car.data().demo ? { c: 18, kPa: 100.2 } : { c: air.c, kPa: air.pT && Date.now() - air.pT < 3600000 ? air.kPa : null });
        const baroCfg = (ctx.spec.config && ctx.spec.config.baro) || [], baroEcu = (ctx.spec.config && ctx.spec.config.baroEcu) || 18;
        let link = null, rd = null, baroBusy = false, baroFails = 0, baroNext = Date.now() + 15000;
        async function readBaro() {
            // not with the setting off, not in the demo, only while the Dyno screen shows (it changes slowly; control unit
            // reads are kept to visible pages), never during a pull or while the car speeds up (one may start)
            if (airMode() === 'off' || !shown || car.data().demo || baroBusy || Date.now() < baroNext || !baroCfg.length) return;
            if (pull || (G.isNum(car.data().gLong) && car.data().gLong > 0.08)) return;
            baroBusy = true;
            try {
                if (!link) { link = new Diag(ctx.signals, log); link.quiet = true; link.busyLog = false; await link.init(); rd = new DidReader(link, { ecu: baroEcu }); }
                const b = await rd.value('baro', baroCfg);
                if (b !== null) { if (air.kPa === null || Math.abs(b - air.kPa) >= 0.5) log.info('outside air pressure ' + b + ' kPa'); air.kPa = b; air.pT = Date.now(); baroFails = 0; baroNext = Date.now() + 5 * 60000; }
                else { baroFails++; baroNext = Date.now() + (baroFails >= 3 ? 15 : 1) * 60000; }
            } catch (e) { baroFails++; baroNext = Date.now() + 15 * 60000; log.warn('outside air pressure: ' + e); } finally { baroBusy = false; }
        }
        setInterval(() => { readBaro(); }, 5000);

        /** The model's settings now (physics.js opts). */
        function model() {
            const a = airNow(), mode = airMode();
            const cf = mode === 'sae' ? Phys.sae(a.c, a.kPa) : mode === 'din' ? Phys.din(a.c, a.kPa) : null;
            return {
                m: settings.get('weight'), loss: settings.get('loss'), cda: CDA[settings.get('body')] || 0.65, crr: CRR,
                // Calculation: 'full' (1.7's model) or 'classic' (the sensor alone, no spinning parts, as before);
                // the air's density from the outside temperature and pressure with 1.7's model, 1.2 as before 1.7
                rho: full() ? Phys.airDensity(a.c, a.kPa) : 1.2, accel: full() ? 'fused' : 'sensor', calc: full() ? 'full' : 'classic',
                inertia: full() ? Phys.inertia(engine.profile()) : null, cf, air: a, mode,
            };
        }

        /* ---------- pull detection ---------- */
        let pull = null;            // { segs: [{k, pts: []}], start, pre }
        const recent = [];          // the last seconds' samples: the cruise before a pull (its road slope), the live power
        let live = { power: null, state: 'idle' };
        let lastRun = null, cleared = false;     // cleared: Reset on the Peak panel, until the next pull

        function finishPull() {
            const p = pull; pull = null;
            if (!p) return;
            const best = p.segs.map((s) => {
                const r = s.pts.map((x) => x.rpm);
                return { s, span: r.length ? Math.max.apply(null, r) - Math.min.apply(null, r) : 0 };
            }).filter((x) => x.span >= MIN_SPAN && x.s.pts.length > 15).sort((a, b) => a.s.k - b.s.k)[0];   // tallest gear: least wheelspin
            if (!best) { live.state = 'short'; live.until = Date.now() + 4000; return; }
            const run = analyse(best.s.pts, p.pre, p.start);
            if (!run) { live.state = 'short'; live.until = Date.now() + 4000; return; }
            const st = store();
            st.runs.unshift(run); st.runs = st.runs.slice(0, 20);
            if (st === saved) save();
            lastRun = run; cleared = false; live.state = 'done'; live.until = Date.now() + 6000;
            log.info('dyno run ' + Math.round(run.peakP / 745.7) + ' hp @' + run.peakPrpm + ', ' + Math.round(run.peakT) + ' Nm @' + run.peakTrpm);
        }

        /** the gear a pull was made in (#355): what most of its samples say, null when the car sends none */
        function gearOf(pts) {
            const n = {};
            pts.forEach((x) => { if (x.gear) n[x.gear] = (n[x.gear] || 0) + 1; });
            const g = Object.keys(n).sort((a, b) => n[b] - n[a])[0];
            return g && n[g] * 2 > pts.length ? Number(g) : null;
        }

        /** one gear's samples through the model (physics.js): the curve, its peaks, and how it was measured */
        function analyse(pts, pre, start) {
            const o = model(), r = Phys.analyse(pts, pre, o);
            if (!r) return null;
            return Object.assign(r, {
                at: start, gear: gearOf(pts), weight: o.m, loss: o.loss, v0: pts[0].v, v1: pts[pts.length - 1].v,
                // how: 2 = this model (wheel speed or sensor, spinning parts, slope, air); runs before it have none
                method: 2, calc: o.calc, accel: r.accel, inertia: !!o.inertia, corr: o.cf ? o.mode : null, airC: o.air.c, airKPa: o.air.kPa,
            });
        }

        // every arrival is a sample (speed 10 times a second, the sensor and rpm 50): the model fits the speed at each one
        car.onSample((d, t) => {
            if (!G.isNum(d.rpm) || !G.isNum(d.speed) || !G.isNum(d.gLong)) return;
            const s = { t, rpm: d.rpm, v: d.speed, g: d.gLong, ecu: G.isNum(d.torque) ? d.torque : null, gear: d.gear > 0 ? d.gear : null };
            recent.push(s);
            while (recent.length && t - recent[0].t > Phys.PRE_MS + 1000) recent.shift();
            const hard = d.gLong > 0.12 && d.speed > 15 && d.rpm > 1200;
            if (hard) {
                // the cruise before: what came before the acceleration began (the last 3 s before this sample)
                if (!pull) { pull = { segs: [], start: Date.now(), pre: recent.filter((x) => x.t < t - 200 && x.t >= t - Phys.PRE_MS - 200) }; live.state = 'pull'; }
                const k = d.rpm / d.speed;
                let seg = pull.segs[pull.segs.length - 1];
                if (!seg || Math.abs(k - seg.k) / seg.k > 0.04) { seg = { k, pts: [] }; pull.segs.push(seg); }
                seg.k += (k - seg.k) * 0.1;
                seg.pts.push(s);
                pull.lastHard = t;
                // the power now: the speed's slope over the last half second (it trails the curve a little; the curve doesn't)
                const back = recent.filter((x) => t - x.t <= 500);
                const a = Phys.regress(back.map((x) => x.t), back.map((x) => x.v / 3.6), t - 250, 250);
                live.power = Phys.powerAt(s, a, 0, model());
            } else {
                live.power = null;
                if (pull && t - pull.lastHard > 500) finishPull();
            }
        }, () => { pull = null; recent.length = 0; live = { power: null, state: 'idle' }; });

        /* ---------- drawing ---------- */
        const PAGES = ['dyno', 'runs'];
        const pageNames = () => [modern() ? 'Dyno' : 'Virtual dyno', 'Saved runs'];
        let page = 'dyno', top = 0;      // top: the first saved run on the list
        const more = () => settings.get('runDetails') === true;
        const nice = (x, step) => Math.max(step, Math.ceil(x / step) * step);
        /* ---------- the classic theme's pages (design.js) ---------- */
        const classic = (() => {
            let sel = 0, rows = 8;      // the saved run picked; rows: the saved runs the list shows

            function plot(cv, t, x, y, w, h, runs) {
                const rMin = 1000, rMax = engine.value('maxRpm', { diesel: 6000, petrol: 8000 });
                const all = runs.filter(Boolean).reduce((a, r) => a.concat(r.curve), []);
                const pMax = nice(Math.max(150, ...all.map((c) => pw(c.p) * 1.12)), 50);
                const tMax = nice(Math.max(tUnit()[3], ...all.map((c) => Math.max(tq(c.t), tq(c.ecu) || 0) * 1.12)), tUnit()[4]);
                const X = (r) => x + (G.clamp(r, rMin, rMax) - rMin) / (rMax - rMin) * w;
                const YP = (v) => y + h - (v / pMax) * h, YT = (v) => y + h - (v / tMax) * h;
                for (let i = 0; i <= 5; i++) {
                    const yy = y + (i / 5) * h;
                    cv.fillRect(x, yy, w, 1, withAlpha(t.tick, 0.3));
                    cv.text(String(Math.round(pMax * (1 - i / 5))), x - 10, yy + 7, 20, t.accent, { align: 'right' });
                    cv.text(String(Math.round(tMax * (1 - i / 5))), x + w + 10, yy + 7, 20, t.accent2);
                }
                for (let r = 1000; r <= rMax; r += 1000) {
                    cv.fillRect(X(r), y, 1, h, withAlpha(t.tick, 0.2));
                    cv.text(String(r / 1000), X(r), y + h + 26, 20, t.dim, { align: 'center' });
                }
                cv.text(pU(), x - 10, y - 14, 22, t.accent, { align: 'right', font: 'bold', spacing: 0.3 });
                cv.text(tU(), x + w + 10, y - 14, 22, t.accent2, { font: 'bold', spacing: 0.3 });
                cv.text('x1000 RPM', x + w / 2, y + h + 52, 20, t.dim, { align: 'center', font: 'bold', spacing: 0.3 });
                const line = (run, key, Y, conv, col, width) => {
                    const pts = run.curve.filter((c) => G.isNum(c[key])).map((c) => [X(c.rpm), Y(conv(c[key]))]);
                    if (pts.length > 1) cv.polyline(pts, width, col);
                    return pts;
                };
                const [cur, base] = runs;
                if (base && base !== cur) {
                    line(base, 'p', YP, pw, withAlpha(t.dim, 0.7), 2.5);
                    line(base, 't', YT, tq, withAlpha(t.dim, 0.5), 2);
                }
                if (cur) {
                    const pp = line(cur, 'p', YP, pw, t.accent, 4);
                    if (pp.length > 1) cv.fillUnder(pp, y + h, withAlpha(t.accent, 0.12));
                    line(cur, 't', YT, tq, t.accent2, 3);
                    if (settings.get('ecuTorque')) line(cur, 'ecu', YT, tq, withAlpha(t.text, 0.55), 2);
                    const pk = [X(cur.peakPrpm), YP(pw(cur.peakP))], tk = [X(cur.peakTrpm), YT(tq(cur.peakT))];
                    cv.circle(pk[0], pk[1], 8, t.text); cv.circle(pk[0], pk[1], 5, t.accent);
                    cv.circle(tk[0], tk[1], 8, t.text); cv.circle(tk[0], tk[1], 5, t.accent2);
                } else {
                    cv.text('No pull yet', x + w / 2, y + h / 2 - 10, 32, t.dim, { align: 'center', font: 'bold' });
                    cv.text('Full throttle in 3rd gear from ~2000 rpm to the limiter, on a flat road', x + w / 2, y + h / 2 + 26, 22, t.dim, { align: 'center' });
                    cv.text('Hold a steady speed for 3 s first: that measures the road\'s slope', x + w / 2, y + h / 2 + 58, 22, t.dim, { align: 'center' });
                }
            }

            /** A big number with its unit; dec: decimals (0 unless given), also for the change against the baseline. */
            function bigStat(cv, t, x, y, label, val, unit, sub, col, delta, dec) {
                dec = dec || 0;
                cv.text(label, x, y, 22, t.dim, { font: 'bold', spacing: 0.3 });
                const vs = G.fmt(val, dec);
                const vw = cv.text(vs, x, y + 82, 96, G.isNum(val) ? col : t.dim, { font: 'num' });
                cv.text(unit, x + vw + 10, y + 82, 26, t.dim);
                if (sub) cv.text(sub, x, y + 114, 22, t.dim, { font: 'bold', spacing: 0.3 });
                if (G.isNum(delta) && Math.abs(delta) >= 0.5 / Math.pow(10, dec)) {
                    const s = (delta > 0 ? '+' : '') + delta.toFixed(dec);
                    cv.text(s, x + 330, y + 82, 32, delta > 0 ? GO : t.crit, { align: 'right', font: 'num' });
                }
            }

            function drawMain(cv, t) {
                const st = store();
                const cur = cleared ? null : lastRun && st.runs.indexOf(lastRun) >= 0 ? lastRun : st.runs[0];
                const base = st.baseline;
                // ex: how much lower the panels reach where the screen has room below the page (else 0); the plot takes all of it
                const sh = G.panel(cv, t, 24, 44, 1120, 468, 'Dyno sheet'), ex = sh.y + sh.h - G.BOTTOM;
                plot(cv, t, 104, 135, 960, 294 + G.toMargin(ex, 31), [cur, base]);     // (its axis labels G.MARGIN over the bottom)
                if (base) {
                    cv.fillRect(600, 74, 26, 4, withAlpha(t.dim, 0.7));
                    cv.text('Baseline ' + Math.round(pw(base.peakP)) + ' ' + pU(), 634, 84, 22, t.dim, { font: 'bold', spacing: 0.3 });
                }
                if (settings.get('ecuTorque') && cur && cur.curve.some((c) => G.isNum(c.ecu))) {
                    cv.fillRect(880, 74, 26, 3, withAlpha(t.text, 0.55));
                    cv.text('ECU torque', 914, 84, 22, t.dim, { font: 'bold', spacing: 0.3 });
                }

                G.panel(cv, t, 1168, 44, 408, 468, live.state === 'pull' ? 'Recording' : 'Peak');
                // Reset: the power and torque shown go blank until the next pull (saved runs stay)
                if (live.state !== 'pull') G.button(cv, t, 1576 - 20 - 120, 56, 120, 40, 'Reset', () => { cleared = true; lastRun = null; return render(); }, { key: 'reset', busy: !cur, confirm: true });
                const now = Date.now();
                if (live.state === 'pull') {
                    cv.circle(1540, 84, 9, Math.floor(now / 300) % 2 ? t.crit : withAlpha(t.crit, 0.3));
                    bigStat(cv, t, 1192, 131, 'Power now', pw(live.power), pU(), null, t.accent);
                    const d = car.data();
                    cv.text(G.fmt(d.rpm, 0) + ' rpm  ·  ' + G.fmt(d.gLong, 2) + ' g', 1192, 280, 26, t.text, { font: 'bold' });
                    cv.text('keep it pinned...', 1192, 327, 22, t.dim);
                } else {
                    bigStat(cv, t, 1192, 131, 'Power', cur ? pw(cur.peakP) : null, pU(), cur ? '@ ' + cur.peakPrpm + ' RPM' + (cur.gear ? '  ·  gear ' + cur.gear : '') : null, t.accent,
                        cur && base && cur !== base ? pw(cur.peakP) - pw(base.peakP) : null);
                    bigStat(cv, t, 1192, 299 + Math.round(ex / 2), 'Torque', cur ? tq(cur.peakT) : null, tU(), cur ? '@ ' + cur.peakTrpm + ' RPM' : null, t.accent2,
                        cur && base && cur !== base ? tq(cur.peakT) - tq(base.peakT) : null, tUnit()[2]);
                    // a dyno sheet shows power at the wheels too: the same pull without the drivetrain loss
                    // how it was measured: the correction to standard air, the road, what the engine unit's torque implies
                    if (cur && cur.method === 2) {
                        const how = [cur.corr ? cur.corr.toUpperCase() + ' x' + cur.cf.toFixed(3) : 'uncorrected',
                            cur.accel === 'sensor' ? 'as before 1.7' : cur.slopeKnown ? 'slope ' + (cur.slope >= 0 ? '+' : '') + (cur.slope / 9.80665 * 100).toFixed(1) + '%' : 'flat (slope ?)',
                            G.isNum(cur.ecuLoss) ? 'ECU: ' + Math.round(cur.ecuLoss) + '% loss' : null].filter(Boolean).join(' · ');
                        cv.text(how, 1192, 458 + ex, 18, t.dim, { literal: true });
                    }
                    let msg = cur ? 'crank (' + cur.loss + ' % loss)  ·  wheels ' + Math.round(pw(cur.peakP * (1 - cur.loss / 100))) + ' ' + pU() : 'waiting for a pull';
                    let col = t.dim;
                    if (live.state === 'done' && now < live.until) { msg = 'New run recorded'; col = GO; }
                    if (live.state === 'short' && now < live.until) { msg = 'pull too short'; col = t.warn; }
                    cv.text(msg, 1192, 486 + ex, 22, col, { font: 'bold', spacing: 0.3 });
                }
            }

            function drawRuns(cv, t) {
                const st = store();
                const sh = G.panel(cv, t, 24, 44, 1552, 468, 'Saved runs');
                // another row where the panel reaches lower on screen and it fits whole
                rows = 8 + Math.floor((sh.y + sh.h - G.BOTTOM) / 41);
                if (sel >= rows) { sel = rows - 1; lastRun = st.runs[sel] || null; }     // (that row went: the room is gone)
                const cols = [48, 320, 560, 800, 1050, 1430];
                ['When', 'Peak power', 'Peak torque', 'Speed range', 'Setup', ''].forEach((h, i) => cv.text(h, cols[i], 127, 22, t.dim, { font: 'bold', spacing: 0.3 }));
                cv.text('Gear', 1000, 127, 22, t.dim, { align: 'center', font: 'bold', spacing: 0.3 });
                if (!st.runs.length) cv.text('No runs yet.', 48, 210, 26, t.dim);
                st.runs.slice(0, rows).forEach((r, i) => {
                    const y = 174 + i * 41, d = new Date(r.at), p = (n) => String(n).padStart(2, '0');
                    const isBase = st.baseline && st.baseline.at === r.at, isSel = i === sel;
                    if (isSel) cv.roundRect(36, y - 28, 1528, 38, 6, withAlpha(t.accent, 0.18));
                    // a run tapped (or pressed with the controller) is the one the dyno sheet shows
                    if (cv.own) cv.target(36, y - 28, 1528, 38, () => { sel = i; lastRun = r; cleared = false; return render(); }, 'run' + i, 6);
                    cv.text(p(d.getDate()) + '.' + p(d.getMonth() + 1) + '. ' + p(d.getHours()) + ':' + p(d.getMinutes()), cols[0], y, 24, t.text);
                    cv.text(Math.round(pw(r.peakP)) + ' ' + pU() + ' @ ' + r.peakPrpm, cols[1], y, 24, t.accent, { font: 'bold' });
                    cv.text(G.fmt(tq(r.peakT), tUnit()[2]) + ' ' + tU() + ' @ ' + r.peakTrpm, cols[2], y, 24, t.accent2, { font: 'bold' });
                    cv.text(Math.round(r.v0) + '-' + Math.round(r.v1) + ' km/h', cols[3], y, 24, t.text);
                    cv.text(r.gear ? String(r.gear) : '-', 1000, y, 24, r.gear ? t.text : t.dim, { align: 'center' });
                    cv.text(r.weight + ' kg · ' + r.loss + '%  ·  wheels ' + Math.round(pw(r.peakP * (1 - r.loss / 100))) + ' ' + pU()
                        + (r.method === 2 && r.calc === 'full' ? '  ·  1.7 model' : '') + (r.method === 2 && r.corr ? '  ·  ' + r.corr.toUpperCase() : ''), cols[4], y, 22, t.dim);
                    if (isBase) cv.text('Baseline', cols[5], y, 22, t.text, { font: 'bold', spacing: 0.3 });
                });
            }

            /** The bar's button: the next saved run, or the run shown as the baseline (again: none). */
            function action() {
                const st = store();
                if (page === 'runs') { if (st.runs.length) sel = (sel + 1) % Math.min(rows, st.runs.length); lastRun = st.runs[sel] || null; return render(); }
                return pinRun(lastRun && st.runs.indexOf(lastRun) >= 0 ? lastRun : st.runs[0]);
            }
            return { drawMain, drawRuns, action, first() { sel = 0; } };
        })();

        /* ---------- the modern theme's pages ---------- */
        const shownRun = () => { const st = store(); return cleared ? null : lastRun && st.runs.indexOf(lastRun) >= 0 ? lastRun : st.runs[0] || null; };
        const isBase = (r) => { const b = store().baseline; return !!(r && b && b.at === r.at); };
        const powerMax = () => nice(Math.max(settings.get('powerUnit') === 'kw' ? 300 : 400, ...store().runs.slice(0, 5).map((r) => pw(r.peakP) * 1.08)), 100);
        /** Power and torque share the chart's one scale; kgm, ten times smaller, as x10. */
        const TORQUE = '#eef2f7';        // white against the theme's colour of the power
        const tqScale = () => (settings.get('torqueUnit') === 'kgm' ? 10 : 1);
        const curve = (run, key, conv) => run.curve.filter((c) => G.isNum(c[key])).map((c) => [c.rpm / 1000, conv(c[key])]);

        /** The curves of the run shown, the run it is compared with dimmed behind them. */
        function drawCurves(cv, t, x, y, w, h, cur, base) {
            const k = tqScale(), tk = (v) => tq(v) * k, pc = G.hue(t), tc = TORQUE;
            const runs = [cur, base].filter(Boolean);
            const max = nice(Math.max(150, ...runs.map((r) => Math.max(pw(r.peakP), tk(r.peakT)) * 1.1)), 100);
            const rMax = engine.value('maxRpm', { diesel: 6000, petrol: 8000 }) / 1000, series = [];
            if (base) series.push({ pts: curve(base, 'p', pw), color: withAlpha('#ffffff', 0.5), width: 2.5, dash: [10, 8] }, { pts: curve(base, 't', tk), color: withAlpha('#ffffff', 0.32), width: 2.5, dash: [10, 8] });
            if (cur && settings.get('ecuTorque') && cur.curve.some((c) => G.isNum(c.ecu))) series.push({ pts: curve(cur, 'ecu', tk), color: t.warn, width: 2 });
            if (cur) series.push({ pts: curve(cur, 't', tk), color: tc, width: 4 }, { pts: curve(cur, 'p', pw), color: pc, width: 5, fill: 0.2 });
            const ch = G.chart(cv, t, x, y, w, h, { xMin: 1, xMax: rMax, xStep: 1, xFmt: (v) => String(Math.round(v * 1000)), yMin: 0, yMax: max, series });
            if (!cur) return;
            const dot = (rpm, v, c) => { const dx = ch.X(rpm / 1000), dy = ch.Y(v); K.glow(cv, dx, dy, 24, c, 0.5); cv.circle(dx, dy, 7, '#ffffff'); };
            dot(cur.peakTrpm, tk(cur.peakT), tc); dot(cur.peakPrpm, pw(cur.peakP), pc);
        }

        /** What is what on the chart: a short line in its colour, its name, and a note in its own colour where it fits. */
        function legend(cv, t, x, y, list) {
            list.forEach(([name, c, note, nc]) => {
                cv.roundRect(x, y - 9, 26, 5, 2, c); x += 36 + K.text(cv, name, x + 36, y, 21, t.dim);
                if (note && x + 12 + cv.textWidth(note, 21, { font: 'bold' }) <= 1556) x += 12 + cv.text(note, x + 12, y, 21, nc, { font: 'bold' });
                x += 30;
            });
        }

        function drawMain(cv, t) {
            const ex = G.pageBottom(cv) - G.BOTTOM, now = Date.now(), cur = shownRun(), rec = live.state === 'pull';
            const base = store().baseline, cmp = base && !rec && !isBase(cur) ? base : null, d = car.data();
            const cy = 226 + ex / 3, delta = (v, unit, dec) => (Math.abs(v) < 0.5 / Math.pow(10, dec) ? 'same' : (v > 0 ? '+' : '') + v.toFixed(dec) + ' ' + unit);
            K.tile(cv, 24, 44, 452, 468 + ex);
            const p = rec ? pw(live.power) : cur ? pw(cur.peakP) : null, dP = cur && cmp ? pw(cur.peakP) - pw(cmp.peakP) : 0;
            G.dial(cv, t, 250, cy, 158, { id: 'power', label: rec ? 'Power now' : 'Power', value: p, unit: pU(), decimals: 0, min: 0, max: powerMax(),
                sub: rec || !cur ? null : cmp ? delta(dP, pU(), 0) : K.fill('at {n} rpm', { n: cur.peakPrpm }), subColor: cur && cmp ? (dP >= 0 ? GO : t.crit) : null });
            // under it the torque, or the revs while a pull runs
            const y = 432 + ex, rMax = engine.value('maxRpm', { diesel: 6000, petrol: 8000 }), dec = tUnit()[2];
            const val = rec ? d.rpm : cur ? tq(cur.peakT) : null, max = rec ? rMax : nice(Math.max(500 * tUnit()[0], ...store().runs.slice(0, 5).map((r) => tq(r.peakT) * 1.12)), tUnit()[4]), dT = cur && cmp ? tq(cur.peakT) - tq(cmp.peakT) : 0;
            K.text(cv, rec ? 'Engine speed' : 'Torque', 56, y, 25, '#ffffff', { bold: true });
            const revs = cur && !rec ? (cmp ? cur.peakPrpm + ' / ' + cur.peakTrpm + ' rpm' : K.fill('at {n} rpm', { n: cur.peakTrpm })) : rec ? G.fmt(d.gLong, 2) + ' g' : '';
            K.text(cv, revs, rec ? 250 : 56, rec ? y - 34 : y - 30, rec ? 26 : 21, rec ? t.text : t.dim, { align: rec ? 'center' : 'left' });
            const uw = cv.text(' ' + (rec ? 'rpm' : tU()), 444, y, 24, t.dim, { align: 'right' });
            const vw = cv.text(G.fmt(val, rec ? 0 : dec), 444 - uw, y, 44, G.isNum(val) ? t.text : t.dim, { align: 'right', font: 'num' });
            if (cur && cmp) cv.text(delta(dT, '', dec).trim(), 444 - uw - vw - 14, y, 22, dT >= 0 ? GO : t.crit, { align: 'right', font: 'bold' });
            G.segBar(cv, t, 56, y + 18, 388, 30, { panel: false, value: val, min: 0, max, step: max / 10, color: rec ? G.hue(t) : TORQUE });

            const fresh = live.state === 'done' && now < live.until, short = live.state === 'short' && now < live.until;
            const word = rec ? 'Keep it pinned' : short ? 'Pull too short' : fresh ? 'New run' : cur ? (isBase(cur) ? 'Your baseline' : 'Last pull') : 'Ready for a pull';
            const col = rec ? t.crit : short ? t.warn : fresh || !cur ? GO : t.text;
            if (col !== t.text) K.glow(cv, 640, 90, 170, col, 0.2);
            K.text(cv, word, 524, 98, 44, col, { bold: true, max: 420 });
            if (cur && !rec) {
                G.button(cv, t, 1406, 56, 150, 46, 'Reset', () => { cleared = true; lastRun = null; return render(); }, { key: 'reset', confirm: true });
                G.button(cv, t, 1146, 56, 244, 46, isBase(cur) ? 'Stop comparing' : 'Compare with this', pin, { key: 'pin' });
            }
            if (!cur && !rec && !cmp) {
                [['1', 'Hold a steady speed for 3 seconds', 'It measures the slope of the road'], ['2', 'Full throttle in 3rd gear', 'From about 2000 rpm, on a flat road'], ['3', 'Lift near the limiter', 'The power and torque curves appear here']].forEach(([n, a, b], i) => {
                    const ry = 142 + i * (112 + ex / 4);
                    cv.text(n, 560, ry + 68, 64, G.hue(t), { align: 'center', font: 'num' });
                    K.text(cv, a, 620, ry + 44, 30, '#ffffff', { bold: true });
                    K.text(cv, b, 620, ry + 78, 23, t.dim);
                    if (i < 2) K.hair(cv, 524, ry + 108 + ex / 8, 1040, 0.17);
                });
                return;
            }
            const k = tqScale() > 1 ? ' x10' : '', full = more() && cur && !rec;
            legend(cv, t, 524, 140, [[K.fill('Power ({n})', { n: pU() }), G.hue(t)], [K.fill('Torque ({n})', { n: tU() + k }), TORQUE]]
                .concat(settings.get('ecuTorque') ? [['ECU torque', t.warn]] : [], cmp ? [[K.fill('Baseline', {}) + ' ' + Math.round(pw(cmp.peakP)) + ' ' + pU(), withAlpha('#ffffff', 0.38), cur ? delta(dP, pU(), 0) : null, dP >= 0 ? GO : t.crit]] : []));
            drawCurves(cv, t, 500, 156, 1076, 356 + ex - (full ? 34 : 0), cur, cmp);
            // how it was measured: power at the wheels, the correction to standard air, the road, the engine unit's torque
            if (full) {
                const how = [K.fill('Wheels {n}', { n: Math.round(pw(cur.peakP * (1 - cur.loss / 100))) + ' ' + pU() }), cur.gear ? K.fill('Gear {n}', { n: cur.gear }) : null,
                    K.fill('Drivetrain loss {n} %', { n: cur.loss }), cur.corr ? cur.corr.toUpperCase() + ' x' + cur.cf.toFixed(3) : null,
                    cur.method === 2 && cur.accel !== 'sensor' ? (cur.slopeKnown ? K.fill('Slope {n} %', { n: (cur.slope >= 0 ? '+' : '') + (cur.slope / 9.80665 * 100).toFixed(1) }) : 'Slope unknown') : null,
                    G.isNum(cur.ecuLoss) ? K.fill('Loss by ECU torque {n} %', { n: Math.round(cur.ecuLoss) }) : null].filter(Boolean);
                let x = 524; how.forEach((s) => { x += K.text(cv, s, x, 504 + ex, 22, t.dim) + 34; });
            }
        }

        function drawRuns(cv, t) {
            const st = store(), ex = G.pageBottom(cv) - G.BOTTOM, y0 = 118, h = 66, max = powerMax();
            rows = Math.max(1, Math.floor((512 + ex - y0) / h));
            if (top >= st.runs.length) top = 0;
            K.text(cv, st.runs.length ? 'Tap a pull to see its curves' : 'No runs yet', 48, 90, 28, '#ffffff', { bold: true, max: 800 });
            if (st.runs.length > rows) G.button(cv, t, 1306, 56, 250, 46, top + rows < st.runs.length ? 'Older' : 'Newest', () => { top = top + rows < st.runs.length ? top + rows : 0; return render(); }, { key: 'older' });
            const cur = shownRun(), two = (n) => String(n).padStart(2, '0');
            st.runs.slice(top, top + rows).forEach((r, i, list) => {
                const y = y0 + i * h, d = new Date(r.at), mid = y + h / 2 + 9;
                if (r === cur) K.blade(cv, 32, y + 3, 1536, h - 6); else if (i < list.length - 1) K.hair(cv, 48, y + h, 1504, 0.17);
                // a run tapped (or pressed with the controller) is the one the Dyno page shows
                if (cv.own) cv.target(32, y + 3, 1536, h - 6, () => { lastRun = r; cleared = false; page = 'dyno'; labels(); return render(); }, 'run' + i, 0, 'line');
                cv.text(two(d.getDate()) + '.' + two(d.getMonth() + 1) + '. ' + two(d.getHours()) + ':' + two(d.getMinutes()), 56, mid, 25, t.text, { font: 'bold' });
                G.segBar(cv, t, 270, y + 21, 430, 22, { panel: false, value: pw(r.peakP), min: 0, max, step: max / 10, color: G.hue(t) });
                cv.text(' ' + pU(), 830, mid, 23, t.dim);
                cv.text(String(Math.round(pw(r.peakP))), 826, mid + 3, 36, t.text, { align: 'right', font: 'num' });
                cv.text(G.fmt(tq(r.peakT), tUnit()[2]), 1010, mid + 3, 36, t.text, { align: 'right', font: 'num' });
                cv.text(' ' + tU(), 1014, mid, 23, t.dim);
                K.text(cv, r.peakPrpm + ' / ' + r.peakTrpm + ' rpm', 1080, more() ? mid - 14 : mid, 21, t.dim, { max: 320 });
                if (more()) {
                    K.text(cv, K.fill('Wheels {n}', { n: Math.round(pw(r.peakP * (1 - r.loss / 100))) + ' ' + pU() }) + '  -' + r.loss + ' %', 1240, mid - 14, 21, t.dim, { max: 220 });
                    K.text(cv, (r.gear ? K.fill('Gear {n}', { n: r.gear }) + '  ' : '') + Math.round(r.v0) + '-' + Math.round(r.v1) + ' km/h  ' + r.weight + ' kg' + (r.corr ? '  ' + r.corr.toUpperCase() : '') + (r.method === 2 && r.calc === 'full' ? '  1.7' : ''), 1080, mid + 12, 21, t.dim, { max: 360 });
                }
                if (isBase(r)) K.text(cv, 'Baseline', 1544, mid, 23, GO, { align: 'right', bold: true });
                else if (st.baseline) { const v = pw(r.peakP) - pw(st.baseline.peakP); cv.text((v > 0 ? '+' : '') + Math.round(v) + ' ' + pU(), 1544, mid, 25, v >= 0 ? GO : t.crit, { align: 'right', font: 'bold' }); }
            });
        }

        /** r becomes the run the others are compared with; if it is that already, none is. */
        function pinRun(r) {
            const st = store();
            if (!r) return null;
            st.baseline = isBase(r) ? null : r;
            if (st === saved) save();
            log.info(st.baseline ? 'baseline pinned' : 'baseline cleared');
            return render();
        }
        const pin = () => pinRun(shownRun());

        function header(cv, t) {
            G.frame(cv, t, pageNames(), PAGES.indexOf(page), [car.data().demo && { text: 'DEMO' }]);
        }

        async function render() {
            const t = ctx.theme();
            const cv = G.page(ctx.canvas(W, H), t);
            const P = modern() ? { drawMain, drawRuns } : classic;
            (page === 'dyno' ? P.drawMain : P.drawRuns)(cv, t);
            header(cv, t);
            await ui.image('MAIN_GFX', cv);
        }

        /* ---------- buttons ---------- */
        let rows = 5;               // the saved runs the list shows
        const labels = () => ui.text('BTN_ACTION', page === 'runs' ? 'Next run' : 'Baseline');
        const go = (i) => { page = PAGES[i]; top = 0; classic.first(); labels(); return render(); };
        ui.onClick('BTN_PAGE', () => go(page === 'dyno' ? 1 : 0));
        ui.onClick('BTN_PREV', () => go(page === 'dyno' ? 1 : 0));
        ctx.onTab((i) => PAGES[i] !== page && go(i));
        // the bar's Baseline / Next run: where the HMI draws the bar (the page has both itself)
        ctx.hideButton('BTN_ACTION');
        ui.onClick('BTN_ACTION', () => {
            if (!modern()) return classic.action();
            const st = store();
            if (page === 'dyno') return pin();
            if (st.runs.length) { lastRun = st.runs[(st.runs.indexOf(shownRun()) + 1) % st.runs.length]; cleared = false; }
            return render();
        });
        /** Settings > Results as QR: the runs' peaks as plain text a phone camera reads (kit/qrlog.js plainPages). */
        function resultsText() {
            const qrDate = (ms) => { const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()); };
            const st = store(), out = ['Dyno runs' + (st === saved ? '' : ' (demo data)'), 'power in ' + pU() + ', torque in ' + tUnit()[1]];
            if (!st.runs.length) out.push('none yet');
            st.runs.forEach((r) => out.push(qrDate(r.at) + ': ' + Math.round(pw(r.peakP)) + ' ' + pU() + ' @ ' + r.peakPrpm + ' rpm, '
                + tq(r.peakT).toFixed(tUnit()[2]) + ' ' + tUnit()[1] + ' @ ' + r.peakTrpm + ' rpm' + (st.baseline && st.baseline.at === r.at ? ' (baseline)' : '')));
            return out.join('\n');
        }
        if (ctx.settingsRow) {
            ctx.settingsRow({
                label: 'Results as QR', value: 'For a phone camera, as plain text',
                open: () => qrLogSheet({ title: 'Results as QR', plain: true, text: resultsText, app: 'Virtual Dyno', version: ctx.spec.version,
                    help: ['Point the phone camera at the code:', 'it reads as plain text, no app needed.', 'Several pages: one photo each.'] }),
            });
        }
        ctx.loop('MAIN', 6, render);
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});

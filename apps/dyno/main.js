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
        let page = 0;
        const nice = (x, step) => Math.max(step, Math.ceil(x / step) * step);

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

        /** G20-style frame: tab bar with the page names along the top. */
        function header(cv, t) {
            G.frame(cv, t, ['Virtual dyno', 'Saved runs'], page, [car.data().demo && { text: 'DEMO' }]);
        }

        async function render() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            (page === 0 ? drawMain : drawRuns)(cv, t);
            header(cv, t);
            await ui.image('MAIN_GFX', cv);
        }

        /* ---------- buttons ---------- */
        let sel = 0, rows = 8;      // rows: the saved runs the list shows
        const labels = () => ui.text('BTN_ACTION', page ? 'Next run' : 'Baseline');
        const flip = () => { page = 1 - page; sel = 0; labels(); return render(); };
        ui.onClick('BTN_PAGE', flip);
        ui.onClick('BTN_PREV', flip);
        ctx.onTab((i) => i !== page && flip());
        // the bar's Baseline / Next run: where the HMI draws the bar (the kit's has neither)
        ctx.hideButton('BTN_ACTION');
        ui.onClick('BTN_ACTION', () => {
            const st = store();
            if (page === 1) { if (st.runs.length) sel = (sel + 1) % Math.min(rows, st.runs.length); lastRun = st.runs[sel] || null; return render(); }
            const r = lastRun && st.runs.indexOf(lastRun) >= 0 ? lastRun : st.runs[0];
            if (!r) return null;
            st.baseline = st.baseline && st.baseline.at === r.at ? null : r;
            if (st === saved) save();
            log.info(st.baseline ? 'baseline pinned' : 'baseline cleared');
            return render();
        });
        // every screen refresh (60 fps) with the GPU renderer; 6 fps in software (PNG frames)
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

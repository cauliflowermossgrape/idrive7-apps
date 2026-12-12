'use strict';
// SPDX-License-Identifier: MIT
/**
 * Flex Fuel - the ethanol content of the fuel (E%), as the engine unit (DME) reports it from a flex fuel kit's
 * sensor (MHD's, bootmod3's, or any kit that feeds the DME: read the same way for every tune).
 *
 *   Ethanol   E% big, on a 0-100 bar with E10 / E30 / E50 / E85 marked; the target; the fuel in the tank; the
 *             last 24 hours
 *   Fill-up   how much E85 and pump fuel (93, ...) take a full tank to the target, from the E% measured now and
 *             the fuel in the tank, in litres or US gallons (setting). The tank's size: set by hand, or (Auto)
 *             learned from the fuel level the car reports after a fill-up (tank.js: the car reports no size)
 *   History   E% over the last days (setting), lowest, highest
 *   Source    what each way of reading E% answered (DME identifier 550D, OBD-II PID 52), raw bytes included,
 *             and whether the DME lists PID 52 as supported: which one a tune fills differs, so this page says
 *             which works on this car
 *
 * READ ONLY. It talks to the DME through kit/readonly-diag.js, which refuses everything but reading requests
 * (22 ReadDataByIdentifier, 01 OBD current data) before they leave the head unit: no writes, no sessions, no
 * memory access. It reads only while its screen is shown, every few seconds (setting), and stops at once when
 * Stop all (kit/panic.js) is pressed. Close the app while flashing the DME (any diagnostic traffic during a
 * flash is best avoided).
 *
 * Demo: without a diagnostic link (the emulator) it shows sample data, marked DEMO (setting "demo").
 */
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');
const { ReadOnlyDiag } = require('./kit/readonly-diag');
const { SOURCES: STANDARD, DME, EthanolReader, ramSource } = require('./ethanol');
const BLK = require('./bm3_blocks');
const { Bm3Finder, hex } = require('./bm3find');
// bootmod3's RAM channel: its address set in bm3_ram.js, or found by bm3find.js (setRam()); asked first
const SET_RAM = (() => { try { return ramSource(require('./bm3_ram')); } catch (e) { return null; } })();
let RAM = SET_RAM;
let SOURCES = RAM ? [RAM].concat(STANDARD) : STANDARD;
const byKey = (key) => SOURCES.filter((s) => s.key === key)[0] || null;
const { plan, unitOf, toUnit, toLitres } = require('./blend');
const { History } = require('./history');
const { TankLearner } = require('./tank');

const W = 1600, H = 520;
const TABS = ['Ethanol', 'Fill-up', 'History', 'Source', 'Find'];
const PG_E = 0, PG_FILL = 1, PG_HIST = 2, PG_SRC = 3, PG_FIND = 4;
const HOUR = 3600 * 1000, DAY = 24 * HOUR;
const MARKS = [10, 30, 50, 85];
const NRC = { 0x11: 'service not supported', 0x12: 'not supported', 0x13: 'wrong length', 0x22: 'conditions not correct',
    0x31: 'not supported (out of range)', 0x33: 'access denied', 0x7F: 'not in this session' };

const isNum = (x) => typeof x === 'number' && isFinite(x);
// what the pump fuel is called on the page (setting pumpName)
const PUMP_NAMES = { pump: 'Pump fuel', 93: '93 octane', 91: '91 octane', 95: '95 (Super)', 98: '98 (Super Plus)' };
function ago(ms) {
    if (!isNum(ms)) return '';
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 60 ? s + ' s ago' : s < 3600 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago';
}

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const num = (k, d) => (isNum(Number(settings.get(k))) ? Number(settings.get(k)) : d);
        /* ---------- volumes: kept in litres (as the car sends them), shown in the unit set ---------- */
        const unit = () => unitOf(settings.get('volumeUnit'));
        /** the tank's size set by hand, in litres (the setting of the unit in use) */
        const tankSet = () => (unit().key === 'gal' ? toLitres(num('tankSizeGal', 15.9), unit()) : num('tankSize', 60));
        /** where the size comes from: 'learned' (Auto, learned), 'waiting' (Auto, not learned yet: the setting), 'set' */
        const tankSource = () => (settings.get('tankMode') === 'manual' ? 'set' : learner.size() ? 'learned' : 'waiting');
        /** the tank's size in litres */
        const tankSize = () => (tankSource() === 'learned' ? learner.size() : tankSet());
        /** litres as the unit's number, with its decimals ("15.9", "60") */
        const vol = (l) => toUnit(l, unit()).toFixed(unit().dec);
        const pumpName = () => PUMP_NAMES[settings.get('pumpName')] || PUMP_NAMES.pump;

        /* ---------- the diagnostic link (reading only) and the reader ---------- */
        // the memory the link may read, all of it bootmod3's: its marker, the control blocks of the builds known
        // (bm3_blocks.js: the finder looks for E% in them, and a place found there is read from them), and the
        // channel's address when set by hand in bm3_ram.js. Nothing else, and never more than 64 bytes a read.
        const memory = [{ target: DME, from: BLK.MARKER, length: 0xFF, piece: 0x40 }]
            .concat(BLK.BLOCKS.map((b) => ({ target: DME, from: b.base, length: BLK.BLOCK_SIZE, piece: 0x40 })));
        if (SET_RAM) memory.push({ target: DME, address: SET_RAM.address, size: SET_RAM.size });
        const link = new ReadOnlyDiag(ctx.signals, log, { memory });
        link.init().then(() => log.info('diagnostic link ready'), (e) => log.warn('diagnostic link: ' + e));
        const READ_MS = 1500;
        // (a link that never answers, e.g. one still starting, counts as no answer after 3 x its timeout)
        const read = (s) => Promise.race([
            link.physical(DME, s.sid, s.data, READ_MS,
                (r) => (r[0] === s.sid + 0x40 && (s.ram || r[1] === s.data[0])) || (r[0] === 0x7F && r[1] === s.sid)),
            new Promise((res) => setTimeout(() => res(null), 3 * READ_MS)),
        ]);
        // (by hand: the DME is still asked, as Auto, so the Source page shows what it says)
        // the setting: 'auto', 'manual' or a source's key; anything else (a choice an older version had) is Auto
        const sourceSet = () => { const s = settings.get('source'); return s === 'manual' || byKey(s) ? s : 'auto'; };
        // (by hand: the DME is still asked, as Auto, so the Source page shows what it says)
        const reader = new EthanolReader(read, { prefer: () => (sourceSet() === 'manual' ? 'auto' : sourceSet()), sources: SOURCES });

        /* ---------- finding E% in bootmod3's memory (bm3find.js): from the value set by hand, right after it's set ---------- */
        const finder = new Bm3Finder((s) => read({ sid: 0x23, data: s.data, ram: true }), { file: path.join(ctx.dataDir, 'bm3find.json'), log }).load();
        function setRam(found) {
            const src = ramSource({ address: hex(found.address), type: found.type, exact: true });
            if (!src) return;
            RAM = src; SOURCES = [RAM].concat(STANDARD);
            reader.sources = SOURCES; reader.reprobe();
        }
        if (!SET_RAM && finder.status().found) setRam(finder.status().found);
        let findTimer = null;
        /** a scan soon after the value set by hand changed (the driver has just read the gauge) */
        function findSoon() {
            if (SET_RAM || finder.status().found || settings.get('source') !== 'manual') return;
            if (findTimer) clearTimeout(findTimer);
            findTimer = setTimeout(async () => {
                findTimer = null;
                if (panic || demo() || !link.available) return;
                const st = await finder.scan(num('manualE', 10));
                if (st.found) {
                    setRam(st.found);
                    settings.set('source', 'auto');          // found: read automatically from now on
                    log.info('E% found in bootmod3\'s memory at ' + hex(st.found.address) + ': reading it');
                }
                redraw();
            }, 15000);
        }

        const history = new History(path.join(ctx.dataDir, 'ethanol-history.json'), { log }).load();
        const learner = new TankLearner(path.join(ctx.dataDir, 'tank.json'), { log }).load();

        /* ---------- demo: no diagnostic link (the emulator), or asked for ---------- */
        const t0 = Date.now();
        const demo = () => {
            const m = settings.get('demo');
            if (m === 'on') return true;
            if (m === 'off' || reader.current()) return false;
            return Date.now() - t0 > 6000 && !link.available;
        };
        const demoValue = (at) => Math.round((48 + 4 * Math.sin(at / 90000) + 2 * Math.sin(at / 23000)) * 10) / 10;
        const demoHistory = (from) => {
            const pts = [], now = Date.now();
            let e = 31;
            for (let at = from; at <= now; at += HOUR) {
                if ((at / DAY | 0) % 4 === 0 && at % DAY < HOUR) e = 25 + ((at / DAY | 0) * 37 % 45);   // a fill-up now and then
                // the last day and a half: the live sample value, so the pages agree
                pts.push([at, now - at < 36 * HOUR ? demoValue(at) : e + Math.sin(at / 7e6)]);
            }
            return pts;
        };

        /* ---------- the fuel in the tank (the cluster's, when the car sends it) ---------- */
        let tankLive = null, tankT = 0, handL = null;
        ctx.signals.watch('de.bmw.infotainment.KombiIF', '1', {
            statusRangeTankStatus: (v) => {
                const l = v && Number(v.fluidLevelFuelTank);
                if (isNum(l) && l > 0 && l < 255) {
                    tankLive = l; tankT = Date.now();
                    if (learner.feed(l, tankT)) redraw();
                }
            },
            // (also read every 10 s: a level that doesn't change may not be sent again, and learning needs it held)
        }, log, { pollMs: 10000 }).then((s) => log.info('tank level ' + (s.error ? 'not available: ' + s.error : 'subscribed')));
        const tankNow = () => {
            const tank = tankSize();
            if (demo()) return { l: 24, live: true, demo: true };
            if (isNum(tankLive) && Date.now() - tankT < 120000) return { l: Math.min(tankLive, tank), live: true };
            return { l: handL !== null ? handL : Math.round(tank / 4), live: false };
        };

        /* ---------- reading: only while the screen shows, and never during Stop all ---------- */
        let shown = false, timer = null, panic = false, busy = false;
        if (ctx.onPanic) ctx.onPanic((on) => { panic = !!on; if (panic) { link.cancel(); log.info('Stop all: not reading'); } });
        async function tick() {
            timer = null;
            if (!shown || panic || busy) return;
            busy = true;
            try {
                if (!demo()) {
                    await reader.poll();
                    // between looks: the finder's candidates read again (live ones show themselves)
                    // the Find page shows every candidate's value now, also once one is found
                    if (page === PG_FIND && finder.status().count && (RAM || finder.status().count === 1)) await finder.watch({ peek: true });
                    if (!RAM && !finder.status().found && finder.status().count > 1) {
                        const fs1 = await finder.watch();
                        if (fs1.found) {                // the one live value: read it from now on
                            setRam(fs1.found);
                            settings.set('source', 'auto');
                            log.info('E% found in bootmod3\'s memory at ' + hex(fs1.found.address) + ' (the one live value): reading it');
                        }
                    }
                    const c = sourceSet() === 'manual' ? { value: num('manualE', 10), at: Date.now() } : reader.current();
                    if (c && c.at > Date.now() - 1000) history.add(c.value, c.at);
                }
            } catch (e) { log.warn('read: ' + (e && e.message || e)); }
            busy = false;
            redraw();
            if (shown && !timer) timer = setTimeout(tick, num('interval', 5) * 1000);
        }
        function show(on) {
            if (on === shown) return;
            shown = on;
            if (on) { if (!timer) timer = setTimeout(tick, 0); } else {
                if (timer) { clearTimeout(timer); timer = null; }
                link.cancel();
                history.flush();
            }
        }
        if (ui.onVisible) ui.onVisible((name, visible) => { if (name === 'MAIN') show(visible); });
        settings.onChange((k) => {
            if (k === 'source') reader.reprobe();
            if (k === 'manualE' || k === 'source') findSoon();
            if (k === 'interval' && timer) { clearTimeout(timer); timer = setTimeout(tick, 0); }
            redraw();
        });
        process.on('exit', () => history.flush());

        /** The E% shown: { value, source, at, demo, manual } or null. */
        const manual = () => sourceSet() === 'manual';
        function reading() {
            if (demo()) return { value: demoValue(Date.now()), source: 'DEMO', at: Date.now(), demo: true };
            if (manual()) return { value: num('manualE', 10), source: 'MANUAL', at: Date.now(), manual: true };
            return reader.current();
        }
        const fromText = (r) => (r.demo ? 'sample data (no diagnostic link)' : r.manual ? 'set by hand' : 'from ' + byKey(r.source).short);
        /** Every source that answered says 0 %: with a sensor fitted, the tune keeps its reading to itself (bootmod3
         * does; the DME's own identifiers then stay at 0). */
        const zeroOnly = () => {
            const ok = SOURCES.map((s) => reader.results[s.key]).filter((x) => x && x.state === 'ok');
            return ok.length > 0 && ok.every((x) => x.value === 0);
        };
        const setManual = () => { settings.set('source', 'manual'); return render(); };
        const stepE = (by) => () => { settings.set('manualE', Math.max(0, Math.min(100, Math.round(num('manualE', 10)) + by))); return render(); };

        /* ---------- Ethanol ---------- */
        function drawEthanol(cv, t) {
            const r = reading(), bottom = G.pageBottom(cv);
            const p = G.panel(cv, t, 24, G.TOP, 760, bottom - G.TOP - 8, 'Ethanol content');
            if (r) {
                const v = r.value, cx = 404;
                const n = String(Math.round(v)), wE = cv.textWidth('E', 64, { font: 'bold' }), wN = cv.textWidth(n, 150, { font: 'num' });
                const x = cx - (wE + 10 + wN) / 2;
                cv.text('E', x, 236, 64, t.dim, { font: 'bold' });
                cv.text(n, x + wE + 10, 252, 150, t.text, { font: 'num' });
                cv.text('% ethanol', cx, 292, 22, t.dim, { align: 'center', font: 'bold' });
                G.bar(cv, t, 64, 322, 680, 60, { value: v, min: 0, max: 100, head: false, ticks: [0].concat(MARKS, [100]),
                    labels: MARKS.map((m) => ({ value: m, text: 'E' + m })) });
                cv.text(fromText(r) + (r.demo || r.manual ? '' : '  ·  ' + ago(Date.now() - r.at)), cx, p.y + p.h - 22, 20, t.dim, { align: 'center' });
                if (r.manual) {
                    // set by hand: from the flex gauge (bootmod3's, MHD's app); in steps of 1 %
                    G.button(cv, t, 64, 400, 120, 64, '-', stepE(-1), { key: 'e-minus' });
                    G.button(cv, t, 624, 400, 120, 64, '+', stepE(1), { key: 'e-plus' });
                    cv.text('Set it to what your flex gauge shows', 404, 444, 20, t.dim, { align: 'center' });
                } else if (zeroOnly() && !r.demo) {
                    cv.text('The DME answers 0 %. Does your flex gauge show more?', 404, 414, 21, t.warn, { align: 'center', font: 'bold' });
                    cv.text('Then your tune keeps the sensor\'s reading to itself (bootmod3 does).', 404, 442, 18, t.dim, { align: 'center' });
                    G.button(cv, t, 254, 462, 300, 56, 'Set by hand', setManual, { key: 'to-manual' });
                }
            } else {
                const tried = SOURCES.some((s) => reader.results[s.key]);
                cv.text(tried ? 'The DME reports no E%' : 'Reading the DME...', 404, 230, 34, tried ? t.warn : t.dim, { align: 'center', font: 'bold' });
                if (tried) {
                    cv.text('Neither identifier 550D nor OBD-II PID 52 answered with a value.', 404, 280, 20, t.dim, { align: 'center' });
                    cv.text('Ignition on? The Source page shows what each one answered.', 404, 310, 20, t.dim, { align: 'center' });
                }
            }

            // right: against the target, the tank, the last 24 hours
            const q = G.panel(cv, t, 800, G.TOP, 776, bottom - G.TOP - 8, 'Your fuel');
            const target = num('target', 30), tank = tankNow();
            const line = (y, label, value, col) => {
                cv.text(label, 824, y, 22, t.dim, { font: 'bold' });
                cv.text(value, 1552, y, 26, col || t.text, { align: 'right', font: 'bold' });
            };
            if (r) {
                const d = Math.round(r.value - target);
                line(G.TOP + 84, 'Target E' + target, d === 0 ? 'on target' : Math.abs(d) + ' % ' + (d > 0 ? 'above' : 'below'), Math.abs(d) <= 3 ? t.ok || t.text : t.warn);
            } else line(G.TOP + 84, 'Target E' + target, '--', t.dim);
            const u = unit().name;
            line(G.TOP + 124, 'In the tank', vol(tank.l) + ' ' + u + ' of ' + vol(tankSize()) + ' ' + u + (tank.live ? '' : ' (not from the car)'), tank.live ? t.text : t.dim);
            const from = Date.now() - DAY;
            const pts = (r && r.demo ? demoHistory(from) : history.since(from)).map((pt) => [(pt[0] - Date.now()) / HOUR, pt[1]]);
            if (pts.length) {
                const ys = pts.map((pt) => pt[1]);
                line(G.TOP + 164, 'Last 24 hours', 'E' + Math.round(Math.min.apply(null, ys)) + ' to E' + Math.round(Math.max.apply(null, ys)));
            } else line(G.TOP + 164, 'Last 24 hours', 'no readings yet', t.dim);
            G.chart(cv, t, 816, G.TOP + 188, 744, q.y + q.h - G.TOP - 200, {
                xMin: -24, xMax: 0, yMin: 0, yMax: 100, xStep: 6, yStep: 25,
                xFmt: (v) => (v === 0 ? 'now' : -v + ' h'), yFmt: (v) => 'E' + v,
                marks: [{ y: target, label: 'target', color: t.accent }],
                series: [{ pts, color: t.accent, fill: 0.16, width: 2.5 }], empty: 'No readings in the last 24 hours',
            });
        }

        /* ---------- Fill-up ---------- */
        function drawFill(cv, t) {
            const r = reading(), tank = tankNow(), size = tankSize(), u = unit(), pn = pumpName();
            const pnIn = pn === PUMP_NAMES.pump ? 'pump fuel' : pn;          // within a sentence
            const nowE = r ? r.value : num('manualE', 10), target = num('target', 30);
            const e85 = num('e85Share', 85), pump = num('pumpShare', 10);
            // how much the tank holds once filled: full, to an amount, or what's in it plus an amount (in the unit shown;
            // not limited to the tank's size: what you choose is what's planned)
            const mode = ['to', 'add'].indexOf(settings.get('fillMode')) >= 0 ? settings.get('fillMode') : 'full';
            const amount = num('fillAmount', 10), nowU = toUnit(tank.l, u), sizeU = toUnit(size, u);
            const endU = mode === 'to' ? amount : mode === 'add' ? nowU + amount : sizeU;
            // (planned in the unit shown: its rounding is the unit's)
            const res = endU > nowU + 0.05 ? plan({ tank: endU, nowL: nowU, nowE, target, e85, pump, pumpName: pnIn })
                : { room: 0, why: 'already ' + nowU.toFixed(u.dec) + ' ' + u.name + ' in the tank' };
            const bottom = G.pageBottom(cv);
            const step = (k, by, lo, hi, d) => () => { settings.set(k, Math.max(lo, Math.min(hi, num(k, d) + by))); return render(); };
            const row = (y, label, value, unit, sub, minus, plus, key) => {
                cv.text(label, 44, y + 30, 24, t.text, { font: 'bold' });
                if (sub) cv.text(sub, 44, y + 56, 18, t.dim);
                cv.text(unit, 536, y + 38, 26, t.dim);
                cv.text(String(value), 524, y + 38, 40, t.text, { font: 'num', align: 'right' });
                if (minus) G.button(cv, t, 590, y + 4, 64, 52, '-', minus, { key: key + '-' });
                if (plus) G.button(cv, t, 666, y + 4, 64, 52, '+', plus, { key: key + '+' });
            };
            G.panel(cv, t, 24, G.TOP, 744, bottom - G.TOP - 8, 'The tank now');
            const src = tankSource();
            const of = ', of ' + vol(size) + ' ' + u.name + (src === 'learned' ? ' (learned)' : '');
            const stepL = toLitres(u.step, u);
            row(G.TOP + 50, 'Fuel in the tank', vol(tank.l), u.name, (tank.demo ? 'sample data' : tank.live ? 'from the car' : 'set by hand (the car sent none)') + of,
                tank.live ? null : () => { handL = Math.max(0, tank.l - stepL); return render(); },
                tank.live ? null : () => { handL = Math.min(size, tank.l + stepL); return render(); }, 'fill-l');
            const byHand = !r || r.manual;
            row(G.TOP + 140, 'Ethanol in it now', Math.round(nowE), '%', r && !r.manual ? (r.demo ? 'sample data' : 'measured, ' + byKey(r.source).short) : 'set by hand' + (r ? '' : ' (no reading)'),
                byHand ? step('manualE', -1, 0, 100, 10) : null, byHand ? step('manualE', 1, 0, 100, 10) : null, 'fill-e');
            row(G.TOP + 230, 'Target', target, '%', 'E' + target + ' = ' + target + ' % ethanol, once filled', step('target', -5, 0, 100, 30), step('target', 5, 0, 100, 30), 'fill-target');
            row(G.TOP + 320, 'E85 at the station', e85, '%', 'often 70 - 85 %, less in winter: see the pump\'s label', step('e85Share', -5, 50, 85, 85), step('e85Share', 5, 50, 85, 85), 'fill-e85');
            cv.text(pn + ': ' + pump + ' % ethanol (Settings)', 44, G.TOP + 418, 18, t.dim);
            const tankText = 'Tank ' + vol(size) + ' ' + u.name + (src === 'learned' ? ', learned from the car'
                : src === 'set' ? ', set in Settings' : ', from Settings until learned: open the app after filling up');
            cv.text(tankText, 44, G.TOP + 444, 18, src === 'waiting' ? t.warn : t.dim);
            if (src === 'learned') {
                G.button(cv, t, 620, G.TOP + 406, 128, 48, 'Relearn', () => { learner.forget(); return render(); }, { key: 'tank-forget', confirm: true });
            }

            const amt = (x) => x.toFixed(u.dec) + ' ' + u.name;
            const title = mode === 'to' ? 'Fill to ' + amt(amount) : mode === 'add' ? 'Add ' + amt(amount) : 'Fill up';
            G.panel(cv, t, 784, G.TOP, 792, bottom - G.TOP - 8, title + (res.room > 0 && mode !== 'add' ? ' (adding ' + amt(res.room) + ')' : ''));
            // full tank / fill to / add, and the amount: here, and in Settings
            const MODES = ['full', 'to', 'add'], NAMES = { full: 'Full tank', to: 'Fill to', add: 'Add' };
            G.button(cv, t, 1176, G.TOP + 6, 196, 48, NAMES[mode], () => { settings.set('fillMode', MODES[(MODES.indexOf(mode) + 1) % 3]); return render(); }, { key: 'fill-mode' });
            if (mode !== 'full') {
                const by = (d) => () => { settings.set('fillAmount', Math.max(1, Math.min(200, Math.round((amount + d) * 10) / 10))); return render(); };
                G.button(cv, t, 1384, G.TOP + 6, 80, 48, '-', by(-u.step), { key: 'fill-amt-' });
                G.button(cv, t, 1472, G.TOP + 6, 80, 48, '+', by(u.step), { key: 'fill-amt+' });
            }
            if (res.room <= 0) { cv.text(res.why || 'the tank is full', 808, G.TOP + 120, 28, t.dim, { font: 'bold' }); return; }
            cv.text('E85', 808, G.TOP + 100, 26, t.dim, { font: 'bold', spacing: 1.5 });
            const w1 = cv.text(res.e85L.toFixed(1), 808, G.TOP + 186, 84, t.text, { font: 'num' });
            cv.text(u.name, 818 + w1, G.TOP + 186, 32, t.dim);
            cv.text(pn.toUpperCase(), 1180, G.TOP + 100, 26, t.dim, { font: 'bold', spacing: 1.5 });
            const w2 = cv.text(res.pumpL.toFixed(1), 1180, G.TOP + 186, 84, t.text, { font: 'num' });
            cv.text(u.name, 1190 + w2, G.TOP + 186, 32, t.dim);
            cv.text('Ends at ' + res.result + ' % ethanol', 808, G.TOP + 250, 28, res.reachable ? t.text : t.warn, { font: 'bold' });
            if (!res.reachable) cv.text(res.why, 808, G.TOP + 282, 20, t.warn);
            if (endU > sizeU + 0.05) cv.text('That is more than the tank\'s ' + amt(sizeU) + ': check the amount.', 808, G.TOP + 320, 18, t.warn);
            else cv.text('Put the E85 in first: it mixes as you fill the rest.', 808, G.TOP + 320, 18, t.dim);
            cv.fillRect(808, G.TOP + 344, 744, 1, withAlpha(t.tick, 0.3));
            cv.text((mode === 'full' ? 'Full' : 'Filled') + ' with E85 only', 808, G.TOP + 384, 22, t.dim, { font: 'bold' });
            cv.text('E' + Math.round(res.e85Only), 1552, G.TOP + 384, 26, t.text, { align: 'right', font: 'bold' });
            cv.text((mode === 'full' ? 'Full' : 'Filled') + ' with ' + pnIn + ' only', 808, G.TOP + 422, 22, t.dim, { font: 'bold' });
            cv.text('E' + Math.round(res.pumpOnly), 1552, G.TOP + 422, 26, t.text, { align: 'right', font: 'bold' });
        }

        /* ---------- History ---------- */
        function drawHistory(cv, t) {
            const days = num('historyDays', 30), from = Date.now() - days * DAY, r = reading(), target = num('target', 30);
            const pts = (r && r.demo ? demoHistory(from) : history.since(from)).map((pt) => [(pt[0] - Date.now()) / DAY, pt[1]]);
            const bottom = G.pageBottom(cv);
            const p = G.panel(cv, t, 24, G.TOP, 1552, bottom - G.TOP - 8, 'Ethanol, last ' + (days === 1 ? '24 hours' : days + ' days') + (r && r.demo ? ' (sample data)' : ''));
            if (pts.length) {
                const ys = pts.map((pt) => pt[1]);
                const stats = [['Lowest', 'E' + Math.round(Math.min.apply(null, ys))], ['Highest', 'E' + Math.round(Math.max.apply(null, ys))],
                    ['Now', r ? 'E' + Math.round(r.value) : '--'], ['Readings', String(pts.length)]];
                stats.forEach((s, i) => {
                    const x = 48 + i * 300;
                    cv.text(s[0].toUpperCase(), x, G.TOP + 76, 18, t.dim, { font: 'bold', spacing: 1.5 });
                    cv.text(s[1], x, G.TOP + 112, 32, t.text, { font: 'bold' });
                });
            }
            const xStep = days <= 1 ? 1 / 4 : days <= 7 ? 1 : days <= 30 ? 5 : days <= 90 ? 15 : 60;
            G.chart(cv, t, 40, G.TOP + 130, 1520, p.y + p.h - G.TOP - 140, {
                xMin: -days, xMax: 0, yMin: 0, yMax: 100, xStep, yStep: 25,
                xFmt: (v) => (v === 0 ? 'now' : days <= 1 ? Math.round(-v * 24) + ' h' : Math.round(-v) + ' d'), yFmt: (v) => 'E' + v,
                marks: [{ y: target, label: 'target E' + target, color: t.accent }],
                series: [{ pts, color: t.accent, fill: 0.16, width: 2.5 }],
                empty: 'No readings yet: they are kept while the app is open',
            });
        }

        /* ---------- Source ---------- */
        function drawSource(cv, t) {
            const bottom = G.pageBottom(cv), p = G.panel(cv, t, 24, G.TOP, 1552, bottom - G.TOP - 8, 'Where E% comes from');
            const linkText = link.available ? 'Diagnostic link ready' : link.error ? 'No diagnostic link: ' + link.error : 'Diagnostic link: waiting';
            cv.text(linkText, 48, G.TOP + 76, 22, link.available ? t.text : t.warn, { font: 'bold', literal: true });
            const using = reader.using ? byKey(reader.using).label : 'none yet';
            const setting = sourceSet(), setText = setting === 'auto' ? 'Auto' : setting === 'manual' ? 'By hand (' + Math.round(num('manualE', 10)) + ' %)' : byKey(setting).label;
            cv.text('Using: ' + (manual() ? 'your setting, by hand' : using) + '  ·  setting: ' + setText, 48, G.TOP + 108, 20, t.dim);
            G.button(cv, t, 1300, G.TOP + 52, 252, 56, 'Check again', () => { reader.reprobe(); link.wake(DME); if (timer) clearTimeout(timer); timer = setTimeout(tick, 0); return render(); }, { key: 'probe' });

            const step = 96;
            SOURCES.forEach((s, i) => {
                const y = G.TOP + 140 + i * step, res = reader.results[s.key];
                cv.fillRect(48, y - 18, 1504, 1, withAlpha(t.tick, 0.3));
                cv.text(s.label, 48, y + 14, 26, t.text, { font: 'bold' });
                const req = (s.sid < 16 ? '0' : '') + s.sid.toString(16).toUpperCase() + ' ' + s.data.map((b) => (b < 16 ? '0' : '') + b.toString(16).toUpperCase()).join(' ');
                cv.text('asks the DME (0x12): ' + req, 48, y + 46, 18, t.dim, { literal: true });
                let state = demo() ? 'not asked (demo data)' : 'not asked yet', col = t.dim;
                if (res) {
                    if (res.state === 'ok') { state = 'answers ' + res.value + ' %'; col = t.ok || t.text; }
                    else if (res.state === 'refused') { state = 'refused: ' + (NRC[res.nrc] || 'NRC ' + res.nrc); col = t.warn; }
                    else if (res.state === 'none') { state = 'no answer'; col = t.warn; }
                    else if (res.state === 'raw') { state = 'answers: set its type (below)'; col = t.text; }
                    else { state = 'unexpected reply'; col = t.warn; }
                }
                if (s.ram && res && res.candidates) {
                    // every way the bytes could be a percentage: the one matching the flex gauge is bm3_ram.js's type
                    const list = res.candidates.map((c) => c.type + ' ' + c.value + '%').join('  ·  ');
                    cv.text('could be: ' + (list || 'no reading in 0-100 %') + (s.type ? '  (type: ' + s.type + ')' : ''), 48, y + 74, 17, t.dim, { literal: true });
                }
                cv.text(state, 1552, y + 14, 26, col, { align: 'right', font: 'bold' });
                if (res) cv.text((res.raw ? 'reply ' + res.raw + '  ·  ' : '') + ago(Date.now() - res.at), 1552, y + 46, 18, t.dim, { align: 'right', literal: true });
                if (s.key === 'OBD52') {
                    const sup = reader.support;
                    const says = !sup ? 'not asked yet' : sup.state === 'ok' ? (sup.pid52 ? 'yes' : 'no (the tune may not have it on)')
                        : sup.state === 'refused' ? 'refused' : sup.state === 'none' ? 'no answer' : 'unexpected reply';
                    cv.text('Listed by the DME as supported (01 40): ' + says + (sup && sup.raw ? '  ·  reply ' + sup.raw : ''), 48, y + 74, 18,
                        sup && sup.state === 'ok' && sup.pid52 ? t.text : t.dim, { literal: true });
                }
            });
            if (!RAM) {
                // finding E% in bootmod3's memory
                const y = G.TOP + 140 + SOURCES.length * step + 6, st = finder.status();
                cv.fillRect(48, y - 18, 1504, 1, withAlpha(t.tick, 0.3));
                cv.text('Find E% in bootmod3\'s memory', 48, y + 14, 26, t.text, { font: 'bold' });
                const head = st.state === 'error' ? st.why : st.state === 'not yet' ? (settings.get('source') === 'manual'
                    ? 'set By hand to your flex gauge now (- then + if it already is): a look 15 s later' : 'set Read E% from to By hand, then to what your flex gauge shows')
                    : st.state === 'none' ? 'no place matched every value: Start again, or set bm3_ram.js'
                    : st.state === 'one' ? 'one place left: confirmed by your next fill-up\'s value'
                    : st.count + ' places match: your next fill-up\'s value narrows them';
                cv.text(head, 1552, y + 14, 22, st.state === 'error' || st.state === 'none' ? t.warn : t.dim, { align: 'right', font: 'bold' });
                const where = (st.rom ? 'bootmod3 build ' + st.rom : 'build not read yet') + (st.base !== null && st.base !== undefined ? '  ·  block ' + hex(st.base) : '')
                    + (st.scans ? '  ·  ' + st.scans + ' looks, E' + Math.round(st.span) + ' apart' : '')
                    + (st.sample.length ? '  ·  e.g. ' + st.sample.slice(0, 3).map((c) => hex(c.address) + ' ' + c.type + ' ' + c.value + '%').join(', ') : '');
                cv.text(where, 48, y + 46, 17, t.dim, { literal: true });
                if (st.scans || st.state === 'error') G.button(cv, t, 1352, y + 30, 200, 40, 'Start again', () => { finder.forget(); return render(); }, { key: 'find-forget', confirm: true });
            }
            cv.text('Reading only, nothing is written. Ignition on: the DME doesn\'t answer while the car sleeps. Close the app while flashing the DME.', 48, p.y + p.h - 20, 18, t.dim);
        }

        /* ---------- Find: bootmod3's candidates, live, to pick the one that follows the flex gauge ---------- */
        function drawFind(cv, t) {
            const bottom = G.pageBottom(cv), st = finder.status();
            const p = G.panel(cv, t, 24, G.TOP, 1552, bottom - G.TOP - 8, 'Find E% in bootmod3\'s memory');
            const pick = (key) => () => {
                const f = finder.pick(key);
                if (f) { setRam(f); settings.set('source', 'auto'); log.info('E% picked in bootmod3\'s memory at ' + hex(f.address)); }
                return render();
            };
            const found = st.found, foundKey = found && st.base !== null && st.base !== undefined ? (found.address - st.base) + ':' + found.type : null;
            if (RAM) {
                const how = !found ? '' : found.picked ? ', picked by you' : found.auto ? ', found by itself' : ', confirmed across fill-ups';
                const r = reader.results.RAM;
                cv.text('Reading E% from ' + RAM.label + ' (' + (RAM.type || 'type not set') + ')' + how
                    + (r && r.state === 'ok' ? ': ' + r.value + ' % now' : ''), 48, G.TOP + 76, 20, t.ok || t.text, { font: 'bold', literal: true });
                G.button(cv, t, 1352, G.TOP + 6, 200, 44, 'Start again', () => { finder.forget(); if (!SET_RAM) { RAM = null; SOURCES = STANDARD; reader.sources = SOURCES; reader.reprobe(); } return render(); }, { key: 'find-reset', confirm: true });
            } else {
                const head = st.state === 'error' ? st.why : st.count === null ? 'Set Read E% from to By hand, then to what your flex gauge shows (- then + if it already does).'
                    : 'Picked by itself when exactly one moves like a sensor (about a minute with the app open). Or Use the one that follows your gauge.';
                cv.text(head, 48, G.TOP + 76, 18, st.state === 'error' ? t.warn : t.dim, { literal: true });
            }
            if (st.count) {
                cv.text('bootmod3 build ' + st.rom + '  ·  block ' + hex(st.base) + '  ·  ' + st.count + ' places'
                    + (typeof finder.s.e === 'number' ? ' read like E' + Math.round(finder.s.e) : ' match') + ', their values now', 48, G.TOP + 104, 17, t.dim, { literal: true });
            }
            // every candidate, two to a row, value now, live or steady; Use until one is found. More than fit:
            // the list scrolls (a finger dragged on it or the controller turned on it: ctx.onScroll below)
            // the one being read first, then the rest in the finder's order
            const all = finder.ranked(), list = all.filter((c) => c.key === foundKey).concat(all.filter((c) => c.key !== foundKey)), H = 50, y0 = G.TOP + 124, hBox = bottom - 16 - y0, rows = Math.ceil(list.length / 2);
            findBox = { h: hBox, total: rows * H };
            findScroll = Math.max(0, Math.min(Math.max(0, findBox.total - hBox), findScroll));
            cv.clip(24, y0, 1552, hBox);
            const first = Math.floor(findScroll / H);
            list.slice(first * 2, (first + Math.ceil(hBox / H) + 1) * 2).forEach((c, k) => {
                const i = first * 2 + k, x = 48 + (i % 2) * 764, y = y0 + 4 + Math.floor(i / 2) * H - findScroll, mine = c.key === foundKey;
                if (!cv.own && (y < y0 || y + H > y0 + hBox)) return;     // drawn in software: no clip, so no cut rows
                cv.fillRect(x, y, 740, 1, withAlpha(t.tick, 0.3));
                cv.text(hex(c.address) + ' ' + c.type, x, y + 32, 19, mine ? t.ok || t.text : t.text, { font: 'bold', literal: true });
                cv.text(typeof c.now === 'number' ? c.now.toFixed(2) + ' %' : '--', x + 380, y + 32, 21, t.text, { align: 'right', font: 'bold' });
                const how = mine ? 'reading this' : c.moves ? 'live: ' + c.min + ' to ' + c.max : c.fraction ? 'steady, a fraction' : 'steady';
                cv.text(how, x + 396, y + 32, 15, mine || c.moves ? t.text : t.dim);
                // a Use button only where it shows whole (no tap on a half-hidden one)
                if (!RAM && y + 5 >= y0 && y + 45 <= y0 + hBox) G.button(cv, t, x + 636, y + 5, 100, 40, 'Use', pick(c.key), { key: 'pick-' + c.key, confirm: true });
            });
            cv.noclip();
            if (findBox.total > hBox) {
                const bh = Math.max(40, hBox * hBox / findBox.total), by = y0 + (hBox - bh) * (findScroll / (findBox.total - hBox));
                const bar = { x: 1580, y: by, w: 6, h: bh };
                cv.roundRect(bar.x, bar.y, bar.w, bar.h, 3, withAlpha('#ffffff', 0.3));
                const shownTo = Math.min(list.length, Math.floor((findScroll + hBox) / H) * 2);
                cv.text((first * 2 + 1) + '-' + shownTo + ' of ' + list.length + ', drag or turn to scroll', 1552, G.TOP + 104, 15, t.dim, { align: 'right', literal: true });
                cv.scroll = { y: y0, bar };
            }
        }

        /* ---------- frame ---------- */
        let page = 0;
        // the Find page's list, when it holds more than fit (drawFind sets the box)
        let findScroll = 0, findBox = { h: 0, total: 0 };
        if (ctx.onScroll) ctx.onScroll((dy) => {
            if (page !== PG_FIND) return false;
            const max = Math.max(0, findBox.total - findBox.h), was = findScroll;
            findScroll = Math.max(0, Math.min(max, findScroll + dy));
            if (findScroll !== was) redraw();
            return findScroll !== was;
        });
        async function render() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            if (page === PG_E) drawEthanol(cv, t);
            else if (page === PG_FILL) drawFill(cv, t);
            else if (page === PG_HIST) drawHistory(cv, t);
            else if (page === PG_FIND) drawFind(cv, t);
            else drawSource(cv, t);
            G.frame(cv, t, TABS, page, [demo() && { text: 'DEMO' }]);
            await ui.image('MAIN_GFX', cv);
        }
        function redraw() { if (shown) render().catch((e) => log.error('render', e)); }

        let lastDraw = 0;
        ctx.loop('MAIN', 4, () => {
            show(true);
            if (Date.now() - lastDraw < 1000) return Promise.resolve();      // the values change every few seconds
            lastDraw = Date.now();
            return render();
        }, { maxFps: 10 });
        ui.onClick('BTN_PAGE', () => { page = (page + 1) % TABS.length; return render(); });
        ui.onClick('BTN_PROBE', () => { reader.reprobe(); link.wake(DME); if (timer) clearTimeout(timer); timer = setTimeout(tick, 0); });
        ctx.onTab((i) => { page = i; return render(); });
        if (ctx.onLayout) ctx.onLayout(redraw);
        if (ui.isVisible && ui.isVisible('MAIN')) show(true);
        await render();
        log.info('Flex Fuel ready');
    },
});

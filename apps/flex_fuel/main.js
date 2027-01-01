'use strict';
// SPDX-License-Identifier: MIT
/**
 * Flex Fuel - the ethanol content of the fuel (E%), as the engine unit (DME) reports it from a flex fuel kit's
 * sensor (MHD's, bootmod3's, or any kit that feeds the DME: read the same way for every tune).
 *
 * The pages, drawn in the theme picked (Settings > App theme):
 *   Ethanol   E% big, on a 0-100 bar with E10 / E30 / E50 / E85 marked; the target; the fuel in the tank; the
 *             last 24 hours
 *   Fill-up   how much E85 and pump fuel (93, ...) take a full tank to the target, from the E% measured now and
 *             the fuel in the tank, in litres or US gallons (setting). The tank's size: set by hand, or (Auto)
 *             learned from the fuel level the car reports after a fill-up (tank.js: the car reports no size)
 *   History   E% over the last days (setting), lowest, highest
 *   Source    what each way of reading E% answered (DME identifier 550D, OBD-II PID 52), raw bytes included,
 *             and whether the DME lists PID 52 as supported: which one a tune fills differs, so this page says
 *             which works on this car
 *   Find      the finder for bootmod3's memory (bm3find.js)
 *   Ready     ready for a hard pull or not, and why (sendcheck.js)
 *   Pulls     a verdict after each pull (pullguard.js)
 *   Stations  what each station's fuel really holds (stations.js)
 *
 * In the modern theme Ready is a view of Pulls and Find one of Reading (Source), and Pulls, Stations, History and Reading
 * each have a setting of their own (the pulls and the fill-ups are recorded either way); Reading also opens from the
 * Ethanol page while no E% is read.
 *
 * READ ONLY. It talks to the DME through kit/readonly-diag.js, which refuses everything but reading requests
 * (22 ReadDataByIdentifier, 01 OBD current data, 23 only inside bootmod3's own memory listed below) before they
 * leave the head unit: no writes, no sessions. It reads only while its screen is shown, every few seconds (setting), and stops at once when
 * Stop all (kit/panic.js) is pressed. Close the app while flashing the DME (any diagnostic traffic during a
 * flash is best avoided).
 *
 * Demo: without a diagnostic link (the emulator) it shows sample data, marked DEMO (setting "demo").
 */
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { modern } = require('./kit/design');
const K = require('./kit/look');
const { withAlpha } = require('./kit/canvas');
const { ReadOnlyDiag } = require('./kit/readonly-diag');
const { SOURCES: STANDARD, DME, EthanolReader, ramSource } = require('./ethanol');
const BLK = require('./bm3_blocks');
const { Bm3Finder, hex } = require('./bm3find');
// bootmod3's RAM channel: its address set in bm3_ram.js, or found by bm3find.js (useRam()); asked first
const SET_RAM = (() => { try { return ramSource(require('./bm3_ram')); } catch (e) { return null; } })();
let RAM = SET_RAM;
let SOURCES = RAM ? [RAM].concat(STANDARD) : STANDARD;
const byKey = (key) => SOURCES.filter((s) => s.key === key)[0] || null;
const { plan, unitOf, toUnit, toLitres } = require('./blend');
const { History } = require('./history');
const { TankLearner } = require('./tank');

const W = 1600, H = 520;
const CLASSIC = { ethanol: 'Ethanol', fill: 'Fill-up', history: 'History', source: 'Source', find: 'Find', ready: 'Ready', pulls: 'Pulls', stations: 'Stations' };
const MODERN = { ethanol: 'Ethanol', fill: 'Fill-up', pulls: 'Pulls', stations: 'Stations', history: 'History', source: 'Reading' };
const GO = '#2fd27a';
const SC = require('./sendcheck');
const ST = require('./stations');
const { Position } = require('./position');
const PG = require('./pullguard');
const parkedWatch = require('./kit/parked').watch;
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
        // the theme's pages: all of them (classic), or the two main ones and those switched on (modern, where Ready is a
        // view of Pulls and Find one of Reading)
        const names = () => (modern() ? MODERN : CLASSIC);
        const wants = { pulls: () => settings.get('pullPage') === true, stations: () => settings.get('stationPage') === true, history: () => settings.get('historyPage') === true,
            source: () => settings.get('sourcePage') === true || page === 'source' };
        const pages = () => Object.keys(names()).filter((k) => !modern() || !wants[k] || wants[k]());
        let page = 'ethanol', pullView = 'ready', sourceView = 'source', pagesOf = modern();
        /** Another theme: the same page there; one that is no longer there: the first. */
        const settle = () => {
            if (pagesOf !== modern()) {
                pagesOf = modern();
                if (pagesOf) {
                    if (page === 'source' || page === 'find') { sourceView = page; page = 'source'; }
                    if (page === 'ready' || page === 'pulls') { pullView = page === 'ready' ? 'ready' : 'last'; page = 'pulls'; }
                } else if (page === 'source') page = sourceView;
                else if (page === 'pulls' && pullView === 'ready') page = 'ready';
            }
            if (pages().indexOf(page) < 0) page = 'ethanol';
        };
        /** The finder's places on the page, each with its value now. */
        const onFind = () => (modern() ? page === 'source' && sourceView === 'find' : page === 'find');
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
        if (SET_RAM) [SET_RAM, SET_RAM.copy].forEach((m) => { if (m) memory.push({ target: DME, address: m.address, size: m.size }); });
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
        const reader = new EthanolReader(read, { prefer: () => (sourceSet() === 'manual' ? 'auto' : sourceSet()), sources: SOURCES, looking: () => instead() && !RAM });

        /* ---------- finding E% in bootmod3's memory (bm3find.js): from the value set by hand, right after it's set ---------- */
        const finder = new Bm3Finder((s) => read({ sid: 0x23, data: s.data, ram: true }), { file: path.join(ctx.dataDir, 'bm3find.json'), log }).load();
        const setAt = SET_RAM ? SET_RAM.address : null;
        /** The channel read from now on: the one set in bm3_ram.js, the one found, or none (bm3find.js place()). */
        function useRam() {
            const at = finder.place(setAt);
            RAM = at === 'set' ? SET_RAM : at ? ramSource({ address: hex(at.address), type: at.type, exact: true }) : null;
            SOURCES = RAM ? [RAM].concat(STANDARD) : STANDARD;
            reader.setSources(SOURCES);
        }
        useRam();
        /** looking for the place instead of the one set in bm3_ram.js */
        const instead = () => setAt !== null && finder.place(setAt) !== 'set';
        const findAgain = () => { if (setAt !== null) finder.lookAgain(setAt); else finder.forget(); useRam(); return render(); };
        const backToSet = () => { finder.forget(); useRam(); settings.set('source', 'auto'); return render(); };
        let findTimer = null, findPending = false;
        /** a scan soon after the value set by hand changed (the driver has just read the gauge) */
        function findSoon() {
            if (RAM || settings.get('source') !== 'manual') return;
            if (findTimer) clearTimeout(findTimer);
            findTimer = setTimeout(async () => {
                findTimer = null;
                if (panic || demo() || !link.available) return;
                // only while the screen shows (the app's rule): left before the scan, it runs when the screen is back
                if (!shown) { findPending = true; return; }
                const st = await finder.scan(num('manualE', 10));
                if (st.found) {
                    useRam();
                    settings.set('source', 'auto');          // found: read automatically from now on
                    log.info('E% found in bootmod3\'s memory at ' + hex(st.found.address) + ': reading it');
                }
                redraw();
            }, 15000);
        }

        const history = new History(path.join(ctx.dataDir, 'ethanol-history.json'), { log }).load();
        // Station Truth (stations.js): every fill-up the tank learner sees, measured once the new fuel reaches the sensor
        const stations = new ST.StationLog(path.join(ctx.dataDir, 'stations.json'), { log }).load();
        // the car's GPS fix (the navigation's positioning service, read only): the station of a fill-up is the place
        const position = new Position();
        let gpsLogged = false;
        const gps = (field) => (v) => { if (position.feed(field, v) && !gpsLogged) { gpsLogged = true; log.info('GPS: fix received (' + field + ')'); } };
        const watchGps = () => ctx.signals.watch('de.bmw.infotainment.navigation.positioning.Positioning', 'Main_Instance', {
            currentLocation: gps('currentLocation'), rawPositionData: gps('rawPositionData'),
        }, log, { pollMs: 5000 }).then((r) => { log.info('GPS ' + (r.error ? 'not available: ' + r.error : 'subscribed')); return r; });
        const learner = new TankLearner(path.join(ctx.dataDir, 'tank.json'), {
            log, onFill: (f) => { if (!demo()) { stations.fill(Object.assign({}, f, { pos: parked.moving() ? null : position.fix(10 * 60000) })); redraw(); } },
        }).load();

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
        // (the instrument cluster is only talked to while this screen shows: in the background it disturbs other apps)
        let kombiSub = null;
        const watchKombi = (on) => {
            if (!on) { if (kombiSub) { const w = kombiSub; kombiSub = null; w.then((r) => r && r.shutdown && r.shutdown()).catch(() => {}); } return; }
            if (kombiSub) return;
            kombiSub = Promise.resolve(ctx.signals.watch('de.bmw.infotainment.KombiIF', '1', {
                statusRangeTankStatus: (v) => {
                    const l = v && Number(v.fluidLevelFuelTank);
                    if (isNum(l) && l > 0 && l < 255) {
                        tankLive = l; tankT = Date.now();
                        if (learner.feed(l, tankT)) redraw();
                    }
                },
                // (also read every 10 s: a level that doesn't change may not be sent again, and learning needs it held)
            }, log, { pollMs: 10000 })).then((s) => { log.info('tank level ' + (s.error ? 'not available: ' + s.error : 'subscribed')); return s; },
                (e) => { log.warn('tank level: ' + (e && e.message || e)); return null; });
        };
        const tankNow = () => {
            const tank = tankSize();
            if (demo()) return { l: 24, live: true, demo: true };
            if (isNum(tankLive) && Date.now() - tankT < 120000) return { l: Math.min(tankLive, tank), live: true };
            return { l: handL !== null ? handL : Math.round(tank / 4), live: false };
        };

        /* ---------- Pull Guard: the engine unit read through every full-throttle pull, then a verdict (pullguard.js) ---------- */
        const parked = parkedWatch(ctx, log);
        // driving after a fill-up counts towards the new fuel reaching the sensor (Station Truth), screen or not
        setInterval(() => { if (parked.moving()) stations.drive(10000); }, 10000);
        const guard = new PG.PullGuard({
            // (one request at a time on the link, as every read; never longer than 1.2 s)
            // (a request still queued when the 1.2 s are up is dropped, so it can't hold up the pull's next read)
            read: (dids) => {
                let timer = null;
                const late = new Promise((res) => { timer = setTimeout(() => { link.cancel(); res(null); }, 1200); });
                return Promise.race([link.readMany(DME, dids, 600).then((r) => { clearTimeout(timer); return r; }), late]);
            },
            file: path.join(ctx.dataDir, 'pulls.json'), log,
            context: () => sendFeed().snapshot(),           // Send Check's gates as the pull began: its lessons
            onBegin: () => link.cancel(),                   // the E% reads still queued go: the pull's reads come first
        });
        // the car's own broadcasts start and end a pull (nothing asked); the engine unit is read only while this screen
        // shows, not in Stop all, not in the demo, and with the setting on
        const pullsOn = () => settings.get('pullGuard') !== false;
        const guardOn = () => pullsOn() && shown && !panic && !demo() && link.available;
        const feedGuard = (x) => {
            guard.enabled = guardOn();
            // (the E% kept with a pull that may start now: none can while Pull Guard is off, e.g. the screen hidden;
            // signal() below still runs, so the full load is learned as before)
            if (!guard.active && guard.enabled) { const r = reading(); guard.e = r ? { value: r.value, source: r.source } : null; }
            const was = guard.active;
            guard.signal(x);
            if (was !== guard.active) redraw();
        };
        // the engine's torque starts and ends a pull (pullguard.js; the pedal broadcast's scaling is unknown): Nm as
        // Redline and Warm-Up read it, raw x 0.5 - 1023.5, 4095 and above no value
        const watchTorque = () => ctx.signals.watch('de.bmw.infotainment.drivingexcitement.FES', '1', {
            statusActualValueTorque2: (v) => { const r = v && Number(v.actualValueTorqueCrankshaft); if (isNum(r) && r < 4095) feedGuard({ torque: r * 0.5 - 1023.5 }); },
        }, log).then((s) => { log.info('pull guard: engine torque ' + (s.error ? 'not available: ' + s.error : 'subscribed')); return s; });
        setInterval(() => guard.saveFull(), 5 * 60000);       // the full load it learns, kept now and then
        const watchEngine = () => ctx.signals.watch('de.bmw.infotainment.vehicle.CDS', '1', {
            statusEngineSpeed2: (v) => { const r = v && Number(v.actualValueRPMEngineCrankshaft); if (isNum(r) && r !== 65535) feedGuard({ rpm: r * 0.25 }); },
            // oil and coolant, as Warm-Up reads them (+ -48, 255 none): Send Check
            statusEngineTemperature: (v) => {
                const o = v && v.temperatureEngineOilDrive, c = v && v.temperatureEngineDrive;
                send.update({ oil: isNum(o) && o !== 255 ? o - 48 : null, coolant: isNum(c) && c !== 255 ? c - 48 : null });
            },
        }, log, { pollMs: 10000 }).then((s) => { log.info('pull guard: engine speed ' + (s.error ? 'not available: ' + s.error : 'subscribed')); return s; });

        /* ---------- Send Check (sendcheck.js): READY or WAIT for a hard pull, and why ---------- */
        const send = new SC.SendCheck();
        const watchOutside = () => ctx.signals.watch('de.bmw.infrastructure.EnvironmentalInformation', '1', {
            ExteriorTemperature: (v) => { const r = v && v.temperatureExterior; if (isNum(r) && r !== 255) send.update({ outside: r * 0.5 - 40 }); },
        }, log).then((s) => { log.info('send check: outside temperature ' + (s.error ? 'not available: ' + s.error : 'subscribed')); return s; });
        watchGps(); watchTorque(); watchEngine(); watchOutside();
        // tyres against the car's own targets (as Warm-Up reads them): only while the screen shows
        const tyreP = {}, tyreT = {};
        const tyreKey = (o, pre, k) => { const r = o && o[pre + k + 'H']; return isNum(r) && r > 0 && r < 65532 ? r : null; };
        let tyreSub = null;
        function watchTyres(on) {
            if (on && !tyreSub) {
                tyreSub = Promise.resolve(ctx.signals.watch('de.bmw.infotainment.vehicle.TPMS', '1', {
                    statusTyrePressure: (v) => ['FL', 'FR', 'RL', 'RR'].forEach((k) => { tyreP[k] = tyreKey(v, 'actualValuePressureTyre', k); }),
                    statusTargetTyrePressure: (v) => ['FL', 'FR', 'RL', 'RR'].forEach((k) => { tyreT[k] = tyreKey(v, 'targetPressureTyre', k); }),
                }, log, { pollMs: 10000 })).catch((e) => { log.warn('tyres: ' + (e && e.message || e)); return null; });
            }
            if (!on && tyreSub) { const w = tyreSub; tyreSub = null; w.then((r) => r && r.shutdown && r.shutdown()).catch(() => {}); }
        }
        let iat = null, iatAt = 0;          // the DME's intake air (580F), read with E% while the screen shows
        /** everything Send Check weighs, now; in the demo a warm car whose blend is still settling */
        function sendFeed() {
            if (demo()) {
                const d = new SC.SendCheck({ now: () => 1e12 });
                d.update({ oil: 96, coolant: 92, outside: 14, iat: 31, e: 52, target: num('target', 30) + 20, blendSettling: true, blendLeftMin: 3,
                    lastPull: guardDemoLast(), tyres: { FL: 1, FR: 0.99, RL: 0.98, RR: 0.99 } });
                d.hotSince = 1e12 - SC.HOT_MS;
                return d;
            }
            const f = stations.pending(), r = reading();
            const tyres = {};
            ['FL', 'FR', 'RL', 'RR'].forEach((k) => { if (isNum(tyreP[k]) && isNum(tyreT[k])) tyres[k] = tyreP[k] / tyreT[k]; });
            return send.update({
                iat: Date.now() - iatAt < 60000 ? iat : null,
                e: r && !r.manual ? r.value : null, target: num('target', 30),
                blendSettling: !!(f && f.state === 'waiting' && Date.now() - f.at < 24 * 3600000),
                blendLeftMin: f ? Math.ceil(Math.max(0, ST.DRIVE_MS - f.driven) / 60000) : null,
                lastPull: guard.history[0] || null, tyres,
            });
        }
        const guardDemoLast = () => ({ at: 1e12 - 3600000, level: 'ok', reasons: [] });

        /* ---------- reading: only while the screen shows, and never during Stop all ---------- */
        let shown = false, timer = null, panic = false, busy = false;
        if (ctx.onPanic) ctx.onPanic((on) => { panic = !!on; if (panic) { if (guard.active) guard.end(Date.now()); link.cancel(); log.info('Stop all: not reading'); } });
        async function tick() {
            timer = null;
            if (!shown || panic || busy) return;
            busy = true;
            try {
                // (during a pull the link is Pull Guard's)
                if (!demo() && !guard.active) {
                    await reader.poll();
                    // between looks: the finder's candidates read again (live ones show themselves)
                    // the Find page shows every candidate's value now, also once one is found
                    if (onFind() && finder.status().count && (RAM || finder.status().count === 1)) await finder.watch({ peek: true });
                    if (!RAM && !finder.status().found && finder.status().count > 1) {
                        const fs1 = await finder.watch();
                        if (fs1.found) {                // the one live value: read it from now on
                            useRam();
                            settings.set('source', 'auto');
                            log.info('E% found in bootmod3\'s memory at ' + hex(fs1.found.address) + ' (the one live value): reading it');
                        }
                    }
                    // (the channel just found: its reading comes with the next look)
                    const cur = reader.current();
                    if (cur && cur.at > Date.now() - 1000 && sourceSet() !== 'manual') stations.reading(cur.value, cur.at);
                    // the intake air for Send Check (one short request with the E% one)
                    if (pullsOn() && !guard.active) {
                        const f = PG.decode(await Promise.race([link.readMany(DME, [0x580F], 600), new Promise((res) => setTimeout(() => res(null), 1200))]));
                        if (isNum(f.iat)) { iat = f.iat; iatAt = Date.now(); }
                    }
                    const c = sourceSet() === 'manual' ? { value: num('manualE', 10), at: Date.now() } : cur;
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
            watchTyres(on);
            watchKombi(on);
            if (!on && guard.active) guard.end(Date.now());     // (the screen went: the pull's reading stops, what it has counts)
            if (on && findPending) { findPending = false; findSoon(); }
            if (on) { if (!timer) timer = setTimeout(tick, 0); } else {
                if (timer) { clearTimeout(timer); timer = null; }
                link.cancel();
                history.flush();
            }
        }
        if (ui.onVisible) ui.onVisible((name, visible) => { if (name === 'MAIN') show(visible); });
        settings.onChange((k) => {
            if (k === 'pullGuard' && !pullsOn() && guard.active) guard.end(Date.now());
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
        const fromText = (r) => (r.demo ? 'Sample data' : r.manual ? 'Set by hand' : K.fill('From {n}', { n: byKey(r.source).short }) + '  ·  ' + ago(Date.now() - r.at));
        /** Every source that answered says 0 %: with a sensor fitted, the tune keeps its reading to itself (bootmod3
         * does; the DME's own identifiers then stay at 0). */
        const zeroOnly = () => {
            const ok = SOURCES.map((s) => reader.results[s.key]).filter((x) => x && x.state === 'ok');
            return ok.length > 0 && ok.every((x) => x.value === 0);
        };
        /** Why bootmod3's channel isn't believed (its two copies apart, or no percentage there), or null. */
        const ramOff = () => {
            const x = RAM && !demo() && reader.results.RAM;
            return !x ? null : x.state === 'mismatch' ? 'bootmod3\'s two E% copies disagree (' + x.first + ' and ' + (x.copy === null ? 'no %' : x.copy) + ').'
                : x.state === 'bad' ? 'bootmod3\'s E% address holds no percentage.' : null;
        };
        const setManual = () => { settings.set('source', 'manual'); return render(); };
        const openSource = () => { page = 'source'; sourceView = 'source'; return render(); };

        /* ---------- the classic theme's pages (design.js) ---------- */
        const classic = (() => {
            const stepE = (by) => () => { settings.set('manualE', Math.max(0, Math.min(100, Math.round(num('manualE', 10)) + by))); return render(); };
            const fromText = (r) => (r.demo ? 'sample data (no diagnostic link)' : r.manual ? 'set by hand' : 'from ' + byKey(r.source).short);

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
                    } else if (ramOff()) {
                        cv.text(ramOff(), 404, 414, 21, t.warn, { align: 'center', font: 'bold' });
                        cv.text('A bootmod3 update may have moved it: Find page, Find again.', 404, 442, 18, t.dim, { align: 'center' });
                    } else if (zeroOnly() && !r.demo) {
                        cv.text('The DME answers 0 %. Does your flex gauge show more?', 404, 414, 21, t.warn, { align: 'center', font: 'bold' });
                        cv.text('Then your tune keeps the sensor\'s reading to itself (bootmod3 does).', 404, 442, 18, t.dim, { align: 'center' });
                        G.button(cv, t, 254, 462, 300, 56, 'Set by hand', setManual, { key: 'to-manual' });
                    }
                } else {
                    const tried = SOURCES.some((s) => reader.results[s.key]);
                    const look = instead() && !RAM;
                    cv.text(look ? 'Looking for E%' : tried ? 'The DME reports no E%' : 'Reading the DME...', 404, 230, 34, tried ? t.warn : t.dim, { align: 'center', font: 'bold' });
                    if (tried) {
                        const off = ramOff();
                        cv.text(off || (look ? 'Set it by hand to what your flex gauge shows now: the app then' : RAM ? 'bootmod3\'s E% channel didn\'t answer.' : 'Neither identifier 550D nor OBD-II PID 52 answered with a value.'), 404, 280, 20, off ? t.warn : t.dim, { align: 'center' });
                        cv.text(off ? 'A bootmod3 update may have moved it: Find page, Find again.' : look ? 'finds the new place in bootmod3\'s memory (Find page).' : 'Ignition on? The Source page shows what each one answered.', 404, 310, 20, t.dim, { align: 'center' });
                        G.button(cv, t, 254, 350, 300, 56, 'Set by hand', setManual, { key: 'to-manual' });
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
                        else if (res.state === 'mismatch') { state = 'copies disagree: ' + res.first + ' / ' + (res.copy === null ? 'no %' : res.copy); col = t.warn; }
                        else if (res.state === 'raw') { state = 'answers: set its type (below)'; col = t.text; }
                        else { state = 'unexpected reply'; col = t.warn; }
                    }
                    if (s.copy) {
                        const c = !res || res.copy === undefined ? 'not compared yet' : res.state === 'mismatch' ? 'reply ' + res.copyRaw + ': not the same, so neither is used'
                            : res.copy === null ? 'no answer' : res.copy + ' %, agrees';
                        cv.text('second copy at ' + hex(s.copy.address) + ': ' + c, 48, y + 74, 17, res && res.state === 'mismatch' ? t.warn : t.dim, { literal: true });
                    } else if (s.ram && res && res.candidates) {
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
                        : st.state === 'none' ? 'no place matched every value: Start again'
                        : st.state === 'one' ? 'one place left: confirmed by your next fill-up\'s value'
                        : st.count + ' places match: your next fill-up\'s value narrows them';
                    cv.text(head, 1552, y + 14, 22, st.state === 'error' || st.state === 'none' ? t.warn : t.dim, { align: 'right', font: 'bold' });
                    const where = (st.rom ? 'bootmod3 build ' + st.rom : 'build not read yet') + (st.base !== null && st.base !== undefined ? '  ·  block ' + hex(st.base) : '')
                        + (st.scans ? '  ·  ' + st.scans + ' looks, E' + Math.round(st.span) + ' apart' : '')
                        + (st.sample.length ? '  ·  e.g. ' + st.sample.slice(0, 3).map((c) => hex(c.address) + ' ' + c.type + ' ' + c.value + '%').join(', ') : '');
                    cv.text(where, 48, y + 46, 17, t.dim, { literal: true });
                    if (st.scans || st.state === 'error') G.button(cv, t, 1352, y + 30, 200, 40, 'Start again', findAgain, { key: 'find-forget', confirm: true });
                }
                cv.text('Reading only, nothing is written. Ignition on: the DME doesn\'t answer while the car sleeps. Close the app while flashing the DME.', 48, p.y + p.h - 20, 18, t.dim);
            }

            /* ---------- Find: bootmod3's candidates, live, to pick the one that follows the flex gauge ---------- */
            function drawFind(cv, t) {
                const bottom = G.pageBottom(cv), st = finder.status();
                const p = G.panel(cv, t, 24, G.TOP, 1552, bottom - G.TOP - 8, 'Find E% in bootmod3\'s memory');
                const pick = (key) => () => {
                    const f = finder.pick(key);
                    if (f) { useRam(); settings.set('source', 'auto'); log.info('E% picked in bootmod3\'s memory at ' + hex(f.address)); }
                    return render();
                };
                const found = st.found, foundKey = found && st.base !== null && st.base !== undefined ? (found.address - st.base) + ':' + found.type : null;
                if (RAM) {
                    const how = !found ? '' : found.picked ? ', picked by you' : found.auto ? ', found by itself' : ', confirmed across fill-ups';
                    const r = reader.results.RAM, off = ramOff();
                    cv.text(off ? off + ' Find again looks for the new place.' : 'Reading E% from ' + RAM.label + ' (' + (RAM.type || 'type not set') + ')' + how
                        + (r && r.state === 'ok' ? ': ' + r.value + ' % now' : ''), 48, G.TOP + 76, 20, off ? t.warn : t.ok || t.text, { font: 'bold', literal: true });
                    G.button(cv, t, 1352, G.TOP + 6, 200, 44, instead() || setAt === null ? 'Start again' : 'Find again', findAgain, { key: 'find-reset', confirm: true });
                } else {
                    const head = st.state === 'error' ? st.why : st.count === null ? 'Set Read E% from to By hand, then to what your flex gauge shows (- then + if it already does).'
                        : 'Picked by itself when exactly one moves like a sensor (about a minute with the app open). Or Use the one that follows your gauge.';
                    cv.text(head, 48, G.TOP + 76, 18, st.state === 'error' ? t.warn : t.dim, { literal: true });
                }
                // looked for instead of the address in bm3_ram.js: the way back to it
                if (instead()) G.button(cv, t, 1072, G.TOP + 6, 264, 44, 'Use ' + hex(setAt), backToSet, { key: 'find-back', confirm: true });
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

            /* ---------- Pulls (Pull Guard) ---------- */
            const LEVEL = { ok: 'OK', watch: 'WATCH', stop: 'STOP', unknown: 'NO VERDICT' };
            function drawPulls(cv, t) {
                const bottom = G.pageBottom(cv), pulls = demo() ? demoPulls() : guard.history, last = pulls[0];
                const col = (lv) => (lv === 'stop' ? t.crit : lv === 'watch' ? t.warn : lv === 'ok' ? '#2fd27a' : t.dim);
                G.panel(cv, t, 24, G.TOP, 740, bottom - G.TOP - 8, guard.active ? 'Reading the pull' : 'Last pull');
                if (guard.active) {
                    cv.text('READING', 48, G.TOP + 170, 96, t.accent, { font: 'bold' });
                    cv.text('keep it pinned · ' + (guard.pull ? guard.pull.frames.length : 0) + ' readings so far', 48, G.TOP + 220, 24, t.dim);
                } else if (!last) {
                    cv.text('No pull yet', 48, G.TOP + 130, 40, t.text, { font: 'bold' });
                    ['With this screen open, floor it above 2000 rpm (full-load torque),', 'in 3rd or 4th on a clear road, then lift: the engine unit is read', 'through the pull and the verdict shows here: knock, a cylinder',
                        'pulling timing, lean, rail and low pressure fuel, overboost, heat.',
                        settings.get('pullGuard') === false ? 'Pull Guard is off (Settings).' : link.available ? '' : 'Waiting for the diagnostic link.']
                        .forEach((l, i) => cv.text(l, 48, G.TOP + 180 + i * 32, 21, i === 4 ? t.warn : t.dim, { literal: true }));
                } else {
                    cv.text(LEVEL[last.level] || last.level, 48, G.TOP + 168, 104, col(last.level), { font: 'bold' });
                    const d = new Date(last.at), p2 = (n) => String(n).padStart(2, '0');
                    cv.text(last.rpm0 + '-' + last.rpm1 + ' rpm  ·  ' + (isNum(last.e) ? 'E' + last.e : 'E?') + '  ·  ' + (last.ms / 1000).toFixed(1) + ' s  ·  '
                        + p2(d.getHours()) + ':' + p2(d.getMinutes()) + '  ·  ' + last.n + ' readings', 48, G.TOP + 210, 22, t.dim, { literal: true });
                    const rs = last.reasons.length ? last.reasons : [{ level: 'ok', text: 'nothing past its limit' }];
                    rs.slice(0, 5).forEach((r, i) => {
                        const y = G.TOP + 262 + i * 40;
                        cv.roundRect(48, y - 18, 10, 10, 5, col(r.level));
                        cv.text(r.text, 72, y - 6, 24, i === 0 && r.level !== 'ok' ? t.text : t.dim, { literal: true });
                    });
                }
                // the charts and the history: only when stopped (reading while driving: the verdict alone)
                const P = G.panel(cv, t, 788, G.TOP, 788, bottom - G.TOP - 8, 'Boost and lambda against target');
                if (parked.moving()) { cv.text('The charts and earlier pulls show when the car stops', 812, G.TOP + 120, 22, t.dim); return; }
                const tr = last ? last.trace : [];
                const xMin = tr.length ? Math.floor(Math.min.apply(null, tr.map((x) => x.rpm)) / 1000) * 1000 : 2000;
                const xMax = tr.length ? Math.ceil(Math.max.apply(null, tr.map((x) => x.rpm)) / 1000) * 1000 : 7000;
                const ser = (k, f) => tr.filter((x) => isNum(x[k])).map((x) => [x.rpm, f(x[k])]);
                const hpaBar = (v) => (v - 1013) / 1000;
                const cH = 140;
                cv.text('measured', 1400, P.y + 30, 18, t.accent, { literal: true });
                cv.text('target', 1500, P.y + 30, 18, t.dim, { literal: true });
                cv.text('boost', 812, G.TOP + 62, 17, t.dim);
                cv.text('lambda', 812, G.TOP + 62 + cH + 26, 17, t.dim);
                G.chart(cv, t, 800, G.TOP + 70, 760, cH, { xMin, xMax, yMin: 0, yMax: 2, xStep: 1000, yStep: 0.5, xFmt: (v) => v / 1000 + 'k', yFmt: (v) => v + ' bar',
                    series: [{ pts: ser('boostT', hpaBar), color: t.dim, width: 2 }, { pts: ser('boost', hpaBar), color: t.accent, width: 3 }], empty: 'No pull yet' });
                G.chart(cv, t, 800, G.TOP + 70 + cH + 26, 760, cH, { xMin, xMax, yMin: 0.7, yMax: 1.1, xStep: 1000, yStep: 0.1, xFmt: (v) => v / 1000 + 'k', yFmt: (v) => v.toFixed(1),
                    series: [{ pts: ser('lamT', (v) => v), color: t.dim, width: 2 }, { pts: ser('lam', (v) => v), color: t.accent, width: 3 }], empty: '' });
                // earlier pulls
                const y0 = P.y + P.h - 24 - Math.min(3, Math.max(0, pulls.length - 1)) * 30;
                pulls.slice(1, 4).forEach((q, i) => {
                    const d = new Date(q.at), p2 = (n) => String(n).padStart(2, '0');
                    cv.text(p2(d.getDate()) + '.' + p2(d.getMonth() + 1) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()) + '  ' + (LEVEL[q.level] || q.level) + '  '
                        + (isNum(q.e) ? 'E' + q.e : '') + (q.reasons[0] ? '  ' + q.reasons[0].text : ''), 812, y0 + i * 30, 19, col(q.level), { literal: true });
                });
            }

            /* ---------- Stations (Station Truth, stations.js) ---------- */
            function drawStations(cv, t) {
                const bottom = G.pageBottom(cv), isDemo = demo(), D = isDemo ? demoStations() : null;
                const log_ = isDemo ? D.log : stations, f = log_.pending(), u = unit();
                const at = (ms) => { const d = new Date(ms), p2 = (n) => String(n).padStart(2, '0'); return p2(d.getDate()) + '.' + p2(d.getMonth() + 1) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes()); };
                const P = G.panel(cv, t, 24, G.TOP, 744, bottom - G.TOP - 8, 'Last fill-up');
                if (!f) {
                    ['After a fill-up of ' + vol(ST.MIN_ADD) + ' ' + u.name + ' or more of one fuel, the app works out how much', 'ethanol that fuel really had: from the E% before and after and the litres',
                        'the car saw going in. Open Flex Fuel before you fill up (for the reading before),', 'pick the station here after, then drive a few minutes with it open.', '',
                        'No fill-up seen yet' + (learner.state().lastL === null ? ' (the car hasn\'t sent its fuel level).' : '.')]
                        .forEach((l, i) => cv.text(l, 48, G.TOP + 80 + i * 32, 20, i === 5 ? t.text : t.dim, { literal: true }));
                } else {
                    const set = (o) => () => { if (!isDemo) stations.set(f.id, o); return render(); };
                    cv.text(at(f.at) + '   ' + vol(f.from) + ' to ' + vol(f.to) + ' ' + u.name + '  (+' + vol(f.to - f.from) + ' ' + u.name + ')', 48, G.TOP + 76, 22, t.text, { font: 'bold', literal: true });
                    cv.text(f.before ? 'Before: E' + Math.round(f.before.e) + ' (' + at(f.before.at) + ')' : 'No E% reading from before this fill-up', 48, G.TOP + 108, 19, f.before ? t.dim : t.warn, { literal: true });
                    cv.text(f.auto ? 'GPS: a station you used before, picked by itself' : f.pos ? 'GPS: a new place, pick the brand once' : 'No GPS fix at this fill-up: pick the station',
                        400, G.TOP + 108, 19, f.auto ? t.ok || t.text : t.dim, { literal: true });
                    // the station: brand and number, and what went in
                    const bi = Math.max(0, ST.BRANDS.indexOf(f.brand || ''));
                    cv.text('STATION', 48, G.TOP + 160, 16, t.dim, { font: 'bold', spacing: 1.5 });
                    G.button(cv, t, 48, G.TOP + 172, 56, 48, '<', set({ brand: ST.BRANDS[(bi + ST.BRANDS.length - 1) % ST.BRANDS.length] }), { key: 'st-brand-prev' });
                    cv.text(f.brand || 'pick one', 192, G.TOP + 205, 26, f.brand ? t.text : t.warn, { font: 'bold', align: 'center', literal: true });
                    G.button(cv, t, 280, G.TOP + 172, 56, 48, '>', set({ brand: f.brand ? ST.BRANDS[(bi + 1) % ST.BRANDS.length] : ST.BRANDS[0] }), { key: 'st-brand-next' });
                    G.button(cv, t, 372, G.TOP + 172, 48, 48, '-', set({ n: f.n - 1 }), { key: 'st-n-minus' });
                    cv.text('no. ' + f.n, 470, G.TOP + 205, 24, t.text, { align: 'center' });
                    G.button(cv, t, 520, G.TOP + 172, 48, 48, '+', set({ n: f.n + 1 }), { key: 'st-n-plus' });
                    cv.text('FUEL', 48, G.TOP + 252, 16, t.dim, { font: 'bold', spacing: 1.5 });
                    [['e85', 'E85'], ['pump', pumpName()], ['mixed', 'Both']].forEach((k, i) => {
                        G.button(cv, t, 48 + i * 196, G.TOP + 264, 184, 48, k[1], set({ kind: k[0] }), { key: 'st-kind-' + k[0], primary: f.kind === k[0] });
                    });
                    // the result
                    const y = G.TOP + 360;
                    if (f.state === 'done') {
                        cv.text('E' + Math.round(f.e), 48, y + 30, 84, t.accent, { font: 'bold' });
                        cv.text('± ' + Math.max(1, Math.round(f.err)) + ' %  ·  the ' + (f.kind === 'e85' ? 'E85' : pumpName()) + ' you added', 260, y + 4, 22, t.dim, { literal: true });
                        cv.text('(after: E' + Math.round(f.after.e) + ', ' + at(f.after.at) + ')', 260, y + 34, 18, t.dim, { literal: true });
                    } else if (f.state === 'waiting') {
                        const left = Math.max(0, Math.ceil((ST.DRIVE_MS - f.driven) / 60000));
                        cv.text('Measuring', 48, y + 10, 40, t.text, { font: 'bold' });
                        cv.text(left > 0 ? 'drive about ' + left + ' min more for the new fuel to reach the sensor,' : 'waiting for the readings to settle,', 48, y + 46, 20, t.dim, { literal: true });
                        cv.text('with Flex Fuel open (that is when it reads E%)', 48, y + 74, 20, t.dim, { literal: true });
                    } else cv.text(f.why || STATE[f.state] || '', 48, y + 20, 21, t.warn, { literal: true });
                    if (!f.brand && f.state !== 'nobefore') cv.text('Pick the station: the fill-up is kept under it.', 48, P.y + P.h - 22, 18, t.warn);
                }
                // every station
                const Q = G.panel(cv, t, 784, G.TOP, 792, bottom - G.TOP - 8, 'Your stations');
                const here = isDemo ? D.here : position.fix(60000);
                const list = log_.stations(isDemo ? D.pulls : guard.history, here);
                if (!list.length) { cv.text('The stations you pick after fill-ups show here, with what they really sell.', 808, G.TOP + 90, 20, t.dim); return; }
                ['STATION', 'REALLY', 'FILLS', 'TIMING'].forEach((h, i) => cv.text(h, [808, 1060, 1230, 1330][i], G.TOP + 76, 15, t.dim, { font: 'bold', spacing: 1.5 }));
                const rows = Math.max(1, Math.floor((Q.y + Q.h - G.TOP - 110) / 62));
                list.slice(0, rows).forEach((s, i) => {
                    const y = G.TOP + 118 + i * 62;
                    cv.text(s.name, 808, y, 24, t.text, { font: 'bold', literal: true });
                    const away = isNum(s.m) ? (s.m <= ST.NEAR_M ? '  ·  here' : s.m < 1000 ? '  ·  ' + s.m + ' m' : '  ·  ' + (s.m / 1000).toFixed(s.m < 10000 ? 1 : 0) + ' km') : '';
                    cv.text((s.kind === 'e85' ? 'E85' : s.kind === 'pump' ? pumpName() : 'both') + away, 808, y + 26, 17, isNum(s.m) && s.m <= ST.NEAR_M ? t.accent : t.dim, { literal: true });
                    cv.text(isNum(s.e) ? 'E' + Math.round(s.e) : '--', 1060, y, 28, isNum(s.e) && s.kind === 'e85' && s.e < 70 ? t.warn : t.text, { font: 'bold' });
                    if (isNum(s.e)) cv.text('±' + Math.max(1, Math.round(s.err)) + (s.measured > 1 ? '  (E' + Math.round(s.lo) + '-' + Math.round(s.hi) + ')' : ''), 1060, y + 26, 16, t.dim, { literal: true });
                    cv.text(s.measured + ' / ' + s.fills, 1230, y, 22, t.text);
                    cv.text('measured', 1230, y + 26, 16, t.dim);
                    if (s.timing) {
                        const d = s.timing.d;
                        cv.text((d >= 0 ? '+' : '-') + Math.abs(d).toFixed(1) + '°', 1330, y, 24, d <= -1 ? t.warn : t.text, { font: 'bold', literal: true });
                        cv.text(s.timing.pulls + ' pulls · knock ' + s.timing.knock.toFixed(1) + '°', 1330, y + 26, 16, t.dim, { literal: true });
                    } else cv.text('--', 1330, y, 24, t.dim);
                    // E85 measured: the Fill-up page can plan with it
                    if (s.kind === 'e85' && isNum(s.e)) {
                        const v = Math.max(50, Math.min(90, Math.round(s.e)));
                        G.button(cv, t, 1468, y - 26, 92, 44, num('e85Share', 85) === v ? 'In use' : 'Use', () => { settings.set('e85Share', v); return render(); },
                            { key: 'st-use-' + s.key, primary: num('e85Share', 85) === v });
                    }
                });
                cv.text('Timing: the DME\'s ignition angle in Pull Guard\'s pulls on that fuel, against your other pulls at a similar E%.', 808, Q.y + Q.h - 20, 16, t.dim, { literal: true });
            }

            /* ---------- Ready (Send Check) ---------- */
            function drawReady(cv, t) {
                const bottom = G.pageBottom(cv), st = sendFeed().state();
                const green = '#2fd27a', col = (lv) => (lv === 'wait' ? t.warn : lv === 'watch' ? t.warn : lv === 'ok' ? green : t.dim);
                const P = G.panel(cv, t, 24, G.TOP, 744, bottom - G.TOP - 8, 'Ready for a hard pull?');
                const word = st.level === 'ready' ? 'READY' : st.level === 'wait' ? 'WAIT' : 'NO DATA';
                cv.text(word, 48, G.TOP + 190, 124, st.level === 'ready' ? green : st.level === 'wait' ? t.warn : t.dim, { font: 'bold' });
                cv.text(st.head || (st.level === 'ready' ? 'every check passes' : ''), 52, G.TOP + 240, 28, st.level === 'ready' && !st.head ? t.dim : t.text, { literal: true });
                cv.text('Engine protection for the track and the drag strip: it never asks for a pull,', 52, P.y + P.h - 52, 18, t.dim);
                cv.text('only says whether the engine is ready. Checks read while this screen shows.', 52, P.y + P.h - 26, 18, t.dim);
                // the checks and the lessons: when stopped (the word alone while driving)
                const Q = G.panel(cv, t, 784, G.TOP, 792, bottom - G.TOP - 8, 'The checks');
                if (parked.moving()) { cv.text('The checks and what your pulls taught show when the car stops', 808, G.TOP + 120, 22, t.dim); return; }
                st.gates.forEach((g, i) => {
                    const y = G.TOP + 80 + i * 34;
                    cv.roundRect(808, y - 14, 14, 14, 7, col(g.level));
                    cv.text(g.label, 836, y, 22, g.level === 'unknown' ? t.dim : t.text, { literal: true });
                    cv.text(g.value, 1100, y, 22, col(g.level), { font: 'bold', literal: true });
                    if (g.why && g.level !== 'ok') cv.text(g.why, 1240, y, 16, t.dim, { literal: true });
                });
                const L = SC.lessons(demo() ? demoLessonPulls() : guard.history), y0 = G.TOP + 80 + st.gates.length * 34 + 10;
                cv.text('WHAT YOUR PULLS SAY', 808, y0, 15, t.dim, { font: 'bold', spacing: 1.5 });
                if (!L.rows.length) {
                    cv.text(L.n < SC.LESSON_MIN ? 'Learning: ' + L.n + ' of ' + SC.LESSON_MIN + ' pulls with the checks kept so far' : 'No pull yet made with a check failing', 808, y0 + 32, 19, t.dim, { literal: true });
                    return;
                }
                const pct = (x) => (x.n ? Math.round(x.bad / x.n * 100) + ' %' : '--');
                L.rows.slice(0, Math.max(1, Math.floor((Q.y + Q.h - y0 - 14) / 28))).forEach((r, i) => {
                    cv.text(r.fail + ': ' + r.off.bad + ' of ' + r.off.n + ' pulls went WATCH or STOP (' + pct(r.off) + '); otherwise ' + pct(r.on),
                        808, y0 + 30 + i * 28, 18, r.off.n && r.off.bad / r.off.n > (r.on.n ? r.on.bad / r.on.n : 0) + 0.25 ? t.warn : t.text, { literal: true });
                });
            }

            return { ethanol: drawEthanol, fill: drawFill, history: drawHistory, source: drawSource, find: drawFind, ready: drawReady, pulls: drawPulls, stations: drawStations };
        })();

        /* ---------- the modern theme's pages ---------- */
        /** a number setting on a slider: the finger moves it, kept once lifted */
        const drags = {};
        const sval = (k, d) => (k in drags ? drags[k] : num(k, d));
        const setNum = (k, v) => { delete drags[k]; settings.set(k, v); return render(); };
        const slide = (k, lo, hi, st, d) => ({
            key: k, value: (sval(k, d) - lo) / (hi - lo),
            less: () => setNum(k, Math.max(lo, num(k, d) - st)), more: () => setNum(k, Math.min(hi, num(k, d) + st)),
            set: (f, phase) => { const v = Math.round((lo + f * (hi - lo)) / st) * st; if (phase === 3) return setNum(k, v); drags[k] = v; return render(); },
        });

        /* ---------- Ethanol ---------- */
        function drawEthanol(cv, t) {
            const r = reading(), ex = G.pageBottom(cv) - G.BOTTOM, target = num('target', 30), tank = tankNow(), u = unit().name;
            K.tile(cv, 24, 44, 452, 468 + ex);
            G.dial(cv, t, 250, 250 + ex / 3, 176, { id: 'e', label: 'Ethanol', value: r ? r.value : null, unit: '%', decimals: 0, min: 0, max: 100, ready: target });
            cv.text(r ? fromText(r) : '', 250, 488 + ex, 21, t.dim, { align: 'center' });

            K.text(cv, 'Close the app while flashing the DME', 250, 456 + ex, 19, t.dim, { align: 'center', max: 420 });

            // one line on where the fuel is against the target, or why there is none
            const tried = SOURCES.some((x) => reader.results[x.key]), look = instead() && !RAM, off = ramOff(), zero = r && !r.manual && !r.demo && zeroOnly();
            const d = r ? Math.round(r.value - target) : 0;
            const word = !r ? (look ? 'Looking for the sensor' : tried ? 'No ethanol reading' : 'Reading') : off ? 'Reading not reliable' : zero ? 'The car says 0 %' : Math.abs(d) <= 3 ? 'On target' : K.fill(d > 0 ? '{n} % above target' : '{n} % below target', { n: Math.abs(d) });
            const col = !r ? (tried ? t.warn : t.text) : off || zero ? t.warn : Math.abs(d) <= 3 ? GO : t.text;
            if (col !== t.text) K.glow(cv, 640, 90, 170, col, 0.2);
            K.text(cv, word, 524, 98, 44, col, { bold: true, max: 640 });
            const trouble = (!r && tried) || off || zero;
            if (!trouble) K.text(cv, K.fill('Target E{n}', { n: target }), 1556, 96, 26, t.dim, { align: 'right' });
            let y = 118;
            if (trouble) {
                K.text(cv, off || (zero ? 'If your flex gauge shows more, the tune keeps the reading to itself' : look ? 'Set it by hand once: the app then finds it by itself' : 'Is the ignition on?'), 524, 138, 23, t.dim, { max: 1030 });
                G.button(cv, t, 1166, 56, 190, 46, 'Set by hand', setManual, { key: 'to-manual' });
                G.button(cv, t, 1366, 56, 190, 46, 'Check reading', openSource, { key: 'to-source' });
                y = 156;
            } else if (r && r.manual) {
                // set by hand: from the flex gauge (bootmod3's, MHD's app); in steps of 1 %
                G.slider(cv, t, 524, y + 6, 1032, Object.assign(slide('manualE', 0, 100, 1, 10), { label: 'What your flex gauge shows', text: Math.round(sval('manualE', 10)) + ' %' }));
                y = 204;
            }
            const size = tankSize();
            G.meter(cv, t, 500, y, 1076, 84, { name: 'Fuel in the tank', lit: true, sub: K.fill('of {n}', { n: vol(size) + ' ' + u }) + (tank.live ? '' : ', ' + K.pieces('not from the car')), value: toUnit(tank.l, unit()), unit: u, decimals: unit().dec, min: 0, max: toUnit(size, unit()), last: true });
            y += 122;
            const from = Date.now() - DAY;
            const pts = (r && r.demo ? demoHistory(from) : history.since(from)).map((pt) => [(pt[0] - Date.now()) / HOUR, pt[1]]);
            K.text(cv, 'Last 24 hours', 524, y, 25, '#ffffff', { bold: true });
            if (pts.length) { const ys = pts.map((pt) => pt[1]); cv.text('E' + Math.round(Math.min.apply(null, ys)) + ' - E' + Math.round(Math.max.apply(null, ys)), 1556, y, 25, t.dim, { align: 'right' }); }
            G.chart(cv, t, 500, y + 12, 1076, 512 + ex - y - 12, {
                xMin: -24, xMax: 0, yMin: 0, yMax: 100, xStep: 6, yStep: 50,
                xFmt: (v) => (v === 0 ? 'now' : -v + ' h'), yFmt: (v) => 'E' + v,
                marks: [{ y: target, color: GO }],
                series: [{ pts, color: G.hue(t), fill: 0.2, width: 4 }], empty: 'No readings yet',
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
            const ex = G.pageBottom(cv) - G.BOTTOM, src = tankSource(), stepL = toLitres(u.step, u), byHand = !r || r.manual;
            const amt = (x) => x.toFixed(u.dec) + ' ' + u.name, gap = 116 + ex / 4;
            K.tile(cv, 24, 44, 700, 468 + ex);
            const row = (i, g) => G.slider(cv, t, 52, 60 + i * gap, 644, g);
            // from the car: a bar; what isn't: a slider to set it
            const byTank = (l) => { handL = Math.max(0, Math.min(size, l)); return render(); };
            row(0, Object.assign({ label: tank.live ? 'In the tank now' : 'In the tank now (the car sent none)', text: vol(tank.l) + ' / ' + amt(sizeU), value: tank.l / size, key: 'fill-l' },
                tank.live ? {} : { less: () => byTank(tank.l - stepL), more: () => byTank(tank.l + stepL), set: (f) => byTank(Math.round(f * size)) }));
            row(1, Object.assign({}, byHand ? slide('manualE', 0, 100, 1, 10) : { value: nowE / 100 }, { label: K.pieces('Ethanol in it now') + ', ' + (r && !r.manual ? (r.demo ? K.pieces('Sample data') : byKey(r.source).short) : K.pieces('Set by hand').toLowerCase()), text: Math.round(byHand ? sval('manualE', 10) : nowE) + ' %' }));
            row(2, Object.assign(slide('target', 0, 100, 5, 30), { label: 'Target', text: 'E' + sval('target', 30) }));
            row(3, Object.assign(slide('e85Share', 50, 90, 5, 85), { label: 'E85 at the station', text: sval('e85Share', 85) + ' %' }));

            // full tank / fill to / add, and the amount: here, and in Settings
            const NAMES = { full: 'Full tank', to: 'Fill to', add: 'Add' }, X = 772, XE = 1556;
            G.segment(cv, t, X, 56, 450, 46, Object.keys(NAMES).map((k) => ({ label: NAMES[k], on: mode === k, key: 'mode-' + k, run: () => { settings.set('fillMode', k); return render(); } })));
            if (mode !== 'full') {
                const by = (d) => () => { settings.set('fillAmount', Math.max(1, Math.min(200, Math.round((amount + d) * 10) / 10))); return render(); };
                G.button(cv, t, 1284, 56, 58, 46, '-', by(-u.step), { key: 'fill-amt-' });
                cv.text(amt(amount), 1420, 90, 32, t.text, { font: 'num', align: 'center' });
                G.button(cv, t, 1498, 56, 58, 46, '+', by(u.step), { key: 'fill-amt+' });
            }
            if (res.room <= 0) { K.text(cv, res.why || 'The tank is full', X, 176, 32, t.dim, { bold: true, max: 780 }); return; }
            const col = res.reachable ? GO : t.warn, eCol = G.hue(t), pCol = '#eef2f7';
            K.glow(cv, X + 110, 160, 170, col, 0.16);
            K.text(cv, K.fill('Ends at E{n}', { n: Math.round(res.result) }), X, 172, 44, col, { bold: true });
            const over = endU > sizeU + 0.05;
            if (over || !res.reachable) K.text(cv, over ? K.fill('More than the tank holds ({n})', { n: amt(sizeU) }) : res.why, XE, 168, 22, t.warn, { align: 'right', max: 480 });
            const fig = (x, name, v, c) => {
                cv.roundRect(x, 219, 6, 104, 3, c);
                K.text(cv, name, x + 24, 238, 26, t.dim, { bold: true });
                const w = cv.text(v.toFixed(1), x + 24, 316, 72, t.text, { font: 'num' });
                cv.text(u.name, x + 32 + w, 316, 28, t.dim);
            };
            fig(X, 'E85 first', res.e85L, eCol); fig(X + 270, K.pieces(pn) + ' (E' + pump + ')', res.pumpL, pCol); fig(X + 540, 'Together', res.room, withAlpha('#ffffff', 0.4));
            // the tank once filled: what's in it, the E85, the pump fuel
            const total = Math.max(sizeU, endU), W0 = XE - X, y = 362 + ex / 2, px = (v) => v / total * W0;
            cv.roundRect(X, y, W0, 52, 6, withAlpha('#ffffff', 0.07));
            let x = X;
            [[nowU, withAlpha('#ffffff', 0.26)], [res.e85L, eCol], [res.pumpL, pCol]].forEach(([v, c]) => { const w = px(v) - 3; if (w > 2) { if (cv.rampRect) cv.rampRect(x, y, w, 52, Math.min(6, w / 2), [withAlpha(c, 0.45), c]); else cv.roundRect(x, y, w, 52, 6, c); x += px(v); } });
            cv.fillRect(x - 3, y - 5, 4, 62, '#ffffff'); K.glow(cv, x - 2, y + 26, 40, '#ffffff', 0.3);
            K.text(cv, K.fill('{n} in the tank', { n: amt(nowU) }), X, y + 84, 22, t.dim);
            K.text(cv, amt(sizeU) + ', ' + K.pieces(src === 'learned' ? 'learned from the car' : src === 'set' ? 'set in Settings' : 'from Settings until learned'), XE, y + 84, 22, src === 'waiting' ? t.warn : t.dim, { align: 'right', lit: true });
            if (src === 'learned') G.button(cv, t, 1430, y + 98, 126, 44, 'Relearn', () => { learner.forget(); return render(); }, { key: 'tank-forget', confirm: true });
            K.text(cv, K.fill('With E85 only: E{n}', { n: Math.round(res.e85Only) }), X, y + 128, 23, t.dim);
            K.text(cv, K.fill('With pump fuel only: E{n}', { n: Math.round(res.pumpOnly) }), X + 300, y + 128, 23, t.dim);
        }

        /* ---------- History ---------- */
        const SPANS = [[1, '24 hours'], [7, '7 days'], [30, '30 days'], [90, '90 days'], [365, '365 days']];
        function drawHistory(cv, t) {
            const days = num('historyDays', 30), from = Date.now() - days * DAY, r = reading(), target = num('target', 30), ex = G.pageBottom(cv) - G.BOTTOM;
            const pts = (r && r.demo ? demoHistory(from) : history.since(from)).map((pt) => [(pt[0] - Date.now()) / DAY, pt[1]]);
            G.segment(cv, t, 40, 56, 700, 46, SPANS.map(([n, label]) => ({ label, on: days === n, key: 'span-' + n, run: () => { settings.set('historyDays', n); return render(); } })));
            if (pts.length) {
                const ys = pts.map((pt) => pt[1]);
                [['Lowest', Math.min.apply(null, ys)], ['Highest', Math.max.apply(null, ys)], ['Now', r ? r.value : null], ['Readings', pts.length]].forEach(([name, v], i) => {
                    const x = 780 + i * 190;
                    const w = K.text(cv, name, x, 90, 23, t.dim);
                    cv.text(i === 3 ? String(v) : isNum(v) ? 'E' + Math.round(v) : '--', x + w + 12, 92, 32, t.text, { font: 'num' });
                });
            }
            const xStep = days <= 1 ? 1 / 4 : days <= 7 ? 1 : days <= 30 ? 5 : days <= 90 ? 15 : 60;
            G.chart(cv, t, 32, 124, 1536, 388 + ex, {
                xMin: -days, xMax: 0, yMin: 0, yMax: 100, xStep, yStep: 25,
                xFmt: (v) => (v === 0 ? 'now' : days <= 1 ? Math.round(-v * 24) + ' h' : Math.round(-v) + ' d'), yFmt: (v) => 'E' + v,
                marks: [{ y: target, label: 'E' + target, color: GO }],
                series: [{ pts, color: G.hue(t), fill: 0.2, width: 4 }],
                empty: 'No readings yet: they are kept while the app is open',
            });
        }

        /* ---------- Reading: where E% comes from, and the finder for bootmod3's memory ---------- */
        function sourceTabs(cv, t) {
            const V = { source: 'Where from', find: 'Find it' };
            G.segment(cv, t, 40, 50, 380, 44, Object.keys(V).map((k) => ({ label: V[k], on: sourceView === k, key: 'src-' + k, run: () => { sourceView = k; return render(); } })));
        }
        function drawSource(cv, t) {
            sourceTabs(cv, t);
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
                    else if (res.state === 'mismatch') { state = 'copies disagree: ' + res.first + ' / ' + (res.copy === null ? 'no %' : res.copy); col = t.warn; }
                    else if (res.state === 'raw') { state = 'answers: set its type (below)'; col = t.text; }
                    else { state = 'unexpected reply'; col = t.warn; }
                }
                if (s.copy) {
                    const c = !res || res.copy === undefined ? 'not compared yet' : res.state === 'mismatch' ? 'reply ' + res.copyRaw + ': not the same, so neither is used'
                        : res.copy === null ? 'no answer' : res.copy + ' %, agrees';
                    cv.text('second copy at ' + hex(s.copy.address) + ': ' + c, 48, y + 74, 18, res && res.state === 'mismatch' ? t.warn : t.dim, { literal: true });
                } else if (s.ram && res && res.candidates) {
                    // every way the bytes could be a percentage: the one matching the flex gauge is bm3_ram.js's type
                    const list = res.candidates.map((c) => c.type + ' ' + c.value + '%').join('  ·  ');
                    cv.text('could be: ' + (list || 'no reading in 0-100 %') + (s.type ? '  (type: ' + s.type + ')' : ''), 48, y + 74, 18, t.dim, { literal: true });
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
                    : st.state === 'none' ? 'no place matched every value: Start again'
                    : st.state === 'one' ? 'one place left: confirmed by your next fill-up\'s value'
                    : st.count + ' places match: your next fill-up\'s value narrows them';
                cv.text(head, 1552, y + 14, 22, st.state === 'error' || st.state === 'none' ? t.warn : t.dim, { align: 'right', font: 'bold' });
                const where = (st.rom ? 'bootmod3 build ' + st.rom : 'build not read yet') + (st.base !== null && st.base !== undefined ? '  ·  block ' + hex(st.base) : '')
                    + (st.scans ? '  ·  ' + st.scans + ' looks, E' + Math.round(st.span) + ' apart' : '')
                    + (st.sample.length ? '  ·  e.g. ' + st.sample.slice(0, 3).map((c) => hex(c.address) + ' ' + c.type + ' ' + c.value + '%').join(', ') : '');
                cv.text(where, 48, y + 46, 18, t.dim, { literal: true });
                if (st.scans || st.state === 'error') G.button(cv, t, 1352, y + 30, 200, 40, 'Start again', findAgain, { key: 'find-forget', confirm: true });
            }
        }

        /* ---------- Find: bootmod3's candidates, live, to pick the one that follows the flex gauge ---------- */
        function drawFind(cv, t) {
            const bottom = G.pageBottom(cv), st = finder.status();
            sourceTabs(cv, t);
            const pick = (key) => () => {
                const f = finder.pick(key);
                if (f) { useRam(); settings.set('source', 'auto'); log.info('E% picked in bootmod3\'s memory at ' + hex(f.address)); }
                return render();
            };
            const found = st.found, foundKey = found && st.base !== null && st.base !== undefined ? (found.address - st.base) + ':' + found.type : null;
            if (RAM) {
                const how = !found ? '' : found.picked ? ', picked by you' : found.auto ? ', found by itself' : ', confirmed across fill-ups';
                const r = reader.results.RAM, off = ramOff();
                cv.text(off ? off + ' Find again looks for the new place.' : 'Reading E% from ' + RAM.label + ' (' + (RAM.type || 'type not set') + ')' + how
                    + (r && r.state === 'ok' ? ': ' + r.value + ' % now' : ''), 48, G.TOP + 76, 20, off ? t.warn : t.ok || t.text, { font: 'bold', literal: true });
                G.button(cv, t, 1352, G.TOP + 6, 200, 44, instead() || setAt === null ? 'Start again' : 'Find again', findAgain, { key: 'find-reset', confirm: true });
            } else {
                const head = st.state === 'error' ? st.why : st.count === null ? 'Set Read E% from to By hand, then to what your flex gauge shows (- then + if it already does).'
                    : 'Picked by itself when exactly one moves like a sensor (about a minute with the app open). Or Use the one that follows your gauge.';
                cv.text(head, 48, G.TOP + 76, 18, st.state === 'error' ? t.warn : t.dim, { literal: true });
            }
            // looked for instead of the address in bm3_ram.js: the way back to it
            if (instead()) G.button(cv, t, 1072, G.TOP + 6, 264, 44, 'Use ' + hex(setAt), backToSet, { key: 'find-back', confirm: true });
            if (st.count) {
                cv.text('bootmod3 build ' + st.rom + '  ·  block ' + hex(st.base) + '  ·  ' + st.count + ' places'
                    + (typeof finder.s.e === 'number' ? ' read like E' + Math.round(finder.s.e) : ' match') + ', their values now', 48, G.TOP + 104, 18, t.dim, { literal: true });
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
                cv.text(how, x + 396, y + 32, 18, mine || c.moves ? t.text : t.dim);
                // a Use button only where it shows whole (no tap on a half-hidden one)
                if (!RAM && y + 5 >= y0 && y + 45 <= y0 + hBox) G.button(cv, t, x + 636, y + 5, 100, 40, 'Use', pick(c.key), { key: 'pick-' + c.key, confirm: true });
            });
            cv.noclip();
            if (findBox.total > hBox) {
                const bh = Math.max(40, hBox * hBox / findBox.total), by = y0 + (hBox - bh) * (findScroll / (findBox.total - hBox));
                const bar = { x: 1580, y: by, w: 6, h: bh };
                cv.roundRect(bar.x, bar.y, bar.w, bar.h, 3, withAlpha('#ffffff', 0.3));
                const shownTo = Math.min(list.length, Math.floor((findScroll + hBox) / H) * 2);
                cv.text((first * 2 + 1) + '-' + shownTo + ' of ' + list.length + ', drag or turn to scroll', 1552, G.TOP + 104, 18, t.dim, { align: 'right', literal: true });
                cv.scroll = { y: y0, bar };
            }
        }


        /* ---------- Pulls (Pull Guard) ---------- */
        // the demo's pulls: made-up readings through the same verdict (one clean, one with the rail pressure falling short)
        function demoPulls() {
            const now = Date.now(), mk = (ago, e, rail) => {
                const frames = [];
                for (let rpm = 2200; rpm <= 6600; rpm += 200) {
                    frames.push({ t: rpm, rpm, boost: 2350 + rpm / 40, boostT: 2400 + rpm / 40, lam: 0.86 - rpm / 100000 + (rpm > 4000 ? 0.01 : 0), lamT: 0.86 - rpm / 100000, rail: 30 * rail(rpm), railT: 30,
                        knock: rpm > 5000 ? 0.75 : 0, ign1: 11, ign2: 11, ign3: 11.4, ign4: 10.6, ign5: 11, ign6: 11, lp: 560 - rpm / 50, iat: 38 + rpm / 400 });
                }
                const v = PG.evaluate(frames);
                return { at: now - ago, ms: 4800, n: frames.length, rpm0: 2200, rpm1: 6600, e, eSource: 'DEMO', level: v.level, reasons: v.reasons, peaks: v.peaks, trace: PG.trace(frames) };
            };
            return [mk(4 * 60000, 38, (r) => (r > 5200 ? 0.86 : 1)), mk(3 * 3600000, 12, () => 1)];
        }
        const LEVEL = { ok: 'All good', watch: 'Watch', stop: 'Stop', unknown: 'No verdict' };
        const VIEWS = { ready: 'Ready?', last: 'Last pull', earlier: 'Earlier' };
        const levelCol = (t, lv) => (lv === 'stop' ? t.crit : lv === 'watch' || lv === 'wait' ? t.warn : lv === 'ok' || lv === 'ready' ? GO : t.dim);
        const stamp = (ms) => { const d = new Date(ms), p2 = (n) => String(n).padStart(2, '0'); return p2(d.getDate()) + '.' + p2(d.getMonth() + 1) + '. ' + p2(d.getHours()) + ':' + p2(d.getMinutes()); };
        /** The tile on the left: one word on the state, in its colour. */
        function verdictTile(cv, t, word, col, sub, ex, more) {
            K.tile(cv, 24, 44, 452, 468 + ex);
            K.glow(cv, 250, 210 + ex / 3, 210, col, 0.24);
            K.text(cv, word, 250, 232 + ex / 3, 76, col, { bold: true, align: 'center', max: 420 });
            if (sub) K.text(cv, sub, 250, 290 + ex / 3, 24, t.text, { align: 'center', max: 420 });
            (more || []).forEach((l, i) => K.text(cv, l, 250, 324 + ex / 3 + i * 28, 20, t.dim, { align: 'center', max: 430 }));
        }
        function drawPulls(cv, t) {
            const ex = G.pageBottom(cv) - G.BOTTOM, pulls = demo() ? demoPulls() : guard.history, last = pulls[0], view = guard.active ? 'last' : pullView, gone = parked.moving();
            if (!guard.active) G.segment(cv, t, 1040, 56, 516, 46, Object.keys(VIEWS).map((k) => ({ label: VIEWS[k], on: view === k, key: 'view-' + k, run: () => { pullView = k; return render(); } })));
            if (view === 'ready') {
                const st = sendFeed().state();
                verdictTile(cv, t, st.level === 'ready' ? 'Ready' : st.level === 'wait' ? 'Wait' : 'No data', levelCol(t, st.level), st.head || (st.level === 'ready' ? 'Every check passes' : ''), ex, ['It never asks for a pull,', 'only says whether the engine is ready']);
                K.text(cv, 'Ready for a hard pull?', 524, 90, 30, '#ffffff', { bold: true });
                // the checks: when stopped (the word alone while driving)
                if (gone) { K.text(cv, 'Details show when the car stops', 524, 160, 25, t.dim); return; }
                const h = (396 + ex) / st.gates.length;
                st.gates.forEach((g, i) => {
                    const y = 116 + i * h, mid = y + h / 2 + 9, c = levelCol(t, g.level);
                    if (i < st.gates.length - 1) K.hair(cv, 516, y + h, 1044, 0.17);
                    K.glow(cv, 540, mid - 9, 20, c, 0.5); cv.circle(540, mid - 9, 7, c);
                    K.text(cv, g.label, 572, mid, 25, g.level === 'unknown' ? t.dim : '#ffffff', { bold: true, max: 300 });
                    if (g.why && g.level !== 'ok') K.text(cv, g.why, 900, mid, 21, t.dim, { max: 440 });
                    cv.text(g.value, 1552, mid, 26, g.level === 'ok' ? t.text : c, { font: 'bold', align: 'right', literal: true });
                });
                return;
            }
            if (view === 'earlier') {
                K.text(cv, pulls.length ? 'Earlier pulls' : 'No pulls yet', 48, 90, 30, '#ffffff', { bold: true });
                if (gone) { K.text(cv, 'Details show when the car stops', 48, 160, 25, t.dim); return; }
                const L = SC.lessons(demo() ? demoLessonPulls() : guard.history), y0 = 116, h = 64, said = Math.min(4, L.rows.length), room = 512 + ex - y0 - (said || L.n < SC.LESSON_MIN ? 56 + Math.max(1, said) * 30 : 0);
                pulls.slice(0, Math.floor(room / h)).forEach((q, i) => {
                    const y = y0 + i * h, mid = y + h / 2 + 9, c = levelCol(t, q.level);
                    K.hair(cv, 32, y + h, 1530, 0.17);
                    K.glow(cv, 56, mid - 9, 20, c, 0.5); cv.circle(56, mid - 9, 7, c);
                    K.text(cv, LEVEL[q.level] || q.level, 88, mid, 26, c, { bold: true });
                    cv.text(stamp(q.at), 280, mid, 24, t.text);
                    cv.text(isNum(q.e) ? 'E' + q.e : '', 500, mid, 24, t.text, { font: 'bold' });
                    K.text(cv, q.reasons[0] ? q.reasons[0].text : 'Nothing past its limit', 620, mid, 23, t.dim, { max: 920 });
                });
                // what the pulls taught: the checks that failed before the bad ones
                const pct = (q) => (q.n ? Math.round(q.bad / q.n * 100) + ' %' : '--'), ly = 512 + ex - Math.max(1, said) * 30 - 22;
                if (said || L.n < SC.LESSON_MIN) K.text(cv, 'What your pulls say', 48, ly, 23, '#ffffff', { bold: true });
                if (!said && L.n < SC.LESSON_MIN) K.text(cv, K.fill('Learning: {n} of {m} pulls with the checks kept', { n: L.n, m: SC.LESSON_MIN }), 48, ly + 32, 22, t.dim);
                L.rows.slice(0, said).forEach((x, i) => {
                    const bad = x.off.n && x.off.bad / x.off.n > (x.on.n ? x.on.bad / x.on.n : 0) + 0.25;
                    K.text(cv, K.pieces(x.fail) + ': ' + K.fill('{n} of {m} pulls went wrong ({p}), otherwise {q}', { n: x.off.bad, m: x.off.n, p: pct(x.off), q: pct(x.on) }), 48, ly + 32 + i * 30, 22, bad ? t.warn : t.text, { max: 1500, lit: true });
                });
                return;
            }
            if (guard.active) { verdictTile(cv, t, 'Reading', G.hue(t), 'Keep it pinned', ex, [K.fill('{n} readings', { n: guard.pull ? guard.pull.frames.length : 0 })]); return; }
            if (!last) {
                verdictTile(cv, t, 'No pull yet', t.text, !pullsOn() ? 'Pull Guard is off (Settings)' : link.available ? null : 'Waiting for the diagnostic link', ex);
                ['Keep this app open', 'Full throttle above 2000 rpm, in 3rd or 4th gear', 'Lift: the verdict shows here'].forEach((l, i) => {
                    cv.text(String(i + 1), 560, 200 + i * 96, 60, G.hue(t), { font: 'num', align: 'center' });
                    K.text(cv, l, 620, 190 + i * 96, 28, '#ffffff', { bold: true });
                });
                return;
            }
            verdictTile(cv, t, LEVEL[last.level] || last.level, levelCol(t, last.level), stamp(last.at) + (isNum(last.e) ? '   E' + last.e : ''), ex, [last.rpm0 + '-' + last.rpm1 + ' rpm  ·  ' + (last.ms / 1000).toFixed(1) + ' s  ·  ' + K.fill('{n} readings', { n: last.n })]);
            (last.reasons.length ? last.reasons : [{ level: 'ok', text: 'Nothing past its limit' }]).slice(0, 5).forEach((x, i) => {
                const y = 366 + ex * 0.7 + i * 33;
                cv.circle(60, y - 8, 6, levelCol(t, x.level));
                K.text(cv, x.text, 80, y, 23, i === 0 ? t.text : t.dim, { max: 380 });
            });
            // the charts: only when stopped
            if (gone) { K.text(cv, 'Details show when the car stops', 524, 160, 25, t.dim); return; }
            const tr = last.trace, xs = tr.map((x) => x.rpm);
            const xMin = tr.length ? Math.floor(Math.min.apply(null, xs) / 1000) * 1000 : 2000, xMax = tr.length ? Math.ceil(Math.max.apply(null, xs) / 1000) * 1000 : 7000;
            const ser = (k, f) => tr.filter((x) => isNum(x[k])).map((x) => [x.rpm, f(x[k])]);
            const cH = (512 + ex - 118) / 2, dim = withAlpha('#ffffff', 0.5);
            [['Boost', 'boost', (v) => (v - 1013) / 1000, 0, 2, 1, (v) => v + ' bar'], ['Lambda', 'lam', (v) => v, 0.7, 1.1, 0.2, (v) => v.toFixed(1)]].forEach(([name, key, f, lo, hi, st, yf], i) => {
                const y = 118 + i * cH;
                const w = K.text(cv, name, 524, y + 20, 24, '#ffffff', { bold: true });
                K.text(cv, 'Target dashed', 524 + w + 20, y + 20, 21, t.dim);
                G.chart(cv, t, 500, y + 30, 1076, cH - 36, { padLeft: 66, xMin, xMax, yMin: lo, yMax: hi, xStep: 1000, yStep: st, xFmt: (v) => String(v), yFmt: yf,
                    series: [{ pts: ser(key + 'T', f), color: dim, width: 2.5, dash: [10, 8] }, { pts: ser(key, f), color: G.hue(t), width: 4 }], empty: '' });
            });
        }


        /* ---------- Stations (Station Truth, stations.js) ---------- */
        // the demo's: three stations, fills worked through the same sums (one E85 that's really about E68)
        let demoLog = null;
        function demoStations() {
            if (demoLog) return demoLog;
            const mem = { readFileSync: () => { throw new Error('none'); }, writeFileSync: () => {} };
            const s = new ST.StationLog(null, { fs: mem }), D = 24 * 3600000, now = Date.now(), M = 60000;
            const PLACES = { Shell: { lat: 48.1371, lon: 11.5754 }, Costco: { lat: 48.1702, lon: 11.6189 }, 'Circle K': { lat: 48.1188, lon: 11.5402 } };
            const mk = (ago, from, to, b, a, brand, n, kind) => {
                const at = now - ago;
                s.reading(b, at - 30 * M);
                const f = s.fill({ at, from, to, pos: PLACES[brand] });
                if (!f.auto || f.kind !== kind) s.set(f.id, { brand, n, kind });     // (a known place picks itself)
                s.drive(ST.DRIVE_MS);
                [5, 6, 7].forEach((m, i) => s.reading(a + (i === 1 ? 0.4 : 0), at + m * M));
            };
            // (each after = the blend the sums give: Shell's E85 is about E72-75, Circle K's about E64-66, Costco's pump fuel E10)
            mk(40 * D, 14, 58, 12, 57.5, 'Shell', 1, 'e85');
            mk(31 * D, 18, 52, 57.5, 26.4, 'Costco', 1, 'pump');
            mk(23 * D, 16, 55, 26.4, 54.5, 'Circle K', 1, 'e85');
            mk(15 * D, 20, 57, 54.5, 67.8, 'Shell', 1, 'e85');
            mk(7 * D, 12, 54, 67.8, 45, 'Shell', 1, 'mixed');
            mk(5 * 3600000, 22, 58, 45, 56.8, 'Circle K', 1, 'e85');
            const pulls = [];
            s.fills.forEach((f, i) => { for (let k = 0; k < 3; k++) pulls.push({ at: f.at + (k + 1) * 3600000, e: f.after ? f.after.e : 50, ign: 11 - (f.brand === 'Circle K' ? 1.6 : 0) + k * 0.1, peaks: { knock: f.brand === 'Circle K' ? 2.2 : 0.4 } }); });
            demoLog = { log: s, pulls, pending: s.fills[0], here: { lat: 48.1190, lon: 11.5405 } };
            return demoLog;
        }
        const STATE = {
            waiting: 'measuring', nobefore: 'no reading from before', small: 'too little to measure', mixed: 'both fuels: not measured', odd: 'doesn\'t add up', noafter: 'no reading after', done: 'measured',
        };
        function drawStations(cv, t) {
            const ex = G.pageBottom(cv) - G.BOTTOM, isDemo = demo(), D = isDemo ? demoStations() : null;
            const log_ = isDemo ? D.log : stations, f = log_.pending(), u = unit();
            K.tile(cv, 24, 44, 640, 468 + ex);
            K.text(cv, 'Last fill-up', 52, 90, 30, '#ffffff', { bold: true });
            if (!f) {
                ['Open this app before you fill up', 'After it, pick the station here', 'Drive a few minutes with the app open'].forEach((l, i) => {
                    cv.text(String(i + 1), 80, 190 + i * 96, 60, G.hue(t), { font: 'num', align: 'center' });
                    K.text(cv, l, 130, 180 + i * 96, 25, '#ffffff', { bold: true, max: 510 });
                });
            } else {
                const set = (o) => () => { if (!isDemo) stations.set(f.id, o); return render(); };
                cv.text(stamp(f.at) + '   +' + vol(f.to - f.from) + ' ' + u.name, 636, 88, 23, t.dim, { align: 'right' });
                // the station: brand and number, and what went in
                const bi = Math.max(0, ST.BRANDS.indexOf(f.brand || ''));
                G.button(cv, t, 52, 118, 56, 52, '<', set({ brand: ST.BRANDS[(bi + ST.BRANDS.length - 1) % ST.BRANDS.length] }), { key: 'st-brand-prev' });
                K.text(cv, f.brand || 'Pick the station', 230, 153, 27, f.brand ? t.text : t.warn, { bold: true, align: 'center', max: 230 });
                G.button(cv, t, 352, 118, 56, 52, '>', set({ brand: f.brand ? ST.BRANDS[(bi + 1) % ST.BRANDS.length] : ST.BRANDS[0] }), { key: 'st-brand-next' });
                G.button(cv, t, 452, 118, 52, 52, '-', set({ n: f.n - 1 }), { key: 'st-n-minus' });
                cv.text('no. ' + f.n, 544, 153, 25, t.text, { align: 'center', font: 'bold' });
                G.button(cv, t, 584, 118, 52, 52, '+', set({ n: f.n + 1 }), { key: 'st-n-plus' });
                G.segment(cv, t, 52, 196, 584, 50, [['e85', 'E85'], ['pump', pumpName()], ['mixed', 'Both']].map((k) => ({ label: k[1], on: f.kind === k[0], key: 'st-kind-' + k[0], run: set({ kind: k[0] }) })));
                const y = 300 + ex / 2;
                K.text(cv, f.auto ? 'GPS: a station you used before' : f.pos ? 'GPS: a new place, pick the brand once' : 'No GPS fix at this fill-up: pick the station', 52, 274 + ex / 3, 20, f.auto ? GO : t.dim, { max: 580 });
                K.text(cv, [f.before ? K.fill('Before E{n}', { n: Math.round(f.before.e) }) + ' (' + stamp(f.before.at) + ')' : K.pieces('No reading from before this fill-up'),
                    f.after ? K.fill('after E{n}', { n: Math.round(f.after.e) }) + ' (' + stamp(f.after.at) + ')' : '', vol(f.from) + ' - ' + vol(f.to) + ' ' + u.name].filter(Boolean).join('  ·  '), 52, 494 + ex, 20, f.before ? t.dim : t.warn, { max: 590, lit: true });
                if (f.state === 'done') {
                    K.text(cv, 'What you really got', 52, y + 6, 25, t.dim, { bold: true });
                    const w = cv.text('E' + Math.round(f.e), 52, y + 100, 84, t.text, { font: 'bold' });
                    cv.text('± ' + Math.max(1, Math.round(f.err)) + ' %', 72 + w, y + 100, 27, t.dim);
                    G.segBar(cv, t, 52, y + 124, 584, 32, { panel: false, value: f.e, min: 0, max: 100, step: 10, color: G.hue(t) });
                } else if (f.state === 'waiting') {
                    const left = Math.max(0, Math.ceil((ST.DRIVE_MS - f.driven) / 60000));
                    K.text(cv, 'Measuring', 52, y + 30, 40, G.hue(t), { bold: true });
                    K.text(cv, left > 0 ? K.fill('Drive about {n} min more with the app open', { n: left }) : 'Waiting for the reading to settle', 52, y + 74, 24, t.dim, { max: 580 });
                    G.segBar(cv, t, 52, y + 104, 584, 32, { panel: false, value: Math.min(ST.DRIVE_MS, f.driven), min: 0, max: ST.DRIVE_MS, step: ST.DRIVE_MS / 10, color: G.hue(t) });
                } else K.text(cv, f.why || STATE[f.state] || '', 52, y + 40, 25, t.warn, { max: 580 });
            }
            // every station, by what its fuel really holds
            const here = isDemo ? D.here : position.fix(60000), list = log_.stations(isDemo ? D.pulls : guard.history, here);
            K.text(cv, list.length ? 'Your stations' : 'Stations you pick show here', 712, 90, 30, '#ffffff', { bold: true });
            const h = 84;
            if (list.length) K.text(cv, 'Timing: ignition against your other pulls at a similar E%', 1556, 90, 20, t.dim, { align: 'right', max: 620 });
            list.slice(0, Math.max(1, Math.floor((512 + ex - 112) / h))).forEach((x, i, all) => {
                const y = 112 + i * h, near = isNum(x.m) && x.m <= ST.NEAR_M, kind = x.kind === 'e85' ? 'E85' : x.kind === 'pump' ? pumpName() : 'Both';
                const away = isNum(x.m) ? (near ? '  ·  here' : x.m < 1000 ? '  ·  ' + x.m + ' m' : '  ·  ' + (x.m / 1000).toFixed(x.m < 10000 ? 1 : 0) + ' km') : '';
                const low = isNum(x.e) && x.kind === 'e85' && x.e < 70, e85 = x.kind === 'e85' && isNum(x.e);
                G.item(cv, t, 688, y, 760, h - 24, { name: x.name, frac: isNum(x.e) ? x.e / 100 : null, value: isNum(x.e) ? 'E' + Math.round(x.e) : '--', color: low ? t.warn : null, valueColor: low ? t.warn : null, last: true, barX: 960, barW: 340 });
                K.text(cv, [K.pieces(kind) + away, isNum(x.e) ? '± ' + Math.max(1, Math.round(x.err)) + ' %' + (x.measured > 1 ? ' (E' + Math.round(x.lo) + '-' + Math.round(x.hi) + ')' : '') : '', K.fill('{n} of {m} measured', { n: x.measured, m: x.fills }),
                    x.timing ? K.pieces('timing') + ' ' + (x.timing.d >= 0 ? '+' : '-') + Math.abs(x.timing.d).toFixed(1) + '° (' + x.timing.pulls + ' ' + K.pieces('pulls') + ', ' + K.pieces('knock') + ' ' + x.timing.knock.toFixed(1) + '°)' : ''].filter(Boolean).join('  ·  '),
                    712, y + h - 14, 19, x.timing && x.timing.d <= -1 ? t.warn : near ? GO : t.dim, { max: 730, lit: true });
                if (i < all.length - 1) K.hair(cv, 704, y + h, 852, 0.17);
                // E85 measured: the Fill-up page can plan with it
                if (e85) {
                    const v = Math.max(50, Math.min(90, Math.round(x.e))), used = num('e85Share', 85) === v;
                    G.button(cv, t, 1452, y + 18, 104, 46, used ? 'In use' : 'Use', () => { settings.set('e85Share', v); return render(); }, { key: 'st-use-' + x.key, primary: used });
                }
            });
        }


        // the demo's lessons: pulls with hot oil mostly clean, the ones made with the blend settling often not
        function demoLessonPulls() {
            const ps = [];
            for (let i = 0; i < 14; i++) {
                const settling = i % 4 === 0, cold = i % 5 === 1;
                ps.push({ level: settling ? (i % 8 === 0 ? 'stop' : 'watch') : cold ? (i % 2 ? 'watch' : 'ok') : 'ok',
                    ctx: { oil: cold ? 'wait' : 'ok', coolant: 'ok', blend: settling ? 'wait' : 'ok', intake: i === 6 ? 'watch' : 'ok', pull: 'ok', tyres: 'ok', target: 'ok' } });
            }
            return ps;
        }

        /* ---------- frame ---------- */
        // the Find page's list, when it holds more than fit (drawFind sets the box)
        let findScroll = 0, findBox = { h: 0, total: 0 };
        if (ctx.onScroll) ctx.onScroll((dy) => {
            if (!onFind()) return false;
            const max = Math.max(0, findBox.total - findBox.h), was = findScroll;
            findScroll = Math.max(0, Math.min(max, findScroll + dy));
            if (findScroll !== was) redraw();
            return findScroll !== was;
        });
        async function render() {
            const t = ctx.theme();
            const cv = G.page(ctx.canvas(W, H), t);
            settle();
            if (!modern()) classic[page](cv, t);
            else if (page === 'ethanol') drawEthanol(cv, t);
            else if (page === 'fill') drawFill(cv, t);
            else if (page === 'history') drawHistory(cv, t);
            else if (page === 'pulls') drawPulls(cv, t);
            else if (page === 'stations') drawStations(cv, t);
            else if (sourceView === 'find') drawFind(cv, t);
            else drawSource(cv, t);
            G.frame(cv, t, pages().map((k) => names()[k]), pages().indexOf(page), [demo() && { text: 'DEMO' }]);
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
        ui.onClick('BTN_PAGE', () => { const p = pages(); page = p[(p.indexOf(page) + 1) % p.length]; return render(); });
        // the bar's button for the page's own choice (where the kit runs the screen: on the page)
        ui.onClick('BTN_VIEW', () => {
            const next = (l, v) => l[(l.indexOf(v) + 1) % l.length];
            if (page === 'fill') settings.set('fillMode', next(['full', 'to', 'add'], settings.get('fillMode')));
            else if (page === 'history') settings.set('historyDays', next([1, 7, 30, 90, 365], Number(settings.get('historyDays'))));
            else if (page === 'pulls') pullView = next(['ready', 'last', 'earlier'], pullView);
            else if (page === 'source') sourceView = next(['source', 'find'], sourceView);
            return render();
        });
        // (the classic theme has no views, and Check sources again in the bar)
        if (ctx.hideButton) { ctx.hideButton('BTN_VIEW'); ctx.hideButton('BTN_PROBE', modern); }
        if (ctx.showButton) ctx.showButton('BTN_VIEW', modern);
        ui.onClick('BTN_PROBE', () => { reader.reprobe(); link.wake(DME); if (timer) clearTimeout(timer); timer = setTimeout(tick, 0); });
        ctx.onTab((i) => { page = pages()[i] || page; return render(); });
        if (ctx.onLayout) ctx.onLayout(redraw);
        if (ui.isVisible && ui.isVisible('MAIN')) show(true);
        await render();
        log.info('Flex Fuel ready');
    },
});

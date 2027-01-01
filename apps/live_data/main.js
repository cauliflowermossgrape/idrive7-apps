'use strict';
/**
 * Live Data - live values from the car and its control units, and nothing but reading.
 *
 * Pages (header tabs):
 *   Gauges   screens of your own (screens.js): a layout of dials, sport-display bars and big numbers,
 *            each showing one value. A gauge tapped or pressed opens a sheet (picker.js): a group (car
 *            signals, the trip computer, the engine unit), then its value; the layout and the screen's
 *            removal there too. A new install starts with two (screens.js DEFAULTS), up to 6; the next
 *            one starts on the page after the last. data/screens.json. The one Settings names is the
 *            home-screen widget.
 *   Trips    the trip computer (trips.js): every drive from engine start until the engine has been off for
 *            10 minutes, counted in the background from what the car sends - distance, fuel, time, cost
 *            (litres x the fuel price); this trip, the last 5, today, 7 / 30 days, all recorded, in
 *            data/trips.json (a few kB that never grow). Its values are gauge values too.
 *   Log      a table (CSV) of a set for a full throttle pull (PULL), the values of one Gauges screen or of all of them, from
 *            Start to Stop, and the saved ones with each value's lowest and highest, to copy to a USB stick (logger.js, data/logs). Only while the app is shown: it stops by
 *            itself once another screen was in front for a minute.
 *   Signals  what the car sends the head unit on its own over SOME/IP (signals.js: rpm, torque, tank,
 *            range, board computer, speed, gear, accelerations, tyres ...): no request to any unit, as fast
 *            as the car sends them. Subscribed while shown (and in the background for the trip computer).
 *   Engine   the engine unit's values worth a look, in groups (useful.js: temperatures, oil, fuel, boost,
 *            ignition, VANOS, mixture and wear), each from the first identifier the car answers; then its
 *            Energy pages: 12 V battery and charging, and (when found) the 48 V battery and DC/DC converter.
 *   Units    "Scan units" asks all control units at once for their SGBD index (UDS 22 F1 50), which names
 *            each unit's type; a unit's page has its standard identification (std.js), the engine unit's
 *            the OBD-II data it supports, and every identifier its catalog lists except the curated
 *            battery/converter values reserved for Energy. "Read all" keeps what answered in data/scan-<address>.json.
 *   Hunter   (Settings > Advanced settings > "Signal Hunter tab (developer)" only, hunter_tab.js): which value
 *            moves when you do something in the car: Mark before, do it, What changed lists every value the car sent
 *            differently since; Live, Found (your labels), Playback (a saved window step by step), How it works.
 *            Listens read only to every status field the apps here declare (hunter_fields.js), nothing is sent,
 *            and only while this screen is shown on a Hunter page (never in the background, never for the widget).
 *   Widget   the home-screen widget (app.json startWidget): the big one a picture of that screen's gauges,
 *            redrawn up to "Widget redraws" a second, as far from the edges as "Widget picture" says (the
 *            HMI enlarges it, crops and fades its edges); the small one its values as text lines.
 *
 * Two themes (kit/design.js, Settings > App theme). Classic: the pages above (pages_classic.js, picker_classic.js,
 * screens.js CLASSIC). Modern: Gauges, Trips and Engine, a group of a list at a time, and Battery (Energy), Log, Signals
 * and Units with Settings > More pages and data. What is read, counted, logged and kept is the same in both.
 *
 * Catalogs: the decoding of a unit type's identifiers (kit/sgbd.js format). builtin/ (in git) holds the
 * engine unit's that the Engine page uses and the SGBD index; a full one made with
 * kit/tools/sgbd_catalog.py (catalog/, not in git: BMW's tables) adds every identifier of its type.
 *
 * Where the kit runs the screen (mgu-render, full-screen layout) lists scroll, a finger or the controller
 * moves them, and the sheets are drawn over the page; elsewhere lists are paged and "Browse" gives the knob
 * the same jobs. Settings > "Show sources and unverified values" adds what a developer wants to see: the
 * identifier or signal each value comes from, signals whose scaling isn't known yet (raw numbers) and the
 * replies the units refused.
 *
 * Read-only by construction: the link (kit/readonly-diag.js) refuses every service but 22 and OBD
 * 01 / 09, one request at a time (at least 25 ms apart, the same whether the car moves or not), and this app
 * sends nothing while neither its screen nor its widget is shown (for the widget: only its values, more
 * slowly) - but the engine unit's fuel figure, once a second while the engine runs, for the trip computer
 * until the fuel signal's own scaling is learned. Values on screen from one unit go up to 8 in one request
 * (22 <DID> <DID> ...) once a request of its own showed how long each one's reply is. Settings > "Direct engine link
 * (beta)" (off by default) sends the engine unit's reads over the car's network where that is quicker (direct.js).
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { ScaledCanvas, withAlpha } = require('./kit/canvas');
const { modern } = require('./kit/design');
const { Recorder, play } = require('./kit/record');
const { fitText } = require('./kit/text-layout');
const { ReadOnlyDiag, MAX_DIDS } = require('./kit/readonly-diag');
const { hex, NRC } = require('./kit/diag');
const { watchCondition } = require('./kit/condition');
const { decode, format, split, SIZE } = require('./kit/sgbd');
const { ECU } = require('./kit/ecus');
const pack = require('./kit/pack');
const STD = require('./std');
const USEFUL = require('./useful');
const UNITS = require('./units');
const SIG = require('./signals');
const { Watches } = require('./watches');
const SCR = require('./screens');
const TRIPS = require('./trips');
const DEMO = require('./demo');
const { Tops } = require('./tops');
const PICK = require('./picker');
const PICK_CLASSIC = require('./picker_classic');
const PAGES = require('./pages');
const PAGES_CLASSIC = require('./pages_classic');
const LOOK = require('./kit/look');
const { t: translate, plural } = require('./kit/i18n');
const Sim = require('./kit/sim');
const TwinDme = require('./kit/twin_dme');
const HunterTab = require('./hunter_tab');
const { Logger, fixed } = require('./logger');
const { Direct } = require('./direct');

const W = 1600, H = 520;
// how many rows a page of a list has, and how high one is, in the theme shown
const listing = () => (modern() ? PAGES : PAGES_CLASSIC);
/* ---------- the modern theme's shorter lists (design.js) ---------- */
// the engine unit's groups on the Engine page; the others with Settings > All engine values
const MAIN_GROUPS = ['Engine', 'Temperatures', 'Oil', 'Fuel', 'Boost and air', 'Ignition and knock'];
// of those groups, the values few look for: with the same option (a gauge that has one keeps it)
const RARE = new RegExp('^(' + ['Oil pressure \\(absolute\\)', 'Oil level', 'Oil life left \\(by fuel used\\)', 'Engine hours on this oil', 'Fuel in the oil', 'Oil pump duty cycle',
    'Engine oil in the sump', 'Fuel', 'Engine unit', 'Particulate filter', 'Catalyst, .*', 'Fuel tank, .*', 'Fuel tank level', 'Fuel mass flow', 'Fuel quality .*', 'Time since .*', 'Refuelling.*',
    'Charge pressure \\(absolute\\)', 'Boost control deviation', 'Ambient pressure', 'Air charge \\(relative\\)', 'Wastegate .*', 'Knock control adaptation', '.*, cylinder \\d+'].join('|') + ')$');
// the first of the Engine page's groups: these, large (those the car doesn't have make room for the next)
const OVERVIEW = ['Engine oil (after filter)', 'Coolant', 'Gearbox', 'Boost', 'Engine torque', 'Intake air', 'Oil pressure', 'High pressure fuel (rail)', 'Knock control retard (mean)',
    'Ignition angle', 'Engine load', 'Fuel consumption'];
const OVERVIEW_NAME = { 'Engine oil (after filter)': 'Engine oil', 'High pressure fuel (rail)': 'Fuel pressure', 'Knock control retard (mean)': 'Knock retard' };
// a gauge's values (pickGroups): what most gauges show, first
const MOST = ['sig:speed', 'sig:rpm', 'sig:oil', 'sig:coolant', 'Gearbox', 'Boost', 'sig:torque', 'sig:power', 'Oil pressure', 'Intake air', 'sig:flow', 'sig:tcAvg', 'sig:tcKm', 'sig:range', 'sig:gLat', 'sig:gear'];
// the group a car signal is under, where it isn't its own ('': only with All engine values)
const PICK_OF = { coolant: 'Temperatures', oil: 'Temperatures', outside: 'Temperatures', boost: 'Boost and air', tank: 'Oil and fuel', range: 'Oil and fuel', flow: 'Oil and fuel', instant: 'Oil and fuel', oilLevel: 'Oil and fuel',
    odo: 'Trip', avgCons1: 'Trip', avgSpeed1: 'Trip', tripTime: 'Trip', tripDist: 'Trip' };
['oil2', 'powerPct', 'torquePct', 'powerMax', 'torqueMax', 'boostMax', 'tankL', 'tankR', 'fuelRaw', 'gearDisp', 'roll', 'pitch', 'avgCons2', 'avgSpeed2', 'msa', 'running', 'ptFL', 'ptFR', 'ptRL', 'ptRR'].forEach((k) => { PICK_OF[k] = ''; });
const PICK_GROUP = { 'Trip computer': 'Trip', 'Fuel and trip': 'Oil and fuel', Oil: 'Oil and fuel', Fuel: 'Oil and fuel', 'Chassis (raw numbers)': '' };
// the engine unit's values the car itself sends too: once in the list
const TWICE = ['Engine speed', 'Engine torque', 'Accelerator pedal', 'Vehicle speed', 'Gear', 'Coolant', 'Engine oil (after filter)', 'Fuel in the tank', 'Outside', 'Fuel consumption', 'Engine power (engine unit)'];
const IDLE_MS = 30000;            // browsing: back to the buttons after this long untouched
// a full catalog made here first (catalog/), else the built-in one (builtin/); file by file
const LOCAL = pack.open(path.join(__dirname, 'catalog')), BUILTIN = pack.open(path.join(__dirname, 'builtin'));
const CAT = {
    has: (rel) => LOCAL.has(rel) || BUILTIN.has(rel),
    json: (rel) => (LOCAL.has(rel) ? LOCAL : BUILTIN).json(rel),
    get: (rel, key) => (LOCAL.has(rel) ? LOCAL : BUILTIN).get(rel, key),
};
const INDEX = CAT.json('sgbd_index.json');
// a unit type without a catalog of its own uses its family's; every value is still asked on the car
// (0x13: the second engine unit of a V8, DME8FF_L / DME98_L: the same identifiers as its master's, kit/twin_dme.js;
// only for a V8's index)
const CLOSEST = { 0x12: 'DME8FF_R', 0x13: 'DME8FF_R' };
const ABSENT = [0x11, 0x12, 0x31];   // NRCs that mean "this unit has no such value"

// the baked fonts are ASCII + a few signs: German letters spelled out
const ascii = (s) => String(s).replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/Ä/g, 'Ae')
    .replace(/Ö/g, 'Oe').replace(/Ü/g, 'Ue').replace(/ß/g, 'ss').replace(/µ/g, 'u').replace(/[^\x20-\x7e°²³±·]/g, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return dflt; } };
const hexs = (b) => Array.prototype.map.call(b, (x) => hex(x)).join(' ');
const need = (e) => e.f.reduce((m, f) => Math.max(m, f.at + (f.len || SIZE[f.t] || 1)), 0);
/** a value in the unit a Useful entry asks for: { n, u } (unit unchanged when there's no conversion) */
function convert(n, from, to) {
    if (!to || !from || from === to) return { n, u: to || from };
    const k = USEFUL.CONVERT[from] && USEFUL.CONVERT[from][to];
    return k ? { n: n * k, u: to } : { n, u: from };
}

/** a catalog by SGBD name: { sgbd, dids, meta, builtin } or null */
const catalogs = {};
function catalog(sgbd) {
    if (!sgbd) return null;
    if (catalogs[sgbd] !== undefined) return catalogs[sgbd];
    let c = null;
    if (CAT.has(sgbd + '.json')) {
        const dids = CAT.json(sgbd + '.json'), meta = CAT.json(sgbd + '.meta.json');
        if (meta && meta.order) c = { sgbd, dids, meta, builtin: !!meta.builtin };
    }
    catalogs[sgbd] = c;
    return c;
}

/**
 * Started with the car (app.json "autostart"), so the trip computer counts every drive without the app opened. With the
 * trip computer off: idle, nothing watched or asked, until the page is first shown or the trip computer is switched on.
 */
async function lazyStart(ctx) {
    const { ui, settings, log } = ctx;
    const atBoot = ctx.app && String(ctx.app.startReason) === 'AUTOSTART', wanted = () => settings.get('trips') !== false;
    if (!atBoot || wanted() || (ui.isVisible && ui.isVisible('MAIN'))) return runLiveData(ctx);
    log.info('started with the car, trip computer off: idle until opened');
    let done = false;
    const go = (why) => {
        if (done) return;
        done = true;
        log.info('starting now (' + why + ')');
        runLiveData(ctx).catch((e) => log.error('start: ' + (e && e.stack || e)));
    };
    if (ui.onVisible) ui.onVisible((name, on) => { if (name === 'MAIN' && on) go('opened'); });
    settings.onChange(() => { if (wanted()) go('trip computer on'); });
}

mgu.run({ start: lazyStart });

async function runLiveData(ctx) {
    {
        const { ui, settings, log } = ctx;
        const link = new ReadOnlyDiag(ctx.signals, log);
        link.init().catch((e) => log.warn('diagnostic link: ' + e));
        // the engine unit's reads over the car's network instead, where that is quicker (direct.js)
        const direct = new Direct({ log, allowed: () => link.available && !link.parked && ui.isVisible('MAIN'),
            ask: (unit, bytes) => link.physical(unit, bytes[0], bytes.slice(1), 1500, (u) => (u[0] === 0x62 && u[1] === bytes[1] && u[2] === bytes[2]) || (u[0] === 0x7F && u[1] === bytes[0])) });
        link.via = (unit, bytes, wait) => (unit === 0x12 ? direct.request(unit, bytes, wait) : undefined);
        const directSync = () => (settings.get('directLink') === true ? direct.start() : direct.stop());
        directSync();
        const useDemo = () => settings.get('demo') === 'on' || (settings.get('demo') === 'auto' && !link.available);
        const details = () => !!settings.get('details');
        // the modern theme's pages switched on in Settings: one that is off is not made, reads nothing and is not subscribed
        // to. The classic theme has them all
        const pageOn = (k) => !modern() || !!settings.get(k + 'Page');
        // values are read and kept in the car's units (°C, bar, Nm, kW, km, l ...) and shown in the ones Settings names
        // (units.js); AFR from lambda by the fuel: a diesel's engine unit is a DDE
        const U = UNITS.units((k) => settings.get(k), () => { const e = engineUnit(); return !!(e && /^DDE/i.test(e.sgbd || '')); });
        const shownUnit = (u) => U.unit(u);
        /** a value { n, u } in the shown unit, d its decimals there (d: the item's, in the car's unit); it: its entry (lambda) */
        const inUnits = (v, it, d) => (v && typeof v.n === 'number' && !v.raw && !v.bad ? U.shown(Object.assign({}, v, { d: v.d != null ? v.d : d }), it) : v);
        const formatShown = (x, f) => {
            if (!x || x.why || typeof x.value !== 'number' || !f) return format(x, f);
            const v = U.shown({ n: x.value, u: f.u });
            return v.u === f.u ? format(x, f) : format(Object.assign({}, x, { value: v.n, text: undefined }), Object.assign({}, f, { u: v.u }));
        };
        /** a number with its unit as text, in the shown unit: 12.3 km -> "7.6 mi" */
        const unitText = (n, u, d) => { const v = U.shown({ n, u, d }); return v.n.toFixed(v.d) + (v.u ? ' ' + v.u : ''); };

        /* ---------- state ---------- */
        const UNITS_FILE = path.join(ctx.dataDir, 'units.json');
        const scanFile = (u) => path.join(ctx.dataDir, 'scan-' + hex(u.addr) + '.json');
        let units = [];               // [{ addr, index, variant, sgbd, closest, res: { key: result }, ver }]
        let demoUnits = false, phase = 'idle', msg = '', busy = false, version = 0, layoutVer = 0, readCount = 0, refusedCount = 0;
        let sweep = null;             // Read all: { u, rows, i, at }
        const changed = () => { version++; if (loop) loop.kick(); };
        // the car signals' page, as a "unit" for the lists
        const SIGU = { sig: true, addr: 'sig', ver: 0, view: null };
        const relayout = () => { layoutVer++; units.forEach((u) => { u.view = null; u.eview = null; }); if (soloDme) soloDme.eview = null; if (soloSlave) soloSlave.view = null; SIGU.view = null; changed(); };

        function makeUnit(addr, index, demo) {
            const variant = index ? INDEX[hex(addr) + ' ' + index] || null : null;
            let sgbd = variant && catalog(variant) ? variant : null, closest = false;
            const near = CLOSEST[addr] && (addr !== 0x13 || !index || TwinDme.isTwinIndex(index));
            if (!sgbd && near && catalog(CLOSEST[addr])) { sgbd = CLOSEST[addr]; closest = true; }
            const u = { addr, index, variant, sgbd, closest, demo, res: {}, ver: 0, rows: null, energyRows: null, view: null, obd: null };
            // what an earlier Read all found (values from then, until read again)
            const old = readJson(scanFile(u), null);
            if (old && old.index === index && !!old.demo === !!demo && old.res) u.res = old.res;
            if (old && old.obd) u.obd = old.obd;
            return u;
        }
        (function restore() {
            const saved = readJson(UNITS_FILE, null);
            if (!saved || !saved.units) return;
            demoUnits = !!saved.demo;
            units = saved.units.map((s) => makeUnit(s.addr, s.index, demoUnits));
        })();
        const unitName = (u) => ECU[u.addr] || u.variant || 'ECU 0x' + hex(u.addr);
        // the engine unit (0x12) is there on every car this is for: its values are read with or without a scan
        let soloDme = null, soloSlave = null;       // the engine unit without a scan; a twin-unit engine's second one
        function engineUnit() {
            const u = units.find((x) => x.addr === 0x12);
            if (u) return u;
            const demo = useDemo();
            if (!soloDme || !!soloDme.demo !== demo) { soloDme = makeUnit(0x12, null, demo); layoutVer++; }
            return soloDme;
        }
        /*
         * A V8 with two engine units (kit/twin_dme.js): the master's SGBD index says so (asked once, the answer
         * kept), or a scan found a V8's second unit (0x13, with a V8's index). Its bank's
         * values then come from the second unit:
         * on the Engine page under "Bank 2", and for gauges. Never on demo data (the demo car is a B58).
         */
        const twin = new TwinDme(link, { dataDir: ctx.dataDir, log });
        let twinSeen = null;
        const isTwin = () => twin.twin === true || units.some((u) => u.addr === 0x13 && !u.demo && TwinDme.isTwinIndex(u.index));
        /** the twin state (or its cylinders per bank) changed: the Useful lists (what each unit lists) and the pages again */
        function twinCheck() {
            const now = isTwin() + ':' + twin.perBank;
            if (now === twinSeen) return;
            twinSeen = now;
            units.concat(soloDme ? [soloDme] : [], soloSlave ? [soloSlave] : []).forEach((u) => { u.useful = undefined; });
            relayout();
        }
        /*
         * The engine's cylinder count, from the engine unit's own list of its misfire monitors (OBD monitor ids A2 ..
         * = cylinders 1 ..; asked as UDS 22 F6 A0, as M Vitals' kit/dids.js supported() does: the read-only link has
         * no service 06). Its reply 62 F6 A0 b1 b2 b3 b4 is a bit map of A1 .. C0, b1's top bit A1. B38, B48 and B58
         * share one SGBD, and a B48 answers the cylinder 5 and 6 identifiers too: with one engine unit, the cylinders
         * past this count are left out of the Useful lists. Asked once a start (at most CYL_TRIES times, CYL_RETRY_MS
         * apart, while it doesn't answer or refuses; a short or empty list ends it); 0 = not known, all listed as before.
         */
        const CYL_TRIES = 3, CYL_RETRY_MS = 30000;
        let cylinders = 0, cylTries = 0, cylT = 0, cylPending = false;
        function cylCheck() {
            if (cylinders || cylPending || cylTries >= CYL_TRIES || Date.now() - cylT < CYL_RETRY_MS || useDemo() || !link.available) return;
            cylPending = true; cylTries++; cylT = Date.now();
            const ok = (x) => (x[0] === 0x62 && x[1] === 0xF6 && x[2] === 0xA0) || (x[0] === 0x7F && x[1] === 0x22);
            link.physical(0x12, 0x22, [0xF6, 0xA0], 1500, ok).then((x) => {
                cylPending = false;
                // no answer or a refusal (which may be another read's: it doesn't name the identifier): asked again
                if (!x || x[0] !== 0x62) return;
                if (x.length < 7) { cylTries = CYL_TRIES; return; }
                const has = (mid) => (x[3 + ((mid - 0xA1) >> 3)] & (0x80 >> ((mid - 0xA1) & 7))) !== 0;
                let n = 0;
                while (n < 12 && has(0xA2 + n)) n++;
                if (!n) { cylTries = CYL_TRIES; return; }
                cylinders = n;
                log.info('engine: ' + n + ' cylinders (engine unit list)');
                units.concat(soloDme ? [soloDme] : []).forEach((u) => { if (u.addr === 0x12) u.useful = undefined; });
                relayout();
            }, () => { cylPending = false; });
        }
        const wokenT = {};
        let wasRunning = false, carState;
        // the car's own state (both copies): the ignition on (diagnosis, standing: 7 and up) counts as on below
        watchCondition(ctx.signals, log, (n) => { carState = n; });
        setInterval(() => {
            try {
                if (!useDemo() && link.available) twin.detect().then(twinCheck, () => {});
                twinCheck();
                cylCheck();
                // a unit given up on after misses in a row (asleep while the ignition came on, or before the engine
                // started): asked again at once when the engine starts or the ignition comes on, then every 30 s while
                // it runs or the ignition is on (diagnosis, standing). Never with both off: requests to a car that is
                // going to sleep could keep it awake (a parked car's sleep errors in the body module). Waking only lets
                // it be asked: the reads themselves still happen only while a page, the widget or the trip computer
                // wants them (#293: the engine unit stayed "not answering" with the engine running, until a scan)
                const running = engineOn() || carState >= 7, started = running && !wasRunning;
                wasRunning = running;
                if (started && !tripsOn()) driveReset('the car was switched on');
                if (running) units.concat([soloDme, soloSlave]).forEach((u) => {
                    if (!u || u.demo || !u.silent || (!started && Date.now() - (wokenT[u.addr] || 0) < 30000)) return;
                    if (started || !wokenT[u.addr]) log.info('unit ' + hex(u.addr) + ': asked again ' + (started ? '(the engine started or the ignition came on)' : '(then every 30 s while it doesn\'t answer)'));
                    wokenT[u.addr] = Date.now(); u.silent = false; link.wake(u.addr);
                    changed();
                });
            } catch (e) { log.warn('engine units: ' + e); }
        }, 5000);
        /** the second engine unit (0x13) of a twin-unit engine, scanned or not; null on any other car and on demo data */
        function slaveUnit() {
            if (!isTwin() || useDemo()) return null;
            const u = units.find((x) => x.addr === 0x13);
            if (u) return u.demo ? null : u;
            if (!soloSlave) { soloSlave = makeUnit(0x13, null, false); layoutVer++; }
            return soloSlave;
        }
        /*
         * A Useful entry's name as shown: on a twin-unit engine the values each unit has for its own bank (those in
         * USEFUL.BANK2 but its cylinders') are "Bank 1: ..." on the master and "Bank 2: ..." on the second unit.
         */
        const PER_BANK = USEFUL.BANK2(4).reduce((m, g) => { g.items.forEach((i) => { if (!/, cylinder \d+$/.test(i.name)) m[i.name] = 1; }); return m; }, {});
        const bankName = (u, item) => (!u || !PER_BANK[item.name] || !isTwin() ? item.name
            : u.addr === 0x13 ? 'Bank 2: ' + item.name : u.addr === 0x12 ? 'Bank 1: ' + item.name : item.name);
        const unitAt = (addr) => (addr === 0x12 ? engineUnit() : addr === 0x13 ? slaveUnit() || units.find((y) => y.addr === addr) || null
            : units.find((y) => y.addr === addr) || null);

        /* ---------- values of a unit ---------- */
        // rows: one per value; key = what is asked ('F190', 'OBD 0C', '4A36'), field = which value of its reply
        function rowsOf(u, energy = false) {
            if (energy && u.energyRows) return u.energyRows;
            if (!energy && u.rows) return u.rows;
            const rows = [];
            const add = (key, e, kind) => e.f.forEach((f, i) => rows.push({ key, e, field: i, kind }));
            Object.keys(STD.IDENT).forEach((k) => add(k, STD.IDENT[k], 'std'));
            if (u.addr === 0x12) {
                Object.keys(STD.OBD).forEach((k) => add(k, STD.OBD[k], 'obd'));
                Object.keys(STD.INFO).forEach((k) => add(k, STD.INFO[k], 'std'));
                // the misfire monitors (#344): only for the Useful lists, a full list doesn't ask them one by one
                if (energy) Object.keys(STD.MON).forEach((k) => add(k, STD.MON[k], 'std'));
            }
            const c = catalog(u.sgbd);
            if (c && (energy || !c.builtin || !USEFUL.bySgbd[u.sgbd])) { // curated battery catalogs are reserved for Energy
                c.meta.order.forEach((did) => {
                    const e = c.dids[did];
                    if (e.sid === undefined) { e.sid = 0x22; e.id = parseInt(did, 16); }
                    if (e.sid === 0x22 && (e.id >> 8) === 0xF1 && STD.IDENT[did]) return;     // already there
                    add(did, e, 'sgbd');
                });
            }
            if (energy) u.energyRows = rows; else u.rows = rows;
            return rows;
        }
        const enumsOf = (u, row) => (row.kind === 'sgbd' ? catalog(u.sgbd).meta.enums : STD.ENUMS);
        // what a result means for the lists: ok / absent (unit has no such value) / refused / silent / unread
        const state = (r) => (!r ? 'unread' : r.ok ? 'ok' : r.nrc !== undefined ? (ABSENT.indexOf(r.nrc) >= 0 ? 'absent' : 'refused') : 'silent');
        const obdSupported = (u, row) => row.kind !== 'obd' || (u.obd && u.obd.indexOf(row.e.id) >= 0);

        function nameOf(u, row) {
            const f = row.e.f[row.field];
            if (row.kind !== 'sgbd') return f.d || row.e.d;
            const de = f.d || row.e.d, multi = row.e.f.length > 1 && !f.d;
            let s = CAT.get(u.sgbd + '.en.json', de) || de;
            if (!s || s === '-') s = f.n && f.n !== '-' ? f.n : row.e.a;
            return ascii(s) + (multi ? ' (' + (row.field + 1) + ')' : '');
        }
        const sourceOf = (row) => (row.kind === 'sgbd' ? row.key + (row.e.f.length > 1 ? '.' + (row.field + 1) : '') : row.key);

        /* ---------- Useful (useful.js): the values worth a look, in groups ---------- */
        // each entry's candidates resolved to rows of this unit; one the unit type doesn't list is left out
        function usefulOf(u) {
            if (u.useful !== undefined) return u.useful;
            // items marked only: 'twin' / 'single' (useful.js) by the engine's units; the second unit: its bank's list
            const two = isTwin();
            const groups = u.addr === 0x13 ? (two ? USEFUL.BANK2(twin.perBank) : null) : USEFUL[u.addr] || USEFUL.bySgbd[u.sgbd];
            if (!groups) return (u.useful = null);
            // and the engine unit's cylinders past the engine's own count (one engine unit, the count known: cylCheck())
            const fits = (item) => (!item.only || (item.only === 'twin') === two)
                && !(u.addr === 0x12 && !two && cylinders && item.cyl > cylinders && !u.demo)
                // (an entry checked for some unit types only: on another, the same identifier may mean something else; the
                // unit's own type, not the closest catalog it may be read with: an N55's MEVD17 gets DME8FF_R's)
                && (!item.sgbd || item.sgbd.indexOf(u.variant) >= 0);
            const index = {};
            rowsOf(u, true).forEach((row) => { index[row.key + '/' + row.field] = row; });
            const find = (c) => index[c.indexOf('/') > 0 ? c : c + '/0'];
            u.useful = groups.map((g) => {
                const items = g.items.filter(fits).map((item) => {
                    if (item.all) return { item, cands: [], parts: null, members: [] };
                    const cands = (item.c || []).map(find).filter(Boolean), parts = item.minus ? item.minus.map(find) : null;
                    // with: read along, where this unit has it (the knocks this drive: knock control's retard)
                    const along = !item.withSgbd || item.withSgbd.indexOf(u.variant) >= 0 ? (item.with || []).map(find).filter(Boolean) : [];
                    return (parts ? parts.every(Boolean) : cands.length) ? { item, cands, parts, along } : null;
                }).filter(Boolean);
                // an "all" entry (every cylinder's misfires): the entries before it whose name starts with its prefix,
                // read as its parts; one with fewer than two of them is left out
                items.forEach((ur) => {
                    if (!ur.members) return;
                    ur.members = items.filter((m) => !m.members && !m.parts && m.item.name.indexOf(ur.item.all) === 0);
                    ur.parts = ur.members.map((m) => m.cands[0]);
                });
                return { group: g.group, items: items.filter((ur) => !ur.members || ur.members.length >= 2) };
            }).filter((g) => g.items.length);
            return u.useful;
        }
        // could the unit have it? (not refused as missing, OBD PID supported or not known yet)
        const maybe = (u, row) => state(u.res[row.key]) !== 'absent' && (row.kind !== 'obd' || !u.obd || u.obd.indexOf(row.e.id) >= 0);
        /** one candidate's value for an entry: { n, u } / { text } / { bad } (no data) / { why } / { s, r } (not read, refused ...) */
        function usefulOne(u, ur, row) {
            const it = ur.item, s = state(u.res[row.key]);
            if (s !== 'ok') return { s, r: u.res[row.key] };
            const v = valuesOf(u, row), x = v && v[row.field], f = row.e.f[row.field];
            if (!x || x.why) return { why: x ? x.why : '?' };
            if (it.bad && it.bad.indexOf(x.raw) >= 0) return { bad: true };
            if (it.map && it.map[x.raw] !== undefined) return { text: it.map[x.raw] };
            if (x.text !== undefined && x.text !== '') return { text: String(x.text) };
            if (typeof x.value !== 'number') return { text: String(x.value) };
            const c = convert(x.value, f.u, it.u);
            if (c.u === '°C' && c.n < -45) return { bad: true };          // an unset temperature (-48, -273)
            if (it.lin) c.n = it.lin[0] + it.lin[1] * c.n;
            return c;
        }
        /**
         * The candidate an entry shows and asks: the first with a real value or not read yet, else the first
         * that may have one, else the first (some identifiers are refused in one state and answer in another:
         * the oil life with the engine running; it is asked again every 30 s)
         */
        function active(u, ur) {
            const held = heldRow(u, ur);
            if (held) return held;
            const m = ur.cands.filter((r) => maybe(u, r));
            return m.find((r) => { const s = state(u.res[r.key]); return s === 'unread' || (s === 'ok' && !usefulOne(u, ur, r).bad); }) || m[0] || ur.cands[0] || null;
        }
        /** a drive total's identifier that has counted this drive: kept, answering just now or not */
        function heldRow(u, ur) {
            if (!ur.item.count) return null;
            const key = dc.held(ur.cands.map((r) => countKey(u, r.key)));
            return key === null ? null : ur.cands.find((r) => countKey(u, r.key) === key);
        }
        const usefulRows = (u, ur) => (ur.parts ? ur.parts : [active(u, ur)]).filter(Boolean);
        /** a Useful entry's value: what usefulOne gives (for a "minus" entry the difference of its two) */
        function usefulRaw(u, ur) {
            // every cylinder's: the total as its number, each cylinder's count in cyls (null: none yet)
            if (ur.members) {
                const vs = ur.members.map((m) => usefulRaw(u, m)), cyls = vs.map((v) => (typeof v.n === 'number' ? v.n : null));
                if (cyls.every((c) => c === null)) return vs[0] || { s: 'absent' };
                return { n: cyls.reduce((a, c) => a + (c || 0), 0), u: '', cyls, names: ur.members.map((m) => m.item.cyl || '?') };
            }
            // this drive's total (useful.js count) once its value reads, 0 until its first reading this drive; one that has
            // counted stays shown while the unit doesn't answer (a "-" for one cylinder while parking, #344)
            if (ur.item.count) {
                const h = heldRow(u, ur);
                if (h) return { n: dc.get(countKey(u, h.key)), u: '' };
                const a = active(u, ur), v = a ? usefulOne(u, ur, a) : { s: 'absent' };
                return typeof v.n === 'number' || v.text !== undefined ? { n: dc.get(countKey(u, a.key)), u: '' } : v;
            }
            if (ur.parts) {
                const a = usefulOne(u, ur, ur.parts[0]), b = usefulOne(u, ur, ur.parts[1]);
                return typeof a.n === 'number' && typeof b.n === 'number' ? { n: a.n - b.n, u: a.u } : typeof a.n === 'number' ? b : a;
            }
            return active(u, ur) ? usefulOne(u, ur, active(u, ur)) : { s: 'absent' };
        }
        const refusal = (r) => (details() ? 'refused: ' + (NRC[r.nrc] || 'NRC ' + hex(r.nrc)) : 'not available');
        /** what a Useful entry shows: { text, dim, warn } */
        function usefulValue(u, ur) {
            const it = ur.item, v = inUnits(usefulRaw(u, ur), it, it.d == null ? 2 : it.d);
            if (v.cyls) return { text: v.n + ' total  ·  ' + v.cyls.map((c) => (c === null ? '-' : c)).join('  ') };
            if (typeof v.n === 'number') {
                const s = v.n.toFixed(v.d == null ? 2 : v.d);
                return { text: (/^-0(\.0+)?$/.test(s) ? s.slice(1) : s) + (v.u ? ' ' + v.u : '') };       // no '-0.00'
            }
            if (v.text !== undefined) return { text: v.text };
            if (v.bad) return { text: 'no data', dim: true };
            if (v.why) return { text: v.why, dim: true };
            if (v.s === 'refused') return { text: refusal(v.r), warn: details(), dim: !details() };
            if (v.s === 'silent') return { text: 'no reply', dim: true };
            if (v.s === 'absent') return { text: 'not available now', dim: true };
            return { text: '...', dim: true };
        }
        /** where a Useful entry's value comes from: its identifier ('4402', '4205 - 4201') */
        const usefulSource = (u, ur) => (ur.members ? ur.parts.map((r) => r.key).join(' ') : ur.parts ? ur.item.minus.join(' - ') : ((a) => (a ? a.key + (a.field ? '/' + a.field : '') : ''))(active(u, ur)));

        /** a unit's page: the rows the Show setting lets through */
        function view(u) {
            const show = settings.get('show');
            if (u.view && u.view.ver === u.ver && u.view.show === show) return u.view.rows;
            const rows = rowsOf(u).filter((row) => {
                const s = state(u.res[row.key]);
                if (show === 'answering') return s === 'ok';
                if (show === 'all') return true;
                return maybe(u, row);          // (an OBD-II value until the unit said which it has: asked, then)
            });
            u.view = { ver: u.ver, show, rows };
            return rows;
        }
        /** the Engine page: the engine unit's Useful list, those it may have; for a type without one, its OBD-II values */
        function engineView() {
            if (!modern()) return classicEngineView();
            const u = engineUnit(), s2 = slaveUnit(), ver = u.ver + ':' + (s2 ? s2.addr + '.' + s2.ver : '-') + ':' + scrolls;
            if (u.eview && u.eview.ver === ver) return u.eview.rows;
            const rows = [], groups = usefulOf(u), all = settings.get('allValues');
            const wanted = (g) => all || MAIN_GROUPS.indexOf(g) >= 0, may = (x, ur) => mayHave(x, ur) && (all || !RARE.test(ur.item.name));
            const bank2 = (s2 ? usefulOf(s2) || [] : []).filter((g) => wanted(g.group));
            if (groups && groups.length) {
                const has = {};
                groups.forEach((g) => g.items.forEach((ur) => { if (mayHave(u, ur) && !has[ur.item.name]) has[ur.item.name] = ur; }));
                const first = OVERVIEW.filter((n) => has[n]).slice(0, scrolls ? 9 : PAGES.ROWS);
                if (first.length) { rows.push({ header: 'Overview' }); first.forEach((n) => rows.push({ useful: has[n], tile: true })); }
                groups.forEach((g) => {
                    if (g.group === '12 V' || !wanted(g.group)) return;    // (12 V: on Battery; every group stays available to gauges)
                    const items = g.items.filter((ur) => may(u, ur));
                    if (!items.length) return;
                    rows.push({ header: g.group });
                    items.forEach((ur) => rows.push({ useful: ur }));
                });
                // a twin-unit engine: bank 2's values from its own unit, each row with that unit
                bank2.forEach((g) => {
                    const items = g.items.filter((ur) => may(s2, ur));
                    if (!items.length) return;
                    // (in the group of the same name, after bank 1's)
                    const same = (n) => rows.some((x) => !x.tile && x.useful && x.useful.item.name === n);
                    const more = items.map((ur) => ({ unit: s2, useful: ur, both: same(ur.item.name) })), at = rows.findIndex((x) => x.header === g.group);
                    let end = at < 0 ? rows.length : at + 1;
                    if (at < 0) rows.push({ header: g.group }); else while (end < rows.length && !rows[end].header) end++;
                    rows.splice.apply(rows, [at < 0 ? rows.length : end, 0].concat(more));
                });
            } else {
                const obd = rowsOf(u).filter((row) => row.kind === 'obd' && maybe(u, row));
                if (obd.length) { rows.push({ header: 'OBD-II' }); obd.forEach((row) => rows.push(row)); }
            }
            u.eview = { ver, rows };
            return rows;
        }
        /** in the classic theme: every group, bank 2's under headers of their own */
        function classicEngineView() {
            const u = engineUnit(), s2 = slaveUnit(), ver = 'classic:' + u.ver + ':' + (s2 ? s2.addr + '.' + s2.ver : '-');
            if (u.eview && u.eview.ver === ver) return u.eview.rows;
            const rows = [], groups = usefulOf(u);
            if (groups && groups.length) {
                groups.forEach((g) => {
                    if (g.group === '12 V') return;    // shown on Energy, but remains available to gauges
                    const items = g.items.filter((ur) => mayHave(u, ur));
                    if (!items.length) return;
                    rows.push({ header: g.group });
                    items.forEach((ur) => rows.push({ useful: ur }));
                });
                // a twin-unit engine: bank 2's values from its own unit, each row with that unit
                (s2 ? usefulOf(s2) || [] : []).forEach((g) => {
                    const items = g.items.filter((ur) => mayHave(s2, ur));
                    if (!items.length) return;
                    rows.push({ header: translate('Bank 2') + ': ' + translate(g.group) });
                    items.forEach((ur) => rows.push({ unit: s2, useful: ur }));
                });
            } else {
                const obd = rowsOf(u).filter((row) => row.kind === 'obd' && maybe(u, row));
                if (obd.length) { rows.push({ header: 'OBD-II' }); obd.forEach((row) => rows.push(row)); }
            }
            u.eview = { ver, rows };
            return rows;
        }
        /** a view's rows by their headers: [{ name, rows }] */
        function groupsOf(rows) {
            if (rows.groups) return rows.groups;
            const out = [];
            rows.forEach((x) => { if (x.header) out.push({ name: x.header, rows: [] }); else { if (!out.length) out.push({ name: '', rows: [] }); out[out.length - 1].rows.push(x); } });
            return (rows.groups = out);
        }
        /** Battery (classic: Energy): only the 12 V, 48 V battery and converter values selected in useful.js. */
        function energyView() {
            const rows = [], energyUnits = [engineUnit()].concat(
                units.filter((u) => u.addr !== 0x12 && USEFUL.bySgbd[u.sgbd])
            );
            energyUnits.forEach((u) => {
                (usefulOf(u) || []).forEach((g) => {
                    if (g.group !== '12 V' && g.group !== '48 V battery' && g.group !== '48 V / 12 V converter') return;
                    const items = g.items.filter((ur) => (ur.parts ? ur.parts.every((p) => maybe(u, p)) : ur.cands.some((r) => maybe(u, r))));
                    if (!items.length) return;
                    rows.push({ header: modern() ? g.group : g.group + ' · ' + unitName(u) });
                    items.forEach((useful) => rows.push({ unit: u, useful }));
                });
            });
            if (modern() && (!units.some((u) => u.sgbd === 'BATT48') || !units.some((u) => u.sgbd === 'PCU48'))) rows.push({ header: '48 V' });
            if (!units.some((u) => u.sgbd === 'BATT48')) {
                rows.push({ note: true, name: '48 V battery: scan required; absence is inconclusive', text: 'Not identified' });
            }
            if (!units.some((u) => u.sgbd === 'PCU48')) {
                const unsupported = units.some((u) => u.variant === 'PCU48_2');
                rows.push({ note: true, name: unsupported ? '48 V converter: PCU48_2' : '48 V converter: scan required',
                    text: unsupported ? 'Unsupported layout' : 'Not identified' });
            }
            return rows;
        }

        /* ---------- Car signals (signals.js): what the car sends the head unit on its own ---------- */
        // no request to any control unit; subscribed the first time they are shown, each field's newest
        // struct kept as it comes ('iface field' -> { v, t }); the demo's apart from the car's
        const SIG_FILE = path.join(ctx.dataDir, 'signals.json');
        const sigLast = {}, sigDemoLast = {}, demoSt = {}, sim = new Sim();
        const flow = new SIG.Flow(readJson(SIG_FILE, {}).fuelK), demoFlow = new SIG.Flow(0.0036);
        let sigVer = 0, sigDrawn = 0, sigSubs = null, sigAny = false, learnT = 0;
        const native = () => !!(ctx.signals.hasNative && ctx.signals.hasNative());
        const sigDemo = () => settings.get('demo') === 'on' || (settings.get('demo') === 'auto' && !sigAny && !native());
        const flowNow = () => (sigDemo() ? demoFlow : flow);
        // a signal shown without details: one whose scaling is known (raw numbers only with the details)
        const sigListed = (it) => details() || !it.raw;

        const GEAR_PROBE = { 'de.bmw.infotainment.displaydata.DisplayDataServer2 functionalLibraryData': 'gear',
            'de.bmw.infotainment.displaydataserver.DisplayDataServer functionalLibraryData': 'currentGear' };
        const gearSeen = {};
        let gearLogs = 0;
        function sigFeed(i, f, v, demo) {
            if (!v || typeof v !== 'object') return;
            const t = Date.now(), key = i + ' ' + f;
            if (demo) sigDemoLast[key] = { v, t };
            else {
                // the first of each field to the log: what the car really sends (enum names or numbers ...)
                if (!sigLast[key]) log.info('signal ' + SIG.short(i) + '.' + f + ': ' + JSON.stringify(v).slice(0, 400));
                // the cluster's display gear (#301): its every new number, which the 400 characters above cut off
                const gm = GEAR_PROBE[key];
                if (gm && v[gm] !== gearSeen[key] && gearLogs < 60) { gearSeen[key] = v[gm]; gearLogs++; log.info('display gear: ' + SIG.short(i) + '.' + gm + ' = ' + JSON.stringify(v[gm]) + ' with ' + JSON.stringify({ speed: v.speed, rpm: v.rpm !== undefined ? v.rpm : v.pointerPositionRevolution })); }
                sigLast[key] = { v, t }; sigAny = true;
            }
            if (f === 'statusInjectionVolume') (demo ? demoFlow : flow).feed(v.injectionVolumeFuelEngine, t);
            sigVer++;
        }
        // In the background only the fields of the trip computer and the fuel scaling (TRIP_IDS and the injection counter)
        // are watched, so the car wakes the app for nothing else (watches.js); every field while a page or the widget
        // shows signals, let go EXTRA_KEEP_MS after they are gone.
        const TRIP_IDS = ['speed', 'running', 'odo', 'tank'], EXTRA_KEEP_MS = 60000;
        const UNITS_IFACE = 'de.bmw.infotainment.vehicle.Vehicle', INJECTION = 'de.bmw.infotainment.vehicle.CDS2';
        const tripFields = { [INJECTION]: ['statusInjectionVolume'] };
        TRIP_IDS.forEach((id) => SIG.sourcesOf(SIG.ITEMS[id]).forEach((x) => { const l = tripFields[x.i] || (tripFields[x.i] = []); if (l.indexOf(x.f) < 0) l.push(x.f); }));
        const isTrip = (k) => { const [i, f] = k.split(' '); return (tripFields[i] || []).indexOf(f) >= 0; };
        const watches = new Watches({ signals: ctx.signals, log, feed: (i, f, v) => sigFeed(i, f, v, false), poll: SIG.POLL });
        let sigFull = false, sigHiddenT = 0;
        function sigStart(full) {
            if (!native()) return;
            if (!sigSubs) {
                sigSubs = true;
                sigFull = !!full;
                watches.need(full ? SIG.fields() : tripFields);
                log.info('car signals: subscribing ' + (full ? 'the shown ones' : 'the trip computer\'s fields'));
                let units = null;
                watches.ready().then(() => ctx.signals.watch(UNITS_IFACE, '1', {
                    // the car's pressure unit: boost and tyre pressures come in it
                    statusNewCurrentUnitsStatusExt: (v) => {
                        const p = SIG.pressUnitOf(v && v.unitOfMeasurementAirPressure);
                        if (p === SIG.units.press) return;
                        SIG.units.press = p;
                        log.info('car units: pressure ' + (p || '?'));
                    },
                }, log)).then((x) => { units = x; log.info('car signals: ' + watches.list().concat(x).map((y) => SIG.short(y.iface) + (y.error ? ' (error: ' + y.error + ')' : '')).join(' ')); });
                setTimeout(() => {
                    const names = (on) => watches.list().concat(units || []).filter((y) => !!y.available === on).map((y) => SIG.short(y.iface)).join(' ') || 'none';
                    log.info('car signals after 15 s: offered ' + names(true) + '; not offered ' + names(false));
                }, 15000);
                return;
            }
            if (full) {
                sigHiddenT = 0;
                if (sigFull) return;
                sigFull = true;
                log.info('car signals: subscribing the shown ones too');
                watches.need(SIG.fields());
            } else if (sigFull) {
                if (!sigHiddenT) sigHiddenT = Date.now();
                else if (Date.now() - sigHiddenT > EXTRA_KEEP_MS) {
                    sigFull = false; sigHiddenT = 0;
                    watches.need(tripFields);
                    // their last values are old once let go: none shown until new ones come
                    Object.keys(sigLast).forEach((k) => { if (!isTrip(k)) delete sigLast[k]; });
                    log.info('car signals: the shown ones let go (hidden ' + EXTRA_KEEP_MS / 1000 + ' s)');
                }
            }
        }

        /** a signal's value now: { n, u } / { n, raw, x } / { text, dim } / { bad } / null (nothing came) */
        function sigValue(it, depth) {
            if (it.tc) return tripItem(it.tc);
            if (it.flow) {
                const fl = flowNow(), n = fl.lph(Date.now());
                if (n !== null) return { n, u: 'l/h' };
                return fl.last ? { text: fl.k ? '...' : 'calibrating', dim: true, calib: !fl.k } : null;
            }
            if (it.calc) {
                return it.calc((id) => {
                    const x = (depth || 0) < 3 && SIG.ITEMS[id] ? sigValue(SIG.ITEMS[id], (depth || 0) + 1) : null;
                    return x && ((typeof x.n === 'number' && !x.raw) || x.calib) ? x : null;
                });
            }
            const store = sigDemo() ? sigDemoLast : sigLast;
            const best = SIG.pick(it, store);
            return best ? SIG.value(it, best.s, best.x.v) : null;
        }
        /** what a signal shows: { text, dim } */
        function sigText(it) {
            const v = inUnits(sigValue(it), it, it.d == null ? 1 : it.d);
            if (!v) return { text: sigSubs || sigDemo() ? 'no data' : '...', dim: true };
            if (v.bad) return { text: 'no data', dim: true };
            if (v.text !== undefined) return { text: v.text, dim: !!v.dim };
            if (v.raw) return { text: v.x ? '0x' + hex(v.n, 4) : String(v.n) };
            const s = v.n.toFixed(v.d == null ? 1 : v.d);
            return { text: (/^-0(\.0+)?$/.test(s) ? s.slice(1) : s) + (v.u ? ' ' + v.u : '') };
        }
        const sigSource = (it) => (it.tc ? 'trip computer' : it.calc || it.flow ? 'calculated' : SIG.short(it.i) + '.' + it.f) + (it.q ? '  ·  scale?' : it.raw ? '  ·  raw' : '');
        /** the Signals page's rows: group headings and the signals listed */
        function sigView() {
            const d = details(), c = SIGU.view;
            if (c && c.details === d) return c.rows;
            const rows = [];
            SIG.GROUPS.forEach((g) => {
                const items = g.items.filter((it) => !it.tc && sigListed(it));
                if (!items.length) return;
                rows.push({ header: g.group });
                items.forEach((it) => rows.push({ sig: it }));
            });
            if (!c || c.rows.length !== rows.length) SIGU.ver++;
            SIGU.view = { details: d, rows };
            return rows;
        }

        /**
         * The engine unit's fuel consumption (l/h) just read - its own figure or the fuel mass - that the
         * fuel signal learns its scaling from: { u, rows, got: { lph, t } | null }; rows = what to ask it for that
         */
        const FUEL = ['Fuel consumption', 'Fuel mass flow'];
        /*
         * A twin-unit engine (kit/twin_dme.js): 5656 is each unit's own bank ("LOKAL" in the SGBD), so the master's
         * only counts with the second unit's added; the engine's total (OBD 5E) is taken as it is, and the mass flow
         * (4521, not known to be the whole engine's) not at all. Half the engine's fuel would teach the fuel signal
         * a wrong scaling for good (data/signals.json).
         */
        const LOCAL_FUEL = ['5656'];
        function dmeFuel() {
            const u = engineUnit();
            if (u.demo) return null;
            const list = [], s2 = slaveUnit();
            (usefulOf(u) || []).forEach((g) => g.items.forEach((ur) => { if (FUEL.indexOf(ur.item.name) >= 0) list.push(ur); }));
            let got = null;
            const fresh = (x, row) => { const r = row && x.res[row.key]; return r && Date.now() - r.t <= 1500 ? r : null; };
            const lph = (x, ur, row) => { const v = usefulOne(x, ur, row); return typeof v.n === 'number' ? (v.u === 'kg/h' ? v.n / 0.745 : v.n) : null; };     // petrol: 0.745 kg a litre
            // one engine unit or two not known yet (the master's SGBD index not answered): asked, but nothing learned
            const unsure = !s2 && !twin.known() && !isTwin();
            if (!s2) {
                list.forEach((ur) => {
                    const row = active(u, ur), r = fresh(u, row);
                    if (got || !r) return;
                    const v = lph(u, ur, row);
                    if (v !== null) got = { lph: v, t: r.t };
                });
                return { u, rows: list.map((ur) => active(u, ur)).filter(Boolean), got: unsure ? null : got };
            }
            const rows = [], more = [];
            const cons = list.find((ur) => ur.item.name === 'Fuel consumption');
            const ur2 = ((usefulOf(s2) || []).find((g) => g.items.some((x) => x.item.name === 'Fuel consumption')) || { items: [] })
                .items.find((x) => x.item.name === 'Fuel consumption');
            // the first source that can give the whole engine's figure, and only that one is asked
            (cons ? cons.cands : []).some((row) => {
                if (!maybe(u, row)) return false;
                if (LOCAL_FUEL.indexOf(row.key) >= 0) {
                    // bank 2's figure: the same identifier on the second unit
                    const row2 = ur2 && ur2.cands.find((x) => x.key === row.key);
                    if (!row2 || !maybe(s2, row2)) return false;
                    rows.push(row); more.push(row2);
                    const r = fresh(u, row), r2 = fresh(s2, row2);
                    const a = r && lph(u, cons, row), b = r2 && lph(s2, ur2, row2);
                    if (typeof a === 'number' && typeof b === 'number') got = { lph: a + b, t: Math.min(r.t, r2.t) };
                    return true;
                }
                rows.push(row);
                const r = fresh(u, row), v = r && lph(u, cons, row);
                if (typeof v === 'number') got = { lph: v, t: r.t };
                return true;
            });
            return { u, rows, got, more: more.length ? { u: s2, rows: more } : null };
        }
        /** something that passes test(value) is shown: on the page on screen or on the home-screen widget */
        function shownBy(test) {
            if (widgetItems().some(test)) return true;
            if (!ui.isVisible('MAIN')) return false;
            const pg = current();
            if (pg.group === 'signals') return shownRows(pg).some((r) => r.sig && test({ isSig: true, sig: r.sig }));
            return itemsOf(pg).some(test);
        }
        const fuelShown = () => shownBy((x) => !!(x.isSig && x.sig && (x.sig.flow || x.sig.id === 'instant')));
        // the signals shown: subscribed then, redrawn up to 10 times a second, the demo fed, the fuel scaling learned
        const sigShown = () => shownBy((x) => !!x.isSig);
        // (a throw here would end the app: the unit then wipes its data, and removes it the second time)
        let sigErrs = 0, sigIdle = false, sigSkip = 0;
        setInterval(() => { try { sigTick(); } catch (e) { if (sigErrs++ % 600 === 0) log.warn('car signals (' + sigErrs + 'x): ' + (e && e.stack || e)); } }, 100);
        function sigTick() {
            // nothing shown: twice a second is plenty for the fuel scaling
            if (sigIdle && ++sigSkip % 5) return;
            const shown = sigShown();
            sigIdle = !shown;
            if (!shown && !tripsOn()) { if (sigFull) sigStart(false); return; }   // the trip computer: subscribed, and the fuel scaling learned, in the background
            sigStart(shown);
            if (shown && sigDemo()) { const t = Date.now(); SIG.demo(sim.sample(t), t, demoSt).forEach((x) => sigFeed(x[0], x[1], x[2], true)); }
            const d = !sigDemo() && flow.last ? dmeFuel() : null;
            if (d && d.got && d.got.t !== learnT) {
                learnT = d.got.t;
                if (flow.learn(d.got.lph, Date.now())) {
                    log.info('fuel signal: ' + flow.rate.toFixed(1) + ' counts/s at ' + d.got.lph.toFixed(2) + ' l/h -> ' + flow.k.toPrecision(4) + ' l/h per count/s (spread ' + flow.spread.toFixed(2) + ')');
                    try { fs.writeFileSync(SIG_FILE, JSON.stringify({ at: Date.now(), fuelK: flow.k })); } catch (e) { log.warn('save signals: ' + e); }
                }
            }
            if (shown && sigVer !== sigDrawn) { sigDrawn = sigVer; changed(); }
        }
        // the raw numbers of the values whose scaling is still to be checked, every minute while shown
        setInterval(() => { try { sigLogRaw(); } catch (e) { log.warn('car signals raw: ' + e); } }, 60000);
        function sigLogRaw() {
            if (!sigAny || !sigShown()) return;
            const parts = [];
            Object.keys(SIG.ITEMS).forEach((id) => {
                const it = SIG.ITEMS[id];
                if (!it.q && !it.raw) return;
                SIG.sourcesOf(it).forEach((s) => { const x = sigLast[s.i + ' ' + s.f]; if (x && s.m && x.v[s.m] !== undefined) parts.push(id + '=' + x.v[s.m]); });
            });
            const d = flow.last ? dmeFuel() : null;
            parts.push('fuel ' + (flow.rate === null ? '-' : flow.rate.toFixed(1)) + ' counts/s, k ' + (flow.k ? flow.k.toPrecision(4) : 'not learned')
                + (d && d.got ? ', engine unit ' + d.got.lph.toFixed(2) + ' l/h' : ''));
            log.info('car signals raw: ' + parts.join(' '));
        }

        /* ---------- Trip computer (trips.js): every drive, in the background ---------- */
        // fed twice a second from what the car sends (never the demo's): speed, engine, odometer, tank and the fuel
        // flow - the fuel signal once its scaling is learned, until then the engine unit's own figure (asked once a
        // second while the engine runs). data/trips.json: at a trip's start and end, every minute during one.
        const TRIPS_FILE = path.join(ctx.dataDir, 'trips.json');
        const tc = new TRIPS.Trips(readJson(TRIPS_FILE, null));
        let tcSaved = tc.ver, tcSavedAt = 0, tcDrawn = -1, tcErrs = 0;
        const tripsOn = () => settings.get('trips') !== false;
        const currency = () => settings.get('currency') || 'EUR';
        /** a car signal as the car sent it (never the demo's), null when none came (or it is older than maxAge) */
        function realValue(id, maxAge) {
            const it = SIG.ITEMS[id];
            const best = SIG.pick(it, sigLast);
            if (!best || (maxAge && Date.now() - best.x.t > maxAge)) return null;
            const v = SIG.value(it, best.s, best.x.v);
            return v && !v.bad ? v : null;
        }
        const engineOn = () => { const r = realValue('running'); return !!r && (r.text === 'running' || r.text === 'starting'); };
        // the fuel signal's scaling not learned yet: the engine unit is asked for its fuel figure while the engine runs
        const tripsNeedDme = () => tripsOn() && !flow.k && engineOn() && !engineUnit().demo && !engineUnit().silent;
        function saveTrips() {
            try {
                fs.writeFileSync(TRIPS_FILE + '.tmp', JSON.stringify(tc));
                fs.renameSync(TRIPS_FILE + '.tmp', TRIPS_FILE);
                tcSaved = tc.ver; tcSavedAt = Date.now();
            } catch (e) { log.warn('save trips: ' + e); }
        }
        // the head unit going to sleep ends the app (kit/mgu.js): the trip so far is kept
        process.on('exit', () => { if (tc.ver !== tcSaved) saveTrips(); });
        /** the fuel flow now: { lph, src } (lph null: no figure) */
        function tripFuel(now) {
            if (flow.k && flow.last) { const v = flow.lph(now); if (v !== null) return { lph: v, src: 'signal' }; }
            const d = dmeFuel();
            if (d && d.got && now - d.got.t < 3000) return { lph: d.got.lph, src: 'engine unit' };
            return { lph: null, src: null };
        }
        const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const pad2 = (n) => (n < 10 ? '0' : '') + n;
        const clock = (ms) => { const d = new Date(ms); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
        const day = (ms) => { const d = new Date(ms); return d.getDate() + ' ' + MON[d.getMonth()]; };
        const dur = (ms) => Math.floor(ms / 3600000) + ':' + pad2(Math.floor(ms / 60000) % 60);
        const tripLine = (tr) => tr.km.toFixed(1) + ' km, ' + tr.l.toFixed(2) + ' l' + (TRIPS.per100(tr.km, tr.l) !== null ? ' (' + TRIPS.per100(tr.km, tr.l).toFixed(1) + ' l/100 km)' : '')
            + ', ' + dur(tr.driveMs) + ' h driving, ' + dur(tr.idleMs) + ' h standing (' + (tr.lIdle || 0).toFixed(2) + ' l), fuel from ' + (tr.src || 'nothing') + (tr.noFuelMs > 60000 ? ' (none for ' + dur(tr.noFuelMs) + ' h)' : '')
            + (tr.odo0 !== null ? ', odometer ' + tr.odo0 + '-' + tr.odo1 : '') + (tr.tank0 !== null ? ', tank ' + tr.tank0 + '-' + tr.tank1 + ' l' : '');
        function tripTick() {
            if (!tripsOn()) return;
            if (!sigSubs) sigStart(false);
            const now = Date.now(), n = (id, age) => { const v = realValue(id, age); return v && typeof v.n === 'number' && !v.raw ? v.n : null; };
            const run = realValue('running'), f = tripFuel(now);
            const r = tc.feed(now, { speed: n('speed', 30000), lph: f.lph, src: f.src, running: run && run.text, odo: n('odo'), tank: n('tank') });
            if (r.ended) log.info('trip ended: ' + tripLine(r.ended));
            if (r.started) driveReset('a new trip');
            if (r.started) log.info('trip started' + (tc.cur.odo0 !== null ? ' at ' + tc.cur.odo0 + ' km' : '') + ', fuel from ' + (f.src || 'nothing yet'));
            if (r.started || r.ended || (tc.ver !== tcSaved && now - tcSavedAt > 60000)) saveTrips();
            if (tc.ver !== tcDrawn && ui.isVisible('MAIN')) { const pg = current(); if (pg.group === 'trips' || pg.group === 'gauges') { tcDrawn = tc.ver; changed(); } }
        }
        setInterval(() => { try { tripTick(); } catch (e) { if (tcErrs++ % 600 === 0) log.warn('trip computer (' + tcErrs + 'x): ' + (e && e.stack || e)); } }, 500);
        // a value for the log (asLogged): its average is over all the fuel, whatever the theme shows
        let logged = false;
        const asLogged = (f) => { logged = true; try { return f(); } finally { logged = false; } };
        /** the trip computer's values as car signals (signals.js "Trip computer"): the trip going on, else the last */
        function tripItem(kind) {
            const tr = tc.cur || tc.trips[tc.trips.length - 1];
            if (!tr) return { text: 'no trip yet', dim: true };
            if (kind === 'km') return { n: tr.km, u: 'km' };
            if (kind === 'fuel') return { n: tr.l, u: 'l' };
            if (kind === 'time') return { text: dur(tr.driveMs + tr.idleMs) + ' h' };
            if (kind === 'avg') { const v = modern() && !logged ? TRIPS.drivePer100(tr) : TRIPS.per100(tr.km, tr.l); return v === null ? { text: 'under 1 km', dim: true } : { n: v, u: 'l/100 km' }; }
            const c = tc.cost(tr);
            return c === null ? { text: 'set the fuel price', dim: true } : { n: c, u: currency() };
        }

        /* ---------- this drive's misfires and knocks (useful.js count, trips.js Counts, issue #327) ---------- */
        // added up from the engine unit's readings as they come in: only while a page or the widget reads those values,
        // nothing is asked for them on their own. A drive: the trip computer's trip (a stop to refuel is the same
        // drive); with the trip computer off, from each time the car is switched on. The Engine page resets them too.
        const dc = new TRIPS.Counts();
        const COUNTED = {};                // identifier -> 'rise' / 'onset'
        // (the engine unit's misfire monitors, std.js MON: its own count of the driving cycle, #344)
        USEFUL[0x12].concat(USEFUL.BANK2(4)).forEach((g) => g.items.forEach((it) => {
            if (it.count) it.c.forEach((c) => { COUNTED[c] = STD.MON[c] ? 'cycle' : it.count; });
        }));
        const countKey = (u, key) => (u.demo ? 'demo:' : '') + hex(u.addr) + ':' + key;
        let demoSeed = DEMO.DRIVE;        // the demo car's drive so far, until reset by hand
        /** an Engine page entry that is one of the totals (or all cylinders' of them) */
        const isTotal = (ur) => !!ur.item.count || !!(ur.members && ur.members.some((m) => m.item.count));
        function driveReset(why, byHand) {
            dc.reset(undefined, byHand);
            if (byHand) demoSeed = null;
            // a gauge of a total: its scale, peak and trace start again
            [ranges, peaks, traces].forEach((m) => Array.from(m.keys()).forEach((k) => { if (/ this drive/.test(k)) m.delete(k); }));
            log.info('drive totals reset: ' + why);
            changed();
        }
        /** a reading of the engine unit's (or bank 2's) added to this drive's totals */
        // a knock (#344): the knock flag set, or knock control pulling the ignition KNOCK_DEG or more (554C, the mean of the
        // cylinders' retards, on the unit types whose SGBD gives it that meaning: useful.js KNOCK_SGBD), as Redline's knock warning: the flag is only set for a moment and is
        // seldom caught between two readings, the retard stays a while. Each start of either counts once.
        const KNOCK_DEG = 2.25, knockNow = {};
        function countFeed(u, row) {
            if ((row.key === '4A36' || (row.key === '554C' && USEFUL.KNOCK_SGBD.indexOf(u.variant) >= 0)) && (u.addr === 0x12 || u.addr === 0x13)) {
                const x = (valuesOf(u, row) || [])[0];
                if (!x || x.why || typeof x.value !== 'number') return;
                // (kept by the total's key: a scan ending makes the unit anew, and a knock going on then counted twice)
                const k = countKey(u, '4A36'), kn = knockNow[k] || (knockNow[k] = { flag: 0, retard: 0 });
                if (row.key === '4A36') kn.flag = x.raw ? 1 : 0; else kn.retard = x.value >= KNOCK_DEG ? 1 : 0;
                if (u.demo && demoSeed && demoSeed['4A36'] && !dc.has(k)) dc.set(k, demoSeed['4A36']);
                dc.feed(k, 'onset', kn.flag || kn.retard ? 1 : 0);
                return;
            }
            const mode = COUNTED[row.key];
            if (!mode || (u.addr !== 0x12 && u.addr !== 0x13)) return;
            const x = (valuesOf(u, row) || [])[0], k = countKey(u, row.key);
            if (!x || x.why) return;
            if (u.demo && demoSeed && demoSeed[row.key] && !dc.has(k)) dc.set(k, demoSeed[row.key]);
            dc.feed(k, mode, mode === 'onset' ? x.raw : x.value);
        }

        /* ---------- a gauge's value: a car signal, an engine value, or (a full catalog) any unit's ---------- */
        // key 'sig:<id>' / '<addr>:useful:<name>' / '<addr>:<identifier>:<field>'; fav = what is kept with it in
        // screens.json: { sig, name } / { addr, sgbd, useful, c, minus, u, name } / { addr, sgbd, key, field, name }
        const items = new Map();
        let itemsV = -1;
        function item(k, fav) {
            if (itemsV !== layoutVer) { items.clear(); itemsV = layoutVer; }
            let x = items.get(k);
            if (x) return x;
            if (fav.sig) x = { k, fav, isSig: true, sig: SIG.ITEMS[fav.sig] || null, unit: null };
            else {
                const u = unitAt(fav.addr);
                let useful = null, row = null;
                if (u && fav.useful) (usefulOf(u) || []).forEach((g) => g.items.forEach((ur) => { if (ur.item.name === fav.useful) useful = ur; }));
                else if (u) row = rowsOf(u).find((r) => r.key === fav.key && r.field === fav.field) || null;
                x = { k, fav, unit: u, useful, row };
            }
            items.set(k, x);
            return x;
        }
        // (bank 2's values of a twin-unit engine: "Bank 2: ..." where the master has the same name)
        const itemName = (x) => (x.isSig ? (x.sig ? x.sig.name : x.fav.name || '?') : x.useful ? bankName(x.unit, x.useful.item) : x.row ? nameOf(x.unit, x.row) : x.fav.name || '?');
        /** what a value shows: { text, dim, warn } */
        function itemText(x) {
            if (x.isSig) return x.sig ? sigText(x.sig) : { text: 'not in this version', dim: true };
            if (!x.unit) return { text: 'Scan units first', dim: true };
            return x.useful ? usefulValue(x.unit, x.useful) : x.row ? baseValue(x.unit, x.row) : { text: 'not in this unit type', dim: true };
        }
        /** a value's number for a gauge: { n, u, d } or null (nothing now, or not a number) */
        function itemNum(x) {
            if (x.isSig) {
                const v = x.sig && inUnits(sigValue(x.sig), x.sig, x.sig.d == null ? 1 : x.sig.d);
                return v && typeof v.n === 'number' && !v.raw && !v.bad ? { n: v.n, u: v.u || '', d: v.d == null ? 1 : v.d } : null;
            }
            if (!x.unit) return null;
            if (x.useful) {
                const it = x.useful.item, v = inUnits(usefulRaw(x.unit, x.useful), it, it.d == null ? 2 : it.d);
                return typeof v.n === 'number' ? { n: v.n, u: v.u || '', d: v.d == null ? 2 : v.d, cyls: v.cyls, names: v.names } : null;
            }
            const vals = x.row && state(x.unit.res[x.row.key]) === 'ok' ? valuesOf(x.unit, x.row) : null, y = vals && vals[x.row.field];
            return y && !y.why && typeof y.value === 'number' ? inUnits({ n: y.value, u: x.row.e.f[x.row.field].u || '', d: Number.isInteger(y.value) ? 0 : 2 }) : null;
        }
        /** a catalog / standard value's text: { text, dim, warn } */
        function baseValue(u, row) {
            const r = u.res[row.key], s = state(r);
            if (s === 'ok') {
                const v = valuesOf(u, row), x = v && v[row.field];
                return { text: v ? ascii(formatShown(x, row.e.f[row.field])) : '?', dim: !!(x && x.why) };
            }
            if (!obdSupported(u, row)) return { text: u.obd ? 'not supported' : '...', dim: true };
            if (s === 'absent') return { text: 'not in this unit', dim: true };
            if (s === 'refused') return { text: refusal(r), warn: details(), dim: !details() };
            if (s === 'silent') return { text: 'no reply', dim: true };
            return { text: '...', dim: true };
        }
        /** may unit u have entry ur (none of its identifiers known to be missing) */
        const mayHave = (u, ur) => (ur.parts ? ur.parts.every((p) => maybe(u, p)) : ur.cands.some((r) => maybe(u, r)));
        /**
         * The groups a gauge's value is chosen from (picker.js): the car's signals and the engine unit's values by what they
         * are about, Most used first; the rare ones and the units' own catalogs with All engine values. cur: the gauge's now
         */
        function pickGroups(cur) {
            const all = !!settings.get('allValues'), out = ['Most used', 'Engine', 'Temperatures', 'Oil and fuel', 'Boost and air', 'Ignition and knock', 'Driving', 'Trip', 'Tyres'].map((name) => ({ name, items: [] }));
            const byKey = {}, add = (group, it) => { let g = out.find((x) => x.name === group); if (!g) out.push(g = { name: group, items: [] }); g.items.push(it); byKey[it.key] = it; };
            SIG.GROUPS.forEach((g) => g.items.filter(sigListed).forEach((it) => {
                const own = PICK_OF[it.id] !== undefined ? PICK_OF[it.id] : PICK_GROUP[g.group] !== undefined ? PICK_GROUP[g.group] : g.group;
                if (own || all) add(own || g.group, { key: 'sig:' + it.id, fav: { sig: it.id, name: it.name }, name: all ? it.name : it.name.replace(/ \((car signal|torque x speed|sport display)\)$/, ''), text: () => sigText(it) });
            }));
            // the engine unit's (a twin-unit engine: then bank 2's, from its own unit)
            [engineUnit(), slaveUnit()].forEach((u, second) => (u ? usefulOf(u) || [] : []).forEach((g) => g.items.forEach((ur) => {
                const n = ur.item.name;
                if (!all && (MAIN_GROUPS.indexOf(g.group) < 0 || RARE.test(n) || (!second && TWICE.indexOf(n) >= 0) || !mayHave(u, ur))) return;
                const name = second && !/^Bank 2: /.test(bankName(u, ur.item)) ? 'Bank 2: ' + n : bankName(u, ur.item);
                add(PICK_GROUP[g.group] || g.group, { key: u.addr + ':useful:' + n, name, text: () => usefulValue(u, ur),
                    fav: { addr: u.addr, sgbd: u.sgbd, useful: n, c: ur.item.c || ur.item.minus, minus: !!ur.item.minus, u: ur.item.u, name: second ? 'Bank 2: ' + n : n } });
            })));
            const eu = engineUnit().addr, most = out[0].items;
            MOST.forEach((k) => { const it = byKey[/^sig:/.test(k) ? k : eu + ':useful:' + k]; if (it) most.push(it); });
            // a unit with a full catalog (made here): every value it answered
            if (all) units.forEach((x) => {
                const c = catalog(x.sgbd);
                if (!c || c.builtin) return;
                const list = rowsOf(x).filter((row) => row.kind === 'sgbd' && state(x.res[row.key]) === 'ok').map((row) => ({
                    key: x.addr + ':' + row.key + ':' + row.field, name: nameOf(x, row), text: () => baseValue(x, row),
                    fav: { addr: x.addr, sgbd: x.sgbd, key: row.key, field: row.field, name: nameOf(x, row) },
                }));
                if (list.length) out.push({ name: unitName(x) + ': every value that answered', items: list });
            });
            // the gauge's own value is always there
            if (cur && !out.some((g) => g.items.some((it) => it.key === cur.k))) { const x = item(cur.k, cur.fav); most.unshift({ key: cur.k, fav: cur.fav, name: itemName(x), text: () => itemText(x) }); }
            return out.filter((g) => g.items.length);
        }

        /** the groups a gauge's value is chosen from (picker_classic.js): every group of the car's signals and of the units */
        function classicPickGroups() {
            const out = [];
            const sigItem = (it) => ({ key: 'sig:' + it.id, fav: { sig: it.id, name: it.name }, name: it.name, text: () => sigText(it) });
            SIG.GROUPS.forEach((g) => {
                const list = g.items.filter(sigListed).map(sigItem);
                if (list.length) out.push({ name: g.items.every((it) => it.tc) ? g.group : translate('Car signals') + ': ' + translate(g.group), items: list });
            });
            const u = engineUnit();
            (usefulOf(u) || []).forEach((g) => out.push({
                name: translate('Engine unit') + ': ' + translate(g.group),
                items: g.items.map((ur) => ({
                    key: u.addr + ':useful:' + ur.item.name, name: bankName(u, ur.item), text: () => usefulValue(u, ur),
                    fav: { addr: u.addr, sgbd: u.sgbd, useful: ur.item.name, c: ur.item.c || ur.item.minus, minus: !!ur.item.minus, u: ur.item.u, name: ur.item.name },
                })),
            }));
            // a twin-unit engine's second unit: bank 2's values (named "Bank 2: ..." on a gauge)
            const s2 = slaveUnit();
            (s2 ? usefulOf(s2) || [] : []).forEach((g) => out.push({
                name: translate('Engine unit') + ', ' + translate('Bank 2') + ': ' + translate(g.group),
                items: g.items.map((ur) => ({
                    key: s2.addr + ':useful:' + ur.item.name, name: ur.item.name, text: () => usefulValue(s2, ur),
                    fav: { addr: s2.addr, sgbd: s2.sgbd, useful: ur.item.name, c: ur.item.c || ur.item.minus, minus: !!ur.item.minus, u: ur.item.u, name: 'Bank 2: ' + ur.item.name },
                })),
            }));
            // a unit with a full catalog (made here): every value it answered
            units.forEach((x) => {
                const c = catalog(x.sgbd);
                if (!c || c.builtin) return;
                const list = rowsOf(x).filter((row) => row.kind === 'sgbd' && state(x.res[row.key]) === 'ok').map((row) => ({
                    key: x.addr + ':' + row.key + ':' + row.field, name: nameOf(x, row), text: () => baseValue(x, row),
                    fav: { addr: x.addr, sgbd: x.sgbd, key: row.key, field: row.field, name: nameOf(x, row) },
                }));
                if (list.length) out.push({ name: unitName(x) + ': every value that answered', items: list });
            });
            return out;
        }

        /* ---------- Gauges: your own screens (screens.js) ---------- */
        // data/screens.json: { screens: [{ layout, slots: [{ k, fav } | null] }] }; a gauge keeps its value's
        // description. A new install (no file yet) starts with screens.js DEFAULTS. Written only when changed.
        const SCREENS_FILE = path.join(ctx.dataDir, 'screens.json');
        const filled = (sc) => sc.slots.some(Boolean);
        const loadSlot = (x) => (x && x.k && x.fav && typeof x.fav === 'object' ? { k: String(x.k), fav: x.fav } : null);
        const sigSlot = (id) => (SIG.ITEMS[id] ? { k: 'sig:' + id, fav: { sig: id, name: SIG.ITEMS[id].name } } : null);
        const savedScreens = readJson(SCREENS_FILE, null);
        let screens = savedScreens ? (savedScreens.screens || []).filter((sc) => sc && typeof sc === 'object')
            .map((sc) => ({ layout: SCR.layout(sc.layout).id, slots: (Array.isArray(sc.slots) ? sc.slots : []).slice(0, SCR.MAX_SLOTS).map(loadSlot) }))
            .filter(filled).slice(0, SCR.MAX_SCREENS)
            : SCR.DEFAULTS.map(([layout, ids]) => ({ layout, slots: ids.map(sigSlot) }));
        // the next screen, on the page after the last until a value is chosen for it
        let blank = { layout: SCR.LAYOUTS[0].id, slots: [] }, scrVer = 0;
        function saveScreens() {
            screens = screens.filter(filled);
            try { fs.writeFileSync(SCREENS_FILE, JSON.stringify({ screens })); } catch (e) { log.warn('save screens: ' + e); }
            scrVer++;
        }
        /** a screen's gauges in its layout's order (null: none chosen) */
        const slotsOf = (sc) => SCR.layout(sc.layout).slots.map((kind, i) => sc.slots[i] || null);
        const screenItems = (sc) => (sc ? slotsOf(sc).filter(Boolean).map((x) => item(x.k, x.fav)) : []);
        // the screen the home-screen widget shows (Settings), when there is one and a widget is on the home screen
        const widgetScreen = () => screens[(Number(settings.get('widget')) || 1) - 1] || null;
        const widgetOn = () => !!(ctx.widget && ctx.widget.active() && widgetScreen());
        const widgetItems = () => (widgetOn() ? screenItems(widgetScreen()) : []);

        // per value: the range seen (scales that grow), the peak held a moment, the last 5 minutes (the traces)
        const ranges = new Map(), peaks = new Map(), traces = new Map();
        const TRACE_MS = 2500, TRACE_N = 120;
        // the highest torque and power shown, kept over a restart (tops.js, #361); never the demo's
        const tops = new Tops(path.join(ctx.dataDir, 'tops.json'), log);
        /** what a gauge shows: { empty } or { name, text, dim, warn, n, u, d, sc, peak, hist } */
        function slotData(slot) {
            if (!slot) return { empty: true };
            const x = item(slot.k, slot.fav), v = itemText(x), num = itemNum(x);
            const useful = x.useful ? x.useful.item.name : slot.fav.useful || null;
            const s = { name: ascii(itemName(x)), text: ascii(v.text), dim: !!v.dim, warn: !!v.warn, n: null, u: ascii(shownUnit(slot.fav.u || '')), d: 0 };
            if (!num) { s.sc = SCR.scale(slot.k, useful, s.u, ranges.get(slot.k) || null); return s; }
            const now = Date.now(), n = num.n;
            let r = ranges.get(slot.k), p = peaks.get(slot.k), tr = traces.get(slot.k);
            if (!r) ranges.set(slot.k, (r = { lo: n, hi: n }));
            r.lo = Math.min(r.lo, n); r.hi = Math.max(r.hi, n);
            if (!useDemo() && !sigDemo()) { tops.feed(slot.k, num.u, n); const top = tops.get(slot.k, num.u); if (top !== null) r.hi = Math.max(r.hi, top); }
            if (!p || n >= p.v || now - p.t > SCR.PEAK_MS) peaks.set(slot.k, (p = { v: n, t: now }));
            if (!tr) traces.set(slot.k, (tr = { t: 0, pts: [] }));
            if (now - tr.t >= TRACE_MS) { tr.t = now; tr.pts.push(n); if (tr.pts.length > TRACE_N) tr.pts.shift(); }
            s.u = ascii(num.u);
            if (num.cyls) Object.assign(s, { cyls: num.cyls, names: num.names });
            // the trip's average while driving: the one over all its fuel beside it
            const tr0 = modern() && x.isSig && x.sig.tc === 'avg' && (tc.cur || tc.trips[tc.trips.length - 1]), whole = tr0 ? TRIPS.per100(tr0.km, tr0.l) : null;
            if (whole !== null) { const w = U.shown({ n: whole, u: 'l/100 km', d: 1 }); s.more = { label: 'With standing', text: w.n.toFixed(w.d) }; }
            return Object.assign(s, { n: G.hold('scr|' + slot.k, n, 200), d: num.d, peak: p.v, hist: tr.pts, sc: SCR.scale(slot.k, useful, s.u, r) });
        }
        /** gauge i of screen sc shows choice c ([key, fav] or null: none) */
        function setSlot(sc, i, c) {
            while (sc.slots.length <= i) sc.slots.push(null);
            sc.slots[i] = c ? { k: c[0], fav: Object.assign({}, c[1]) } : null;
            if (c) { tops.forget(c[0]); ranges.delete(c[0]); }      // chosen again: its scale from the start
            if (sc === blank && filled(sc)) { screens.push(sc); blank = { layout: SCR.LAYOUTS[0].id, slots: [] }; }
            saveScreens();          // one left without values goes
            log.info('screen ' + (screens.indexOf(sc) + 1) + ': gauge ' + (i + 1) + ' = ' + (c ? c[0] : 'none'));
            stay(sc);
            changed();
        }
        function setLayout(sc, id) {
            sc.layout = SCR.layout(id).id;
            cursor = Math.min(cursor, SCR.layout(sc.layout).slots.length - 1);
            if (sc === blank) scrVer++; else saveScreens();
            buttons(); changed();
        }
        function removeScreen(sc) {
            screens = screens.filter((x) => x !== sc);
            saveScreens();
            log.info('screen removed, ' + screens.length + ' left');
            page = Math.max(0, Math.min(page, pages().length - 1)); cursor = 0;
            buttons(); changed();
        }
        /** a gauge tapped or pressed: the sheet to choose its value (drawn over the page, or on it with the knob) */
        function openGauge(i) {
            const pg = current(), sc = pg.screen;
            if (!sc) return;
            cursor = i;
            const cur = sc.slots[i] || null;
            openSheet(picker = (modern() ? PICK : PICK_CLASSIC).valueSheet(Object.assign({
                title: translate('Gauge') + ' ' + (i + 1) + ' (' + translate(SCR.KINDS[SCR.layout(sc.layout).slots[i]] || 'gauge') + ')',
                groups: () => (modern() ? pickGroups(cur) : classicPickGroups()), current: cur ? cur.k : null,
                choose: (c) => setSlot(sc, i, c),
            }, modern() ? null : {
                // (the classic theme's sheet has the screen's layout and its removal too)
                layouts: SCR.LAYOUTS, layout: sc.layout, setLayout: (id) => setLayout(sc, id),
                remove: sc === blank ? null : () => removeScreen(sc),
            })));
        }
        /** the screen's layout, from pictures of them */
        function openLayout() {
            const sc = current().screen;
            if (!sc) return;
            openSheet(PICK.layoutSheet({
                title: 'Screen layout', layouts: SCR.LAYOUTS, boxes: (l, x, y, w, h) => SCR.boxes(l, x, y, w, h, false), layout: sc.layout, setLayout: (id) => setLayout(sc, id),
                remove: sc === blank ? null : () => removeScreen(sc),
            }));
        }
        /** the fuel price */
        const nudgePrice = (by) => { tc.setPrice(Math.min(999, Math.max(0, tc.price + by))); changed(); };
        const priceSheet = () => (modern() ? PICK : PICK_CLASSIC).priceSheet({
            price: () => tc.price, nudge: nudgePrice, currency,
            keep: () => { saveTrips(); log.info('fuel price: ' + tc.price.toFixed(2) + ' ' + currency()); buttons(); },
        });
        function openPrice() { openSheet(priceSheet()); }
        // also in Settings (#204: the Trips page's button was easy to miss)
        if (ctx.settingsRow) ctx.settingsRow({ label: 'Fuel price', value: () => (tc.price ? tc.price.toFixed(2) + ' ' + currency() + ' a litre' : 'Not set'), open: priceSheet });
        // a sheet the kit doesn't draw (no renderer that runs the screen): on the page, the knob drives it
        let inline = null, picker = null;
        // the Signal Hunter tab (a developer tool, Settings > Advanced settings): listening only while it is turned on,
        // the MAIN screen is visible and a Hunter page is the current one (see hunterSync)
        const hunterTab = HunterTab.create(ctx, { native });
        const pickerItems = () => (picker ? picker.listed().map((it) => item(it.key, it.fav)) : []);
        function openSheet(sh) {
            sh.onClose = () => { if (picker === sh) picker = null; };
            if (ctx.sheet && ctx.sheet(sh)) return;
            inline = sh;
            inline.controller = true;
            if (!browsing) browse(true);
            buttons(); changed();
        }
        function dropInline() { if (inline) { inline.onClose(); inline = null; } }
        function inlineDone(r) {
            if (r === 'close') { dropInline(); buttons(); }
            changed();
        }

        /* ---------- Log: the values of a Gauges screen (or of all) as a table (logger.js) ---------- */
        const LOG_MS = 50, LOG_AWAY_MS = 60000;
        const logger = new Logger({ dir: path.join(ctx.dataDir, 'logs'), log,
            space: (cb) => execFile('df', ['-kP', ctx.dataDir], { timeout: 5000 }, (e, out) => { const m = e ? null : /\s(\d+)\s+\d+%\s/.exec(String(out).split('\n')[1] || ''); cb(m ? Number(m[1]) / 1024 : null); }) });
        // for a full throttle pull: car signals by id, the engine unit's values by name (those it hasn't are left out)
        const PULL = ['sig:rpm', 'sig:pedal', 'sig:speed', 'Boost', 'Ignition angle', 'Knock control retard (mean)', 'Intake air', 'High pressure fuel (rail)', 'Lambda'];
        function pullItems() {
            const u = engineUnit(), have = {};
            (usefulOf(u) || []).forEach((g) => g.items.forEach((ur) => { if (!have[ur.item.name]) have[ur.item.name] = ur; }));
            return PULL.map((p) => {
                if (/^sig:/.test(p)) return SIG.ITEMS[p.slice(4)] ? item(p, { sig: p.slice(4), name: SIG.ITEMS[p.slice(4)].name }) : null;
                const ur = have[p];
                if (!ur || usefulRows(u, ur).every((row) => state(u.res[row.key]) === 'absent')) return null;
                return item(u.addr + ':useful:' + p, { addr: u.addr, sgbd: u.sgbd, useful: p, u: ur.item.u, name: p });
            }).filter(Boolean);
        }
        let logOf = -1, logBusy = false, logItems = [], logOpen = null, logAway = 0, logDelete = 0;      // logOf: -1 PULL, 0 all screens, n: Gauges n
        const logSource = () => {
            if (logOf < 0) return pullItems();
            const seen = {};
            return (logOf && screens[logOf - 1] ? [screens[logOf - 1]] : screens).reduce((l, sc) => l.concat(screenItems(sc)), []).filter((x) => (seen[x.k] ? false : (seen[x.k] = 1)));
        };
        const logDemo = (x) => (x.isSig ? !(x.sig && x.sig.tc) && sigDemo() : !!(x.unit && x.unit.demo));
        function logToggle() {
            if (logger.on) { logger.stop(''); logOpen = null; } else {
                const list = logSource();
                const why = logger.start(list.map((x) => { const v = itemNum(x); return { name: ascii(itemName(x)), u: ascii(v ? v.u : shownUnit(x.fav.u || (x.sig && x.sig.u) || '')), d: v ? v.d : 2 }; }), list.some(logDemo));
                logItems = why ? [] : list.map((x) => ({ k: x.k, fav: x.fav }));
                logAway = 0;
            }
            buttons(); changed();
        }
        setInterval(() => {
            if (!logger.on) return;
            if (!ui.isVisible('MAIN')) {
                logAway = logAway || Date.now();
                if (Date.now() - logAway > LOG_AWAY_MS) { logger.stop('the app was left'); changed(); }
                return;
            }
            logAway = 0;
            logger.row(asLogged(() => logItems.map((s) => { const v = itemNum(item(s.k, s.fav)); return v ? v.n : null; })));
            if (!logger.on || current().group === 'log') changed();
        }, LOG_MS);
        process.on('exit', () => logger.stop('the app closed'));
        const lasted = (msec) => { const s = Math.round(msec / 1000); return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60); };
        const span = (c) => (c.min === null ? '--' : fixed(c.min, Math.min(2, c.d)) + ' .. ' + fixed(c.max, Math.min(2, c.d)) + (c.u ? ' ' + c.u : ''));
        /** the Log tab's rows: the values (running: with their lowest and highest), then the saved logs; one tapped shows its values */
        function logView() {
            const rows = [{ header: logger.on ? 'Recording' : 'Values to record' }];
            if (logger.on) logger.cur.cols.forEach((c, i) => { const v = asLogged(() => itemNum(item(logItems[i].k, logItems[i].fav))); rows.push({ name: c.name, text: (v ? fixed(v.n, Math.min(2, c.d)) : '--') + '   (' + span(c) + ')' }); });
            else logSource().forEach((x) => { const v = asLogged(() => itemText(x)); rows.push({ name: ascii(itemName(x)), text: ascii(v.text), dim: v.dim }); });
            const saved = logger.list();
            if (saved.length) rows.push({ header: 'Saved logs' });
            saved.forEach((l) => {
                const m = /(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)/.exec(l.file);
                rows.push({ name: m[3] + '.' + m[2] + '.' + m[1] + '  ' + m[4] + ':' + m[5] + ':' + m[6] + (l.demo ? '  (demo)' : ''), key: 'log:' + l.file, log: l,
                    run: () => { logOpen = logOpen === l.file ? null : l.file; logDelete = 0; changed(); },
                    text: (l.ms === null ? '' : lasted(l.ms) + ' min  ·  ') + (l.size / 1048576).toFixed(1) + ' MB' });
                if (logOpen !== l.file) return;
                l.cols.forEach((c) => rows.push({ name: '      ' + c.name, text: span(c), dimName: true }));
                rows.push({ name: '      ' + translate(logBusy ? 'Copying...' : 'Copy to a USB stick'), text: '', key: 'logusb', run: () => {
                    if (logBusy) return;
                    logBusy = true; changed();
                    logger.toUsb(l.file, () => { logBusy = false; changed(); });
                } });
                rows.push({ name: '      ' + (logDelete ? translate('Tap again to delete it') : translate('Delete this log')), text: '', warn: true, key: 'logdel', run: () => {
                    if (Date.now() - logDelete < 5000) { logger.remove(l.file); logOpen = null; logDelete = 0; } else { logDelete = Date.now(); setTimeout(() => { if (logDelete && Date.now() - logDelete >= 5000) { logDelete = 0; changed(); } }, 5100); }
                    changed();
                } });
            });
            return rows;
        }
        function logNext() { if (!logger.on) { logOf = logOf >= screens.length ? -1 : logOf + 1; logger.message = ''; buttons(); changed(); } }

        /* ---------- pages: Gauges, Trips, Log, Signals, Energy, Engine, Units (and each unit's values) ---------- */
        // scrolls: the kit runs the screen, so each list is one page that scrolls; else paged (render sets it)
        let page = 0, cursor = 0, pagesCache = null, scrolls = false;
        const lists = {};                 // scroll position of a list: key -> { y, max }
        const listKey = (pg) => (pg.group === 'units' ? 'unit:' + pg.unit.addr : pg.group + (pg.name || ''));
        const scrollOf = (pg) => lists[listKey(pg)] || (lists[listKey(pg)] = { y: 0, max: 0 });
        // the pages with groups on the left: each group is a page (paged: as many as its rows take)
        const VIEWS = { engine: engineView, energy: energyView, signals: sigView };
        const samePage = (a, b) => a.group === b.group && (a.unit === b.unit || a.group === 'engine') && a.screen === b.screen && a.name === b.name && a.sub === b.sub;
        /** the modern theme's pages: each group of a list is one (paged: as many as its rows take) */
        function modernPages() {
            const eu = engineUnit();
            const list = [], n = (rows) => (scrolls ? 1 : Math.max(1, Math.ceil(rows / PAGES.ROWS)));
            const ns = screens.length + (screens.length < SCR.MAX_SCREENS ? 1 : 0);
            screens.forEach((sc, i) => list.push({ group: 'gauges', screen: sc, p: i, n: ns }));
            if (screens.length < SCR.MAX_SCREENS) list.push({ group: 'gauges', screen: blank, p: screens.length, n: ns, blank: true });
            if (tripsOn()) list.push({ group: 'trips', p: 0, n: 1 });
            const grouped = (group, unit) => {
                const gs = groupsOf(VIEWS[group]());
                if (!gs.length) list.push({ group, unit, name: '', sub: 0, p: 0, n: 1 });
                gs.forEach((g) => { const k = n(g.rows.length); for (let q = 0; q < k; q++) list.push({ group, unit, name: g.name, sub: q, p: q, n: k }); });
            };
            grouped('engine', eu);
            if (pageOn('energy')) grouped('energy', null);
            if (pageOn('log') || logger.on) { const lg = n(logView().length); for (let p = 0; p < lg; p++) list.push({ group: 'log', sub: p, p, n: lg }); }
            if (pageOn('signals')) grouped('signals', SIGU);
            if (pageOn('units')) {
                list.push({ group: 'units', unit: null, p: 0, n: 1 });
                units.forEach((u) => {
                    const un = n(view(u).length);
                    for (let p = 0; p < un; p++) list.push({ group: 'units', unit: u, sub: p, p, n: un });
                });
            }
            if (hunterTab.on()) for (let p = 0; p < 5; p++) list.push({ group: 'hunter', sub: p, p, n: 5 });
            return list;
        }
        /** the classic theme's pages: every one, a list's rows from its first page to its last */
        function classicPages() {
            const eu = engineUnit(), ROWS = PAGES_CLASSIC.ROWS;
            const lg = scrolls ? 1 : Math.max(1, Math.ceil(logView().length / ROWS));
            const list = [], n = (rows) => (scrolls ? 1 : Math.max(1, Math.ceil(rows / ROWS)));
            const ns = screens.length + (screens.length < SCR.MAX_SCREENS ? 1 : 0);
            screens.forEach((sc, i) => list.push({ group: 'gauges', screen: sc, p: i, n: ns }));
            if (screens.length < SCR.MAX_SCREENS) list.push({ group: 'gauges', screen: blank, p: screens.length, n: ns, blank: true });
            if (tripsOn()) for (let p = 0; p < 2; p++) list.push({ group: 'trips', p, n: 2 });
            for (let p = 0; p < lg; p++) list.push({ group: 'log', p, n: lg });
            const sn = n(sigView().length);
            for (let p = 0; p < sn; p++) list.push({ group: 'signals', unit: SIGU, p, n: sn });
            const en = n(engineView().length);
            for (let p = 0; p < en; p++) list.push({ group: 'engine', unit: eu, p, n: en });
            const xn = n(energyView().length);
            for (let p = 0; p < xn; p++) list.push({ group: 'energy', p, n: xn });
            list.push({ group: 'units', unit: null, p: 0, n: 1 });
            units.forEach((u) => {
                const un = n(view(u).length);
                for (let p = 0; p < un; p++) list.push({ group: 'units', unit: u, p, n: un });
            });
            if (hunterTab.on()) for (let p = 0; p < 5; p++) list.push({ group: 'hunter', p, n: 5 });
            return list;
        }
        /** where page x is in the other theme's list: the same screen or unit, else the same kind of page, else the first */
        function across(x, list) {
            const same = (y) => y.group === x.group && y.screen === x.screen && y.unit === x.unit && (x.group !== 'hunter' || y.p === x.p);
            const i = [same, (y) => y.group === x.group, (y) => x.group === 'energy' && y.group === 'engine'].map((f) => list.findIndex(f)).find((j) => j >= 0);
            return i === undefined ? 0 : i;
        }
        function pages() {
            const eu = engineUnit();
            const s2 = slaveUnit();
            // (a log still running keeps its page, to see and stop it)
            const lp = pageOn('log') || logger.on, v = [modern(), layoutVer, SIGU.ver, scrVer, tripsOn(), scrolls, eu.ver, s2 ? s2.ver : '-', units.map((u) => u.ver).join(','), hunterTab.on(), lp && [logger.on, logOf, logOpen, logger.list().length].join('.')].join(':');
            if (pagesCache && pagesCache.v === v) return pagesCache.list;
            const list = modern() ? modernPages() : classicPages();
            // the page shown stays shown when others come or go; one switched off: the first
            const was = pagesCache && pagesCache.list[page];
            const other = pagesCache && pagesCache.modern !== modern();
            pagesCache = { v, list, modern: modern() };
            if (was && other) { page = across(was, list); cursor = 0; } else if (was && modern()) {
                // (one that went, with the last of its values: the one now in its place)
                const i = list.findIndex((x) => samePage(x, was)), tab = (x) => x && x.group === was.group && (x.group !== 'units' || x.unit === was.unit);
                const j = i >= 0 ? i : was.screen || tab(list[page]) ? page : list.findIndex(tab);
                page = Math.max(0, Math.min(list.length - 1, j));
            }
            return list;
        }
        const current = () => { const l = pages(); page = Math.max(0, Math.min(page, l.length - 1)); return l[page]; };
        /** all rows of a page's list */
        function allRows(pg) {
            if (VIEWS[pg.group] && !modern()) return VIEWS[pg.group]();
            if (!VIEWS[pg.group]) return pg.group === 'log' ? logView() : pg.unit ? view(pg.unit) : [];
            const g = groupsOf(VIEWS[pg.group]()).find((x) => x.name === pg.name);
            return g ? g.rows : [];
        }
        /** a list page's rows: the whole list where it scrolls, else this page's */
        const listRows = (pg) => { const n = listing().ROWS; return scrolls ? allRows(pg) : allRows(pg).slice(pg.p * n, pg.p * n + n); };
        /** a group too long for one column where it scrolls: two (source shown: one) */
        const colsOf = (rows, pg) => (modern() && scrolls && VIEWS[pg.group] && !details() && !rows.some((r) => r.tile) && rows.length > PAGES.ROWS ? 2 : 1);
        /** the rows of a list in sight now (what is read): where it scrolls, those in the window */
        function shownRows(pg) {
            const rows = listRows(pg);
            if (!scrolls) return rows;
            const from = Math.max(0, Math.floor(scrollOf(pg).y / listing().ROW_H) - 1), c = colsOf(rows, pg);
            return rows.slice(from * c, (from + listing().ROWS + (modern() ? 5 : 3)) * c);
        }
        /** the values a page shows that gauges are made of (a screen; the picker's listed over it) */
        const itemsOf = (pg) => (pg.screen ? screenItems(pg.screen) : pg.group === 'log' && !logger.on ? logSource() : []).concat(pickerItems());
        function goUnit(u) { const i = pages().findIndex((pg) => pg.group === 'units' && pg.unit === u); if (i >= 0) { page = i; cursor = 0; } buttons(); changed(); }
        /** after the screens changed: the page of screen sc (or the new screen's) */
        function stay(sc) {
            const l = pages(), i = l.findIndex((x) => x.screen === sc);
            page = Math.max(0, i >= 0 ? i : l.findIndex((x) => x.blank));
        }

        /* ---------- reading ---------- */
        function record(u, row, reply) {
            const prev = u.res[row.key], r = { t: Date.now() };
            if (!reply) r.why = 'no reply';
            else if (reply[0] === 0x7F) r.nrc = reply[2];
            else {
                r.ok = 1; r.b = hexs(reply);
                // how long this identifier's reply is: what lets it share a request with others
                if (reply[0] === 0x62 && row.e.sid === 0x22) (u.len || (u.len = {}))[row.e.id] = reply.length - 3;
            }
            readCount++;
            if (state(prev) !== state(r)) u.ver++;
            u.res[row.key] = r;
            if (r.ok) countFeed(u, row);
            changed();
        }
        const valuesOf = (u, row) => {
            const r = u.res[row.key];
            if (!r || !r.ok || !r.b) return null;
            if (!r.vals) r.vals = decode(row.e, r.b.split(' ').map((x) => parseInt(x, 16)), enumsOf(u, row));
            return r.vals;
        };

        async function ask(u, sid, id, e) {
            if (u.demo) { await sleep(40); return DEMO.reply(u.addr, sid, id, e ? need(e) : 1, e); }
            if (sid === 0x22) return link.read(u.addr, id);
            // (service 06, the misfire monitors: the engine unit takes longer over those, as M Vitals found)
            return link.physical(u.addr, sid, [id], sid === 0x06 ? 4000 : 1500, (r) => (r[0] === sid + 0x40 && r[1] === id) || (r[0] === 0x7F && r[1] === sid));
        }

        /** OBD service 01 asks which PIDs the engine unit has before any of them (bit maps 00, 20, 40 ...) */
        async function obdSupport(u) {
            const have = [];
            for (let base = 0; base <= 0xC0; base += 0x20) {
                const r = await ask(u, 0x01, base, null);
                if (r === undefined) return;            // cancelled: ask again next time
                if (!r || r[0] !== 0x41 || r.length < 6) break;
                for (let i = 0; i < 32; i++) if (r[2 + (i >> 3)] & (0x80 >> (i & 7))) have.push(base + 1 + i);
                if (have.indexOf(base + 0x20) < 0) break;
            }
            u.obd = have;
            u.ver++;
            log.info('unit ' + hex(u.addr) + ': OBD-II PIDs ' + (have.length ? have.map((p) => hex(p)).join(' ') : 'none'));
            changed();
        }

        async function readRow(u, row) {
            if (row.kind === 'obd' && !u.obd) await obdSupport(u);
            if (!obdSupported(u, row)) return;
            const reply = await ask(u, row.e.sid, row.e.id, row.e);
            if (reply === undefined) return;            // cancelled before it was sent (screen left, new scan)
            if (!u.demo && link.silent(u.addr)) { u.silent = true; changed(); }
            record(u, row, reply);
        }

        /**
         * Several identifiers of one unit in one request: each answered one recorded on its own; a reply that
         * is refused or doesn't add up three times sends this unit back to one identifier a request.
         */
        async function readRows(u, rows) {
            if (rows.length === 1) return readRow(u, rows[0]);
            const ids = rows.map((r) => r.e.id);
            let reply;
            if (u.demo) { await sleep(40); reply = DEMO.replyMany(u.addr, ids, rows.map((r) => need(r.e)), rows.map((r) => r.e)); } else reply = await link.readMany(u.addr, ids, 1500);
            if (reply === undefined) return;
            if (!u.demo && link.silent(u.addr)) { u.silent = true; changed(); }
            const parts = split(reply, u.len);
            if (!parts) {
                u.multiFails = (u.multiFails || 0) + 1;
                if (u.multiFails >= 3 || (reply && reply[0] === 0x7F)) {
                    u.multi = false;
                    log.info('unit ' + hex(u.addr) + ': one identifier a request (' + (reply ? hexs(reply.slice(0, 3)) : 'no reply') + ')');
                }
                return;
            }
            // (a lost reply now and then in a long drive is no reason to go back to one a request)
            if (u.multiFails) u.multiFails = Math.max(0, u.multiFails - 0.1);
            if (u.multi !== true) { u.multi = true; log.info('unit ' + hex(u.addr) + ': up to ' + MAX_DIDS + ' identifiers a request'); }
            rows.forEach((row) => {
                if (parts[row.e.id]) record(u, row, parts[row.e.id]);
                else (u.noBatch || (u.noBatch = {}))[row.key] = 1;      // left out of the reply: on its own from now on
            });
        }
        const batchable = (u, row) => u.multi !== false && row.e.sid === 0x22 && u.len && u.len[row.e.id] != null
            && !(u.noBatch && u.noBatch[row.key]) && state(u.res[row.key]) === 'ok';

        // live: the values in sight in turn, those of one unit together; none asked again within 100 ms,
        // one that didn't answer within 5 s (each wait for it holds the link up to 1.5 s), one refused as
        // missing within 30 s (it may answer in another state)
        // (fg: this app's screen is shown; else the widget's values, each asked again after 500 ms at the soonest)
        const KNOCK_MS = 1000;
        let liveNext = 0;
        function liveJob(fg) {
            const pg = fg ? current() : null, its = fg ? itemsOf(pg) : widgetItems();
            // what is shown: [unit, rows to ask] (a screen, the widget: each value from its own unit; a list: its rows in sight)
            const knocks = {};
            const asks = (u, ur) => {
                (ur.along || []).forEach((r) => { if (state(u.res[r.key]) === 'ok' || state(u.res[r.key]) === 'unread') knocks[u.addr + ':' + r.key] = 1; });
                return usefulRows(u, ur).concat(ur.along || []);
            };
            const rowAsks = (u, r) => (r.header || r.sig ? [] : r.useful ? asks(u, r.useful) : [r]);
            const shown = its.length ? its.filter((x) => x.unit).map((x) => [x.unit, x.useful ? asks(x.unit, x.useful) : x.row ? [x.row] : []])
                : pg && pg.group === 'energy' ? shownRows(pg).filter((r) => r.unit).map((r) => [r.unit, rowAsks(r.unit, r)])
                    : pg && pg.unit && !pg.unit.sig ? shownRows(pg).map((r) => [r.unit || pg.unit, rowAsks(r.unit || pg.unit, r)]) : [];
            // a log running: its values too, whatever page is shown
            const logging = fg && logger.on;
            if (logging) logItems.forEach((s) => { const x = item(s.k, s.fav); if (x.unit) shown.push([x.unit, x.useful ? asks(x.unit, x.useful) : x.row ? [x.row] : []]); });
            // the fuel signal's l/h shown but its scaling not learned yet, or the trip computer needing a fuel figure:
            // the engine unit's figures alongside (for the trip computer each once a second)
            if (!flow.k && !sigDemo()) {
                const want = flow.last && fuelShown() ? -1 : tripsNeedDme() ? 1000 : 0;
                if (want) {
                    const d = dmeFuel();
                    if (d && d.rows.length) shown.push([d.u, d.rows, want > 0 ? want : 0]);
                    if (d && d.more) shown.push([d.more.u, d.more.rows, want > 0 ? want : 0]);
                }
            }
            const todo = [], seen = {}, age = logging ? 40 : fg ? 100 : 500;
            shown.forEach(([u, rows, every]) => {
                if (u.silent) return;
                rows.forEach((row) => {
                    const id = u.addr + ':' + row.key;
                    if (seen[id]) return;
                    seen[id] = 1;
                    const r = u.res[row.key];
                    if (r && Date.now() - r.t < (state(r) === 'absent' ? 30000 : state(r) === 'silent' ? 5000 : every || age)) return;
                    todo.push({ u, row });
                });
            });
            if (!todo.length) return null;
            // knock control's retard once a second while the knocks this drive are shown, whatever else is: it comes and
            // goes within a second or two, and in its turn among a full screen's values it was missed (#344)
            const kn = todo.findIndex((x) => knocks[x.u.addr + ':' + x.row.key] && !(x.u.res[x.row.key] && Date.now() - x.u.res[x.row.key].t < KNOCK_MS));
            const at = kn >= 0 ? kn : (liveNext = (liveNext + 1) % todo.length);      // (the others' turn stays where it was)
            const first = todo[at], rows = [first.row];
            for (let k = 1; k < todo.length && rows.length < MAX_DIDS && batchable(first.u, first.row); k++) {
                const x = todo[(at + k) % todo.length];
                if (x.u === first.u && batchable(x.u, x.row)) rows.push(x.row);
            }
            return { u: first.u, rows };
        }
        function sweepJob() {
            if (!sweep) return null;
            const u = sweep.u;
            if (u.silent) { endSweep('stopped: ' + unitName(u) + ' stopped answering (ignition on?)'); return null; }
            while (sweep.i < sweep.rows.length) {
                const row = sweep.rows[sweep.i++];
                if (row.kind === 'obd' && u.obd && !obdSupported(u, row)) continue;
                return { u, row, sweep: true };
            }
            endSweep('');
            return null;
        }
        function save(u) {
            try {
                const res = {};
                Object.keys(u.res).forEach((k) => { const r = u.res[k]; res[k] = r.ok ? { ok: 1, b: r.b, t: r.t } : r.nrc !== undefined ? { nrc: r.nrc, t: r.t } : { why: r.why, t: r.t }; });
                fs.writeFileSync(scanFile(u), JSON.stringify({ at: Date.now(), addr: u.addr, index: u.index, variant: u.variant, sgbd: u.sgbd, demo: !!u.demo, obd: u.obd, res }));
            } catch (e) { log.warn('save scan: ' + e); }
        }
        function startSweep(u) {
            const seen = {}, rows = rowsOf(u).filter((row) => { if (seen[row.key]) return false; seen[row.key] = 1; return true; });
            sweep = { u, rows, i: 0, at: Date.now() };
            u.silent = false; link.wake(u.addr);
            log.info('read all: ' + unitName(u) + ' (' + (u.sgbd || 'no catalog') + '), ' + rows.length + ' identifiers');
            u.msg = ''; changed();
        }
        function endSweep(why) {
            if (!sweep) return;
            const u = sweep.u, n = sweep.rows.filter((r) => state(u.res[r.key]) === 'ok').length;
            log.info('read all ' + unitName(u) + ': ' + (why || 'done') + ', ' + n + ' answer, ' + Math.round((Date.now() - sweep.at) / 1000) + ' s');
            u.msg = why ? 'Read all ' + why : 'Read all done: ' + n + ' of ' + sweep.rows.length + ' answer';
            save(u);
            sweep = null;
            buttons(); changed();
        }

        // how fast it reads, every 30 s while shown (to the log, data/live_data.log)
        let statLast = { sent: 0, ms: 0, timed: 0, reads: 0, busy: 0, miss: 0, refused: 0 };
        setInterval(() => {
            const st = link.stats, sent = st.sent - statLast.sent, timed = st.timed - statLast.timed, reads = readCount - statLast.reads, bz = link.busy - statLast.busy;
            const miss = st.missed - statLast.miss, refused = refusedCount - statLast.refused;
            if (sent || reads) {
                log.info('reading: ' + sent + ' requests, ' + reads + ' values in 30 s' + (timed ? ', replies in ' + Math.round((st.ms - statLast.ms) / timed) + ' ms on average' : '')
                    + (bz ? ', transport busy ' + bz + ' times' : '') + (refused ? ' (' + refused + ' given up)' : '') + (miss ? ', ' + miss + ' without an answer' : ''));
            }
            statLast = { sent: st.sent, ms: st.ms, timed: st.timed, reads: readCount, busy: link.busy, miss: st.missed, refused: refusedCount };
        }, 30000);

        // one request at a time, only while the screen or a widget is shown
        let jobs = 0;
        (async function pump() {
            for (;;) {
                let job = null;
                try {
                    const fg = ui.isVisible('MAIN');
                    if ((fg || widgetOn() || tripsNeedDme()) && !busy) {
                        jobs++;
                        // Read all goes first, with the values in sight in between every few; else the widget's and the trip computer's only
                        job = fg ? (jobs % 4 && sweepJob()) || liveJob(true) || sweepJob() : liveJob(false);
                    }
                    if (!job) { await sleep(40); continue; }
                    if (job.rows) await readRows(job.u, job.rows); else await readRow(job.u, job.row);
                    if (!fg) await sleep(150);
                    if (job.sweep && sweep && sweep.i % 200 === 0) save(job.u);
                } catch (e) {
                    // the transport still busy after its retries (another app has it): counted, tried again soon
                    if (/transport refused/.test(e && e.message)) { refusedCount++; await sleep(100); continue; }
                    log.warn('read ' + (job ? hex(job.u.addr) + ' ' + (job.rows || [job.row]).map((r) => r.key).join(',') : '') + ': ' + e);
                    await sleep(500);
                }
            }
        })();

        const keepUnits = () => { try { fs.writeFileSync(UNITS_FILE, JSON.stringify({ at: Date.now(), demo: demoUnits, units: units.map((u) => ({ addr: u.addr, index: u.index, variant: u.variant })) })); } catch (e) { log.warn('save units: ' + e); } };
        const indexOf = (r) => (r[0] === 0x62 && r.length >= 6 ? hex(((r[3] << 16) | (r[4] << 8) | r[5]) >>> 0, 6) : '');
        /** the engine unit's type (its SGBD index), once a start, and a twin-unit engine's second one's: no other unit is asked */
        const named = {};
        let naming = false;
        async function nameUnit(addr) {
            if (named[addr]) return;
            const demo = useDemo(), r = demo ? null : await link.read(addr, 0xF150, 1200);
            const index = demo ? (DEMO.UNITS.find((x) => x[0] === addr) || [])[1] : r && indexOf(r);
            if (!index) return;
            named[addr] = !demo;
            const old = units.find((u) => u.addr === addr);
            if (old && old.index === index && !!old.demo === demo) return;
            units = units.filter((u) => u.addr !== addr && !!u.demo === demo).concat(makeUnit(addr, index, demo)).sort((x, y) => x.addr - y.addr);
            demoUnits = demo;
            log.info((addr === 0x12 ? 'engine unit' : 'second engine unit') + ': SGBD index ' + index + ' -> ' + (units.find((u) => u.addr === addr).variant || 'unknown type'));
            keepUnits(); relayout();
        }
        async function nameEngine() {
            if (naming || busy || !ui.isVisible('MAIN')) return;
            naming = true;
            try {
                await nameUnit(0x12);
                const u = units.find((x) => x.addr === 0x12);
                if (!useDemo() && (isTwin() || (u && TwinDme.isTwinIndex(u.index)))) await nameUnit(0x13);
            } catch (e) { log.warn('engine unit\'s type: ' + e); }
            naming = false;
        }

        /* ---------- Scan units ---------- */
        async function scanUnits() {
            if (busy) return;
            busy = true; phase = 'scanning'; msg = 'Asking every control unit...';
            if (sweep) endSweep('stopped');
            link.cancel(); link.wake();
            buttons(); changed();
            try {
                const demo = useDemo();
                let found = new Map();
                if (demo) {
                    for (const [a, idx] of DEMO.UNITS) { await sleep(120); found.set(a, idx); msg = 'Asking every control unit... ' + found.size; changed(); }
                } else {
                    found = (await link.discover()) || new Map();
                    if (!found.size) {
                        // nothing to the request to all units: ask the addresses a car has, one by one
                        log.info('22 F1 50 to all units: no answer - asking each address');
                        const addrs = Object.keys(ECU).map(Number);
                        for (let i = 0; i < addrs.length && ui.isVisible('MAIN'); i++) {
                            msg = 'Asking control unit ' + (i + 1) + ' of ' + addrs.length + '...'; changed();
                            const r = await link.read(addrs[i], 0xF150, 1200);
                            if (r) found.set(addrs[i], indexOf(r));
                        }
                        link.wake();
                    }
                }
                const before = new Map(units.map((u) => [u.addr, u]));
                units = Array.from(found.keys()).sort((a, b) => a - b).map((a) => {
                    const old = before.get(a);
                    return old && old.index === found.get(a) && !!old.demo === demo ? old : makeUnit(a, found.get(a), demo);
                });
                demoUnits = demo;
                units.forEach((u) => { u.silent = false; log.info('unit ' + hex(u.addr) + ': SGBD index ' + (u.index || 'none') + ' -> ' + (u.variant || 'unknown type') + (u.sgbd ? ', catalog ' + u.sgbd + (u.closest ? ' (closest)' : '') + (catalog(u.sgbd).builtin ? ' (built in)' : '') : '')); });
                keepUnits();
                [0x12, 0x13].forEach((a) => { named[a] = !demo && units.some((u) => u.addr === a); });
                msg = units.length ? units.length + ' ' + plural(units.length, 'control units answered', 'control units answered') : 'No control unit answered - ignition on?';
                phase = 'done';
            } catch (e) {
                log.warn('scan units: ' + e);
                phase = 'error'; msg = 'Scan failed: ' + e.message;
            }
            busy = false; cursor = 0;
            relayout(); buttons();
        }

        /* ---------- the knob, where the kit doesn't run the screen (Browse) ---------- */
        let browsing = false, touched = 0, knobPos = null, pressed = false, pushed = null, gateT = 0, knobSeen = false;
        const PUSHES = { NORD_KURZ_GEDRUECKT: 'N', NORD_LANG_GEDRUECKT: 'N', OST_KURZ_GEDRUECKT: 'E', OST_LANG_GEDRUECKT: 'E',
            SUED_KURZ_GEDRUECKT: 'S', SUED_LANG_GEDRUECKT: 'S', WEST_KURZ_GEDRUECKT: 'W', WEST_LANG_GEDRUECKT: 'W' };
        const PUSH_NUM = { 1: 'N', 2: 'N', 4: 'E', 5: 'E', 7: 'S', 8: 'S', 10: 'W', 11: 'W' };
        function browse(on) {
            if (browsing === on) return;
            browsing = on; touched = Date.now(); knobPos = null;
            if (!on && inline) { if (inline.title === 'Fuel price') inline.back(); dropInline(); }      // (the price is kept)
            if (ctx.controller) ctx.controller.grab(on);
            log.info(on ? 'browsing with the knob' : 'browsing ended');
            buttons(); changed();
        }
        function move(d) {
            if (inline) { inline.move(d); changed(); return; }
            const pg = current();
            if (pg.group === 'hunter') { hunterTab.move(pg.p, d > 0 ? 1 : -1); changed(); return; }
            if (pg.screen) { cursor = Math.max(0, Math.min(SCR.layout(pg.screen.layout).slots.length - 1, cursor + d)); changed(); return; }
            if (pg.group === 'units' && !pg.unit) { cursor = Math.max(0, Math.min(units.length - 1, cursor + d)); changed(); return; }
            if (!pg.unit && pg.group !== 'trips' && pg.group !== 'energy' && pg.group !== 'log') return;
            if (pg.group === 'trips' && !modern()) { turnPage(d > 0 ? 1 : -1); return; }
            if (pg.group === 'trips') { tripSel = Math.max(0, Math.min(PERIODS.length - 1, tripSel + (d > 0 ? 1 : -1))); changed(); return; }
            // a list: row by row, on into the group's next / previous page
            const l = pages(), same = (x) => x.group === pg.group && x.unit === pg.unit;
            cursor += d;
            while (cursor >= listRows(current()).length && page < l.length - 1 && same(l[page + 1])) { cursor -= Math.max(1, listRows(current()).length); page++; }
            while (cursor < 0 && page > 0 && same(l[page - 1])) { page--; cursor += Math.max(1, listRows(current()).length); }
            cursor = Math.max(0, Math.min(listRows(current()).length - 1, cursor));
            changed();
        }
        function press() {
            if (inline) { inlineDone(inline.press()); return; }
            const pg = current();
            if (pg.group === 'hunter') { hunterTab.press(pg.p); changed(); return; }
            if (pg.screen) { openGauge(cursor); return; }                                          // a gauge: choose its value
            if (pg.group === 'units' && !pg.unit) { if (units[cursor]) goUnit(units[cursor]); return; }
            if (pg.group === 'trips') { if (modern() || pg.p === 1) openPrice(); return; }
            if (pg.group === 'log') { const r = listRows(pg)[cursor]; if (r && r.run) r.run(); return; }
            // on one of this drive's totals: they start again
            if (pg.group === 'engine') { const r = listRows(pg)[cursor]; if (r && r.useful && isTotal(r.useful)) driveReset('by hand', true); }
        }
        function push(dir) {
            if (inline) { if (dir === 'W') inlineDone(inline.back()); return; }
            const l = pages();
            if (dir === 'N' || dir === 'S') { page = (page + (dir === 'S' ? 1 : l.length - 1)) % l.length; cursor = 0; buttons(); changed(); return; }
            // left / right: the next / previous tab
            const keys = tabKeys.length ? tabKeys : ['gauges'], i = keys.indexOf(groupOf(current()));
            openTab((i + (dir === 'E' ? 1 : keys.length - 1)) % keys.length, true);
        }
        function knob(v) {
            if (!v || !browsing || !ui.isVisible('MAIN')) return;
            const p = v.frontRotaryEncoderPushButton, dfl = v.frontRotaryEncoderDeflection, pos = v.frontRotaryEncoderOperation;
            if (p === 'SIGNAL_UNGUELTIG' || p === 15) return;
            if (!knobSeen) { knobSeen = true; log.info('knob: live'); }
            touched = Date.now();
            if (typeof pos === 'number') {
                if (knobPos !== null) {
                    const d = ((pos - knobPos + 32768) & 0xffff) - 32768;
                    if (d && Math.abs(d) <= 64) move(d);
                }
                knobPos = pos;
            }
            const isPressed = p === 1 || p === 2 || p === 'DREHGEBER_KURZ_GEDRUECKT' || p === 'DREHGEBER_LANG_GEDRUECKT';
            if (isPressed && !pressed) press();
            pressed = isPressed;
            const dir = typeof dfl === 'number' ? PUSH_NUM[dfl] : PUSHES[dfl];
            if (dir && dir !== pushed) push(dir);
            pushed = dir || null;
        }
        if (ctx.controller && ctx.controller.onInput) ctx.controller.onInput((v) => { gateT = Date.now(); knob(v); });
        // without the controller gate the car's own controller messages still come (the HMI acts on them too)
        ctx.signals.watch('de.bmw.infotainment.controlelements.FrontCCU', '1', {
            statusRotaryEncoderState: (v) => { if (Date.now() - gateT > 1000) knob(v); },
        }, log).then((s) => log.info('controller ' + (s.error ? 'error: ' + s.error : 'subscribed')));
        setInterval(() => { if (browsing && (Date.now() - touched > IDLE_MS || !ui.isVisible('MAIN'))) browse(false); }, 1000);

        /* ---------- the bar's buttons (where the kit runs the screen, the page has them instead) ---------- */
        const readAll = (u) => { if (sweep && sweep.u === u) endSweep('stopped'); else startSweep(u); buttons(); };
        /** The Signal Hunter listens only while MAIN shows a Hunter page: called on every page change and on visibility. */
        function hunterSync() {
            let shown = false;
            try { shown = !!(ui.isVisible && ui.isVisible('MAIN')) && current().group === 'hunter'; } catch (e) { shown = false; }
            hunterTab.sync(shown);
        }
        function buttons() {
            const pg = current();
            hunterSync();
            ui.text('BTN_ACTION', inline ? 'Done' : pg.group === 'hunter' ? hunterTab.actionLabel(pg.p) : pg.screen ? 'Layout: ' + SCR.layout(pg.screen.layout).name
                : pg.group === 'trips' ? (tc.price ? 'Fuel price: ' + tc.price.toFixed(2) + ' ' + currency() : 'Set the fuel price')
                    : pg.group === 'log' ? (logger.on ? 'Stop log' : 'Start log')
                    : pg.group === 'units' && pg.unit ? (sweep && sweep.u === pg.unit ? 'Stop reading' : 'Read all') : busy ? 'Scanning...' : 'Scan units');
            ui.text('BTN_BROWSE', browsing ? 'Stop browsing' : 'Browse');
        }
        ui.onClick('BTN_ACTION', () => {
            const pg = current();
            if (inline) { inlineDone(inline.back()); return; }
            if (pg.group === 'hunter') { hunterTab.action(pg.p); buttons(); changed(); return; }
            // a screen's layout: the next one, or the choice of them; a gauge's value stays (by position)
            if (pg.screen) { if (modern()) openLayout(); else setLayout(pg.screen, SCR.nextLayout(pg.screen.layout)); return; }
            if (pg.group === 'trips') { openPrice(); return; }
            if (pg.group === 'log') { logToggle(); return; }
            if (pg.group === 'units' && pg.unit) { readAll(pg.unit); return; }
            scanUnits();
        });
        ui.onClick('BTN_PAGE', () => { dropInline(); page = (page + 1) % pages().length; cursor = 0; buttons(); changed(); });
        ui.onClick('BTN_BROWSE', () => browse(!browsing));
        if (ctx.hideButton) ['BTN_ACTION', 'BTN_BROWSE'].forEach((b) => ctx.hideButton(b));

        /* ---------- drawing ---------- */
        const fit = (cv, s, size, max, opt) => fitText(cv, s, size, max, opt);
        let gliding = false;              // something still on its way (a list, a gauge): draw the next frame too
        /** open page j of the list of pages */
        const show = (j) => { page = j; cursor = 0; buttons(); changed(); };
        /** a page with a list; o: what PAGES.list takes besides the rows' places */
        function drawList(cv, pg, o) {
            const nav = VIEWS[pg.group] && pg.name ? pages().map((x, j) => ({ x, j })).filter((q) => q.x.group === pg.group && !q.x.sub)
                .map(({ x, j }) => ({ name: x.name, on: x.name === pg.name, run: () => show(j), key: 'group:' + x.name })) : null;
            gliding = PAGES.list(cv, G, Object.assign({ nav, cols: colsOf(listRows(pg), pg), details: details(), scroll: scrolls ? scrollOf(pg) : null, key: listKey(pg), cursor: browsing ? cursor : -1 }, o)) || gliding;
        }
        /** an engine or battery value as a row */
        function valueRow(u, row) {
            if (row.note) return { name: row.name, text: row.text, dim: true, lit: false };
            const x = row.unit || u, v = row.useful ? usefulValue(x, row.useful) : baseValue(x, row);
            let name = row.useful ? bankName(x, row.useful.item) : nameOf(x, row);
            if (row.both && name === row.useful.item.name) name = 'Bank 2: ' + name;
            return { name, source: row.useful ? (x.addr === 0x13 ? '13:' : '') + usefulSource(x, row.useful) : sourceOf(row),
                text: v.text, dim: v.dim, warn: v.warn, lit: false };
        }

        function drawUnits(cv) {
            PAGES.units(cv, G, {
                title: 'Control units', busy: busy ? Date.now() / 1000 : null,
                words: [[msg || (units.length ? units.length + ' ' + plural(units.length, 'answered', 'answered') : ''), phase === 'error' ? LOOK.ORANGE : null]],
                buttons: [{ label: busy ? 'Scanning...' : 'Scan units', w: 200, run: scanUnits, key: 'scan', busy }],
                units: units.map((u, i) => ({ name: unitName(u), sub: '0x' + hex(u.addr) + (u.variant ? '  ·  ' + u.variant : '') + (u.index && (details() || !u.variant) ? '  ·  index ' + u.index : ''), ok: !u.silent, on: browsing && i === cursor, run: () => goUnit(u), key: 'unit:' + u.addr })),
                // (before a scan only the engine's are known)
                few: !busy && units.every((u) => u.addr === 0x12 || u.addr === 0x13),
                empty: [busy ? 'Scanning...' : 'Scan units to see the car\'s control units (ignition on)', 'Only reads: identification and live values, nothing is written or changed in the car.'],
            });
        }

        function drawLog(cv, t, pg) {
            const on = logger.on, c = logger.cur;
            const which = logOf < 0 ? translate('Pull') : logOf && screens[logOf - 1] ? translate('Screen') + ' ' + logOf : translate('All gauges');
            drawList(cv, pg, {
                title: on ? 'Recording' : 'Log', words: [[on ? lasted(Date.now() - c.at) + ' min  ·  ' + c.rows + ' ' + translate('rows') : logger.message, on ? LOOK.RED : LOOK.ORANGE]],
                buttons: [on ? null : { label: translate('Values') + ': ' + which, w: 260, run: logNext, key: 'logof' }, { label: on ? 'Stop log' : 'Start log', w: 180, run: logToggle, key: 'logrun', main: true }],
                rows: listRows(pg), details: false, empty: 'No values chosen: make a screen on the Gauges tab first',
            });
        }

        /** a unit's page: its identification, (engine) its OBD-II data, every identifier of its catalog */
        function drawUnit(cv, t, pg) {
            const u = pg.unit, all = view(u), reading = sweep && sweep.u === u;
            let note = u.msg;
            if (reading) note = sweep.i + ' / ' + sweep.rows.length; else if (!note) {
                const c = catalog(u.sgbd);
                note = all.filter((r) => state(u.res[r.key]) === 'ok').length + ' ' + translate('of') + ' ' + all.length + ' ' + translate('read');
                if (details() && c) note += '  ·  ' + c.sgbd + (u.closest ? '*' : '');
                if (u.silent) note += '  ·  ' + translate('not answering');
            }
            drawList(cv, pg, {
                title: unitName(u), words: [[note]], progress: reading ? sweep.i / sweep.rows.length : null,
                buttons: [{ label: 'All units', w: 180, run: () => openTab(tabKeys.indexOf('units')), key: 'units' }, { label: reading ? 'Stop reading' : 'Read all', w: 200, run: () => readAll(u), key: 'readall' }],
                rows: listRows(pg).map((row) => Object.assign(valueRow(u, row), { dimName: state(u.res[row.key]) === 'absent' || !obdSupported(u, row) })),
                empty: 'Nothing to show (Settings: Unit pages show)',
            });
        }

        /** "12 of 40 values read" for a page's whole view */
        const countRead = (rows, u) => {
            const items = rows.filter((r) => !r.header && !r.note && !r.tile);
            const ok = items.filter((r) => { const x = r.unit || u; return r.useful ? usefulRows(x, r.useful).every((y) => state(x.res[y.key]) === 'ok') : state(x.res[r.key]) === 'ok'; }).length;
            return items.length ? ok + ' ' + translate('of') + ' ' + items.length + ' ' + translate('values read') : '';
        };

        /** Engine: the engine unit's values worth a look, a group at a time */
        function drawEngine(cv, t, pg) {
            const u = engineUnit(), list = listRows(pg), rows = list.map((row) => valueRow(u, row));
            if (cv.own && list.length && list[0].tile) {
                const tiles = list.map((row, i) => {
                    const x = item(u.addr + ':useful:' + row.useful.item.name, { addr: u.addr, useful: row.useful.item.name, name: row.useful.item.name }), n = itemNum(x);
                    const name = OVERVIEW_NAME[row.useful.item.name] || rows[i].name;
                    if (!n) return Object.assign({}, rows[i], { name, unit: '' });
                    const zone = SCR.scale('', row.useful.item.name, n.u, null).zones.find((z) => n.n >= z.from);
                    return { name, text: n.n.toFixed(n.d).replace(/^-(?=[0.]+$)/, ""), unit: ascii(n.u), warn: !!zone };
                });
                drawList(cv, pg, { count: countRead(engineView(), u), rows: tiles, tiles: true, note: u.silent ? 'The engine unit isn\'t answering (ignition on?)' : null });
                return;
            }
            if (u.silent) rows.unshift({ name: 'The engine unit isn\'t answering (ignition on?)', warn: true });
            const totals = (l) => l.some((r) => r.useful && isTotal(r.useful));
            if (cv.own && (totals(listRows(pg)) || (pg.name === 'Fuel' && totals(engineView())))) rows.push({ name: 'Reset drive totals', run: () => driveReset('by hand', true), key: 'drivereset' });
            drawList(cv, pg, { count: countRead(engineView(), u), rows, empty: u.demo ? 'Loading...' : 'The engine unit has no values to show' });
        }
        const drawEnergy = (cv, t, pg) => drawList(cv, pg, { count: countRead(energyView(), null), rows: listRows(pg).map((row) => valueRow(null, row)), empty: 'No battery or converter values are available' });
        const drawSignals = (cv, t, pg) => drawList(cv, pg, {
            count: (() => { const l = sigView().filter((r) => r.sig); return l.filter((r) => { const v = sigValue(r.sig); return v && !v.bad; }).length + ' ' + translate('of') + ' ' + l.length + ' ' + translate('with a value'); })(),
            rows: listRows(pg).map(({ sig }) => { const v = sigText(sig); return { name: sig.name, source: sigSource(sig), sourceWarn: !!(sig.q || sig.raw), text: ascii(v.text), dim: v.dim, lit: false }; }),
            empty: 'Nothing has come from the car yet',
        });

        /** Trips: a period on the left, its figures on the right; the last trips as a table */
        const PERIODS = ['trip', 'last', 'today', 'week', 'month', 'all', 'compare'];
        let tripSel = 0;
        const figure = (label, n, u, d) => {
            if (typeof n !== 'number') return { label, value: '--', unit: '' };
            const v = U.shown({ n, u, d });
            return { label, value: v.n.toFixed(v.d), unit: v.u };
        };
        function drawTrips(cv) {
            const now = Date.now(), cu = currency(), tr = tc.cur || tc.trips[tc.trips.length - 1], sel = PERIODS[tripSel];
            const names = [tc.cur || !tr ? 'This trip' : 'Last trip', 'Last trips', 'Today', 'Last 7 days', 'Last 30 days', 'All recorded', 'Compare'];
            const v = { nav: PERIODS.map((k, i) => ({ name: names[i], on: i === tripSel, key: 'period:' + k, run: () => { tripSel = i; changed(); } })),
                price: { label: 'Fuel price', value: tc.price ? tc.price.toFixed(2) + ' ' + cu : translate('Not set'), run: openPrice } };
            const sums = (x, cost) => [figure('Distance', x.km, 'km', 1), figure('Consumption', TRIPS.drivePer100(x), 'l/100 km', 1), figure('Fuel used', x.l, 'l', 2),
                { label: 'Cost', value: cost === null || cost === undefined ? '--' : cost.toFixed(2), unit: cost == null ? '' : cu }];
            // the average with the fuel burned standing in it, beside the one without
            const withStanding = (x) => { const f = figure('', x.km >= 1 ? x.l / x.km * 100 : null, 'l/100 km', 1); return f.value + (f.unit ? ' ' + f.unit : ''); };
            const standing = (x) => [['Fuel while standing', unitText(TRIPS.slowFuel(x), 'l', 2)], ['With standing', withStanding(x)]];
            if (!tr) v.empty = 'The first trip starts with the engine';
            else if (sel === 'trip') {
                const time = tr.driveMs + tr.idleMs;
                v.when = day(tr.start) + ', ' + clock(tr.start) + (tc.cur ? '' : ' - ' + clock(tr.end));
                v.big = sums(tr, tc.cost(tr)).concat({ label: 'Time', value: dur(time), unit: 'h' }, figure('Average speed', time > 60000 ? tr.km / (time / 3600000) : null, 'km/h', 0));
                v.small = standing(tr).concat([['Top speed', unitText(tr.vmax, 'km/h', 0)]]);
                if (tr.odo0 !== null) v.small.push(['Odometer', Math.round(U.shown({ n: tr.odo0, u: 'km', d: 0 }).n) + ' - ' + unitText(tr.odo1, 'km', 0)]);
                if (tr.tank0 !== null) v.small.push(['Tank', unitText(tr.tank0, 'l', 0) + ' - ' + unitText(tr.tank1, 'l', 0)]);
                if (details()) v.when += '  ·  ' + ((tc.cur ? Object.keys(tr.src) : (tr.src || '').split('+').filter(Boolean)).map((x) => translate(x === 'signal' ? 'car signal' : x)).join(', ') || translate('no fuel figure yet'));
                if (tr.noFuelMs > 60000) v.note = translate('No fuel figure') + ': ' + dur(tr.noFuelMs) + ' h';
            } else if (sel === 'last') {
                const num = (label, w) => ({ label, w, align: 'right' }), sum = tc.total('last', now), l100 = (x) => ({ text: figure('', TRIPS.drivePer100(x), 'l/100 km', 1).value, more: figure('', TRIPS.per100(x.km, x.l), 'l/100 km', 1).value });
                const time = tc.trips.reduce((a, x) => a + x.driveMs + x.idleMs, 0);
                v.table = { cols: [{ label: 'Started', w: 196 }, num('Time', 114), num('Distance', 146), num('Fuel', 126), Object.assign(num(shownUnit('l/100 km'), 116), { more: 'With standing' }), num('Cost', 146), num('Top speed', 142), num('Tank', 134)],
                    rows: tc.trips.slice().reverse().map((x) => {
                        const c = tc.cost(x);
                        return [day(x.start) + ', ' + clock(x.start), dur(x.driveMs + x.idleMs) + ' h', unitText(x.km, 'km', 1), unitText(x.l, 'l', 2), l100(x), c === null ? '--' : c.toFixed(2) + ' ' + cu,
                            unitText(x.vmax, 'km/h', 0), x.tank0 !== null && x.tank0 !== undefined ? Math.round(U.shown({ n: x.tank0, u: 'l', d: 0 }).n) + ' - ' + unitText(x.tank1, 'l', 0) : '--'];
                    }).concat(sum.n > 1 ? [[translate('Total'), dur(time) + ' h', unitText(sum.km, 'km', 1), unitText(sum.l, 'l', 2), l100(sum), sum.cost === null ? '--' : sum.cost.toFixed(2) + ' ' + cu, '', '']] : []) };
                if (!tc.trips.length) v.empty = 'No finished trip yet';
            } else if (sel === 'compare') {
                const num = (label, w) => ({ label, w, align: 'right' }), c = tc.cur;
                const rows = [['This trip', c ? { n: 1, km: c.km, l: c.l, lIdle: c.lIdle, lSlow: c.lSlow, cost: tc.cost(c) } : { n: 0 }], ['Last ' + TRIPS.KEEP + ' trips', tc.total('last', now)], ['Today', tc.total('today', now)],
                    ['Last 7 days', tc.total('week', now)], ['Last 30 days', tc.total('month', now)], ['All recorded', tc.total('all', now)]];
                v.table = { cols: [{ label: '', w: 240 }, num('Trips', 100), num('Distance', 170), num('Fuel', 160), num(shownUnit('l/100 km'), 130), num('With standing', 160), num('Cost', 160)],
                    rows: rows.map(([n, x]) => (!x.n ? [translate(n), '0', '--', '--', '--', '--', '--'] : [translate(n), String(x.n), unitText(x.km, 'km', 1), unitText(x.l, 'l', 2), figure('', TRIPS.drivePer100(x), 'l/100 km', 1).value,
                        figure('', x.km >= 1 ? x.l / x.km * 100 : null, 'l/100 km', 1).value, x.cost === null ? '--' : x.cost.toFixed(2) + ' ' + cu])) };
                v.help = [flow.k || sigDemo() ? 'Fuel: from the car\'s own fuel signal' : 'Fuel: from the engine unit until the car\'s fuel signal has learned its scaling',
                    'A trip runs from the engine start until the engine has been off for 10 minutes.  Currency: Settings.'];
            } else {
                const x = tc.total(sel, now);
                v.big = sums(x.n ? x : { km: null, l: null }, x.n ? x.cost : null).concat({ label: 'Trips', value: String(x.n), unit: '' });
                if (x.n) v.small = standing(x);
                if (sel === 'all' && tc.all.since) v.when = translate('Since') + ' ' + day(tc.all.since) + ' ' + new Date(tc.all.since).getFullYear();
            }
            PAGES.trips(cv, G, v);
        }

        /** a screen of your own: its gauges (the one chosen marked while browsing), the screens over them */
        function drawScreen(cv, t, pg) {
            const sc = pg.screen, L = SCR.layout(sc.layout), l = pages(), y = PAGES.GAUGES_TOP, box = { x: PAGES.X0, y, w: PAGES.X1 - PAGES.X0, h: G.pageBottom(cv) - 4 - y };
            const own = l.map((x, j) => ({ x, j })).filter((q) => q.x.screen);
            PAGES.screens(cv, G, own.map(({ x, j }) => ({ name: x.blank ? '+' : translate('Screen') + ' ' + (x.p + 1), w: x.blank ? 70 : 150, on: x === pg, run: () => show(j), key: 'screen:' + x.p })),
                { label: 'Layout', w: 160, run: openLayout, key: 'layout' });
            gliding = SCR.draw(cv, t, G, L, slotsOf(sc).map(slotData), box, false, browsing ? cursor : -1, fit) || gliding;
            // a gauge tapped or pressed: the choice of its value
            if (cv.own) SCR.boxes(L, box.x, box.y, box.w, box.h, false).forEach((b, i) => cv.target(b.x, b.y, b.w, b.h, () => openGauge(i), 'gauge:' + i, 0, 'line'));
        }

        /** the header's tabs: [this page's tab?, label, key]; where lists are paged, with the page's place */
        function tabsOf(pg) {
            const TABS = { gauges: 'Gauges', trips: 'Trips', engine: 'Engine', energy: 'Battery', log: 'Log', signals: 'Car signals', units: 'Control units', hunter: 'Hunter' };
            return Object.keys(TABS).filter((k) => pages().some((x) => x.group === k)).map((k) => {
                const l = pages().filter((x) => x.group === k && (k !== 'units' || x.unit === pg.unit));
                return [pg.group === k, TABS[k] + (pg.group === k && l.length > 1 && (!scrolls || k === 'hunter') ? ' ' + (l.indexOf(pg) + 1) + '/' + l.length : ''), k];
            });
        }

        /* ---------- the classic theme's pages (design.js) ---------- */
        const classic = (() => {
            const PAGES = PAGES_CLASSIC, ROWS = PAGES.ROWS, COLS = 5, CARDS = 30, GO = '#2fd27a';
            const browseNote = (s) => (browsing ? s : null);

            function drawUnits(cv, t) {
                const p = G.panel(cv, t, 24, 52, 1552, 460, 'Control units');
                let bx = 42 + cv.textWidth('Control units', 26, { font: 'bold' }) + 28;
                bx += G.button(cv, t, bx, 62, 0, 38, busy ? 'Scanning...' : 'Scan units', scanUnits, { key: 'scan', busy, primary: !units.length }) + 12;
                const note = browseNote('knob: choose  ·  press: open') || msg || (units.length ? units.length + ' ' + plural(units.length, 'answered', 'answered') : '');
                if (busy) {
                    const w = 300, x = 1552 - w, f = (Date.now() / 1200) % 1;
                    cv.roundRect(x, 71, w, 8, 4, t.track);
                    cv.roundRect(x + f * (w - 80), 71, 80, 8, 4, t.accent);
                    cv.text(fit(cv, note, 22, x - 20 - bx), x - 20, 88, 22, t.text, { align: 'right' });
                } else if (note) cv.text(fit(cv, note, 22, 1552 - bx - 24), 1552, 88, 22, phase === 'error' ? t.crit : t.dim, { align: 'right' });
                if (!units.length) {
                    const mid = Math.round((p.y + p.h) / 2) + 20;
                    cv.text(busy ? 'Scanning...' : 'Scan units to see the car\'s control units (ignition on)', 800, mid, 30, t.dim, { align: 'center' });
                    cv.text('Only reads: identification and live values, nothing is written or changed in the car.', 800, mid + 44, 22, t.dim, { align: 'center' });
                    return;
                }
                const cw = 296, ch = 76;
                units.slice(0, CARDS).forEach((u, i) => {
                    const x = 48 + (i % COLS) * (cw + 8), y = 116 + Math.floor(i / COLS) * (ch + 8);
                    const on = browsing && i === cursor, col = u.silent ? t.dim : GO;
                    cv.roundRect(x, y, cw, ch, 10, withAlpha('#b4bccc', on ? 0.16 : 0.07));
                    cv.fillRect(x, y + 12, 4, ch - 24, u.silent ? t.dim : t.sel || t.accent);
                    if (on) cv.strokeRoundRect(x, y, cw, ch, 10, 2, t.sel || t.accent);
                    cv.text(fit(cv, unitName(u), 24, cw - 40, { font: 'bold' }), x + 20, y + 32, 24, t.text, { font: 'bold' });
                    const sub = '0x' + hex(u.addr) + (u.variant ? '  ·  ' + u.variant : details() && u.index ? '  ·  index ' + u.index : '');
                    cv.text(fit(cv, sub, 18, cw - 70), x + 20, y + 60, 18, t.dim);
                    cv.circle(x + cw - 20, y + 54, 6, col);
                    if (cv.own) cv.target(x, y, cw, ch, () => goUnit(u), 'unit:' + u.addr);      // a tap or press opens it
                });
                if (units.length > CARDS) cv.text('+ ' + (units.length - CARDS) + ' more', 1552, 506, 20, t.dim, { align: 'right' });
            }

            function drawLog(cv, t, pg) {
                const on = logger.on, c = logger.cur;
                const which = logOf < 0 ? translate('Pull') : logOf && screens[logOf - 1] ? translate('Gauges') + ' ' + logOf : translate('All gauges');
                const note = on ? lasted(Date.now() - c.at) + ' min  ·  ' + c.rows + ' ' + translate('rows') : browseNote('knob: scroll  ·  press: open') || logger.message;
                gliding = PAGES.listPanel(cv, t, G, fit, {
                    title: 'Log', note, noteColor: on ? t.crit : logger.message ? t.warn : null, details: false,
                    buttons: [{ label: on ? 'Stop log' : 'Start log', run: logToggle, key: 'logrun', primary: true, color: on ? t.crit : undefined },
                        on ? null : { label: translate('Values') + ': ' + which, run: logNext, key: 'logof' }],
                    rows: listRows(pg), scroll: scrolls ? scrollOf(pg) : null, key: listKey(pg), cursor: browsing ? cursor : -1,
                    empty: 'No values chosen: make a screen on the Gauges tab first',
                }) || gliding;
            }

            /** a unit's page: its identification, (engine) its OBD-II data, every identifier of its catalog */
            function drawUnit(cv, t, pg) {
                const u = pg.unit, all = view(u), rows = listRows(pg);
                const c = catalog(u.sgbd);
                const title = unitName(u) + (u.variant ? '  ·  ' + u.variant : '');
                let note = u.msg, progress = null;
                if (sweep && sweep.u === u) { progress = sweep.i / sweep.rows.length; note = 'Reading ' + sweep.i + ' / ' + sweep.rows.length; } else if (!note) {
                    const ok = all.filter((r) => state(u.res[r.key]) === 'ok').length;
                    note = (scrolls ? '' : (pg.p * ROWS + 1) + '-' + Math.min(all.length, pg.p * ROWS + ROWS) + ' ' + translate('of') + ' ' + all.length + '  ·  ') + ok + ' ' + translate('of') + ' ' + all.length + ' ' + translate('read');
                    if (details() && c) note += '  ·  catalog ' + c.sgbd + (c.builtin ? ' (built in)' : '') + (u.closest ? ', the closest' : '');
                    if (u.silent) note += '  ·  not answering';
                }
                gliding = PAGES.listPanel(cv, t, G, fit, {
                    title, note: browseNote('knob: scroll  ·  push up / down: page') || note, progress, details: details(),
                    buttons: [{ label: 'All units', run: () => openTab(tabKeys.indexOf('units')), key: 'units' },
                        { label: sweep && sweep.u === u ? 'Stop reading' : 'Read all', run: () => readAll(u), key: 'readall' }],
                    rows: rows.map((row) => {
                        const s = state(u.res[row.key]), v = baseValue(u, row);
                        return { name: nameOf(u, row), source: sourceOf(row), text: v.text, dim: v.dim, warn: v.warn, dimName: s === 'absent' || !obdSupported(u, row) };
                    }),
                    scroll: scrolls ? scrollOf(pg) : null, key: listKey(pg), cursor: browsing ? cursor : -1,
                    empty: 'Nothing to show (Settings: Unit pages show)',
                }) || gliding;
            }

            /** Engine: the engine unit's values worth a look */
            function drawEngine(cv, t, pg) {
                const u = engineUnit(), all = engineView(), rows = listRows(pg);
                const items = all.filter((r) => !r.header);
                const ok = items.filter((r) => { const x = r.unit || u; return r.useful ? usefulRows(x, r.useful).every((y) => state(x.res[y.key]) === 'ok') : state(x.res[r.key]) === 'ok'; }).length;
                const counts = items.some((r) => r.useful && isTotal(r.useful));
                const note = browseNote('knob: scroll  ·  push up / down: page' + (counts ? '  ·  press on a "this drive" total: reset' : '')) || (u.silent ? 'The engine unit isn\'t answering (ignition on?)'
                    : (scrolls || items.length <= ROWS ? '' : translate('page') + ' ' + (pg.p + 1) + ' ' + translate('of') + ' ' + pg.n + '  ·  ') + ok + ' ' + translate('of') + ' ' + items.length + ' ' + translate('values read'));
                gliding = PAGES.listPanel(cv, t, G, fit, {
                    title: 'Engine', note, noteColor: u.silent ? t.warn : null, details: details(),
                    buttons: counts ? [{ label: 'Reset drive totals', run: () => driveReset('by hand', true), key: 'drivereset' }] : null,
                    rows: rows.map((row) => {
                        if (row.header) return row;
                        const ru = row.unit || u;
                        // (bank 2's rows are under their own headers: their names as they are)
                        if (row.useful) { const v = usefulValue(ru, row.useful); return { name: row.unit ? row.useful.item.name : bankName(u, row.useful.item), source: (row.unit ? '13:' : '') + usefulSource(ru, row.useful), text: v.text, dim: v.dim, warn: v.warn }; }
                        const v = baseValue(u, row);
                        return { name: nameOf(u, row), source: sourceOf(row), text: v.text, dim: v.dim, warn: v.warn };
                    }),
                    scroll: scrolls ? scrollOf(pg) : null, key: listKey(pg), cursor: browsing ? cursor : -1,
                    empty: u.demo ? 'Loading...' : 'The engine unit has no values to show',
                }) || gliding;
            }

            function drawEnergy(cv, t, pg) {
                const all = energyView(), rows = listRows(pg);
                const items = all.filter((r) => r.useful);
                const ok = items.filter((r) => usefulRows(r.unit, r.useful).every((x) => state(r.unit.res[x.key]) === 'ok')).length;
                const note = browseNote('knob: scroll  ·  push up / down: page')
                    || (scrolls || items.length <= ROWS ? '' : translate('page') + ' ' + (pg.p + 1) + ' ' + translate('of') + ' ' + pg.n + '  ·  ')
                        + ok + ' ' + translate('of') + ' ' + items.length + ' ' + translate('values read');
                gliding = PAGES.listPanel(cv, t, G, fit, {
                    title: 'Energy', note, details: details(),
                    rows: rows.map((row) => {
                        if (row.header) return row;
                        if (row.note) return { name: row.name, text: row.text, dim: true };
                        const v = usefulValue(row.unit, row.useful);
                        return { name: row.useful.item.name, source: usefulSource(row.unit, row.useful), text: v.text, dim: v.dim, warn: v.warn };
                    }),
                    scroll: scrolls ? scrollOf(pg) : null, key: listKey(pg), cursor: browsing ? cursor : -1,
                    empty: 'No battery or converter values are available',
                }) || gliding;
            }

            function drawSignals(cv, t, pg) {
                const all = sigView(), items = all.filter((r) => r.sig), rows = listRows(pg);
                const n = items.filter((r) => { const v = sigValue(r.sig); return v && !v.bad; }).length;
                const note = browseNote('knob: scroll  ·  push up / down: page') || (!sigSubs && !sigDemo() ? 'connecting...'
                    : (scrolls ? '' : translate('page') + ' ' + (pg.p + 1) + ' ' + translate('of') + ' ' + pg.n + '  ·  ') + n + ' ' + translate('of') + ' ' + items.length + ' ' + translate('with a value'));
                gliding = PAGES.listPanel(cv, t, G, fit, {
                    title: 'Car signals', note, details: details(),
                    rows: rows.map((row) => {
                        if (row.header) return row;
                        const it = row.sig, v = sigText(it);
                        return { name: it.name, source: sigSource(it), sourceWarn: !!(it.q || it.raw), text: ascii(v.text), dim: v.dim };
                    }),
                    scroll: scrolls ? scrollOf(pg) : null, key: listKey(pg), cursor: browsing ? cursor : -1,
                    empty: 'Nothing has come from the car yet',
                }) || gliding;
            }

            /** Trips: page 1 this trip (or the last) and the last 5, page 2 the totals and the fuel price */
            const f1 = (x) => (x === null || x === undefined ? '--' : x.toFixed(1)), f2 = (x) => (x === null || x === undefined ? '--' : x.toFixed(2));
            /** buttons right of a panel's title; y: the panel's top (each panel's own row, not the first one's) */
            function titleButtons(cv, t, title, list, y) {
                let bx = 42 + cv.textWidth(title, 26, { font: 'bold' }) + 28;
                const by = (y === undefined ? 52 : y) + 10;
                list.forEach((b) => { bx += G.button(cv, t, bx, by, 0, 38, b.label, b.run, b) + 12; });
            }
            /** a trip computer readout ({ value, unit, decimals } in the car's units) in the shown unit */
            const readoutIn = (c) => {
                if (typeof c.value !== 'number') return c.unit ? Object.assign({}, c, { unit: shownUnit(c.unit) }) : c;
                const v = U.shown({ n: c.value, u: c.unit, d: c.decimals });
                return Object.assign({}, c, { value: v.n, unit: v.u, decimals: v.d });
            };
            function drawTrips(cv, t, pg) {
                const now = Date.now(), cur = tc.cur, last = tc.trips[tc.trips.length - 1], tr = cur || last, cu = currency();
                if (pg.p === 1) { drawTotals(cv, t, now, cu); return; }
                const title = cur ? 'This trip  ·  since ' + clock(cur.start) : last ? 'Last trip  ·  ' + day(last.start) + ', ' + clock(last.start) + ' - ' + clock(last.end) : 'Trip computer';
                G.panel(cv, t, 24, 52, 1552, 196, title);
                titleButtons(cv, t, title, [{ label: 'Totals', run: () => turnPage(1), key: 'totals' }]);
                if (!tr) cv.text(tripsOn() ? 'The first trip starts with the engine: every drive is counted, also while this screen is closed' : 'The trip computer is off (Settings)', 800, 170, 26, t.dim, { align: 'center' });
                else {
                    const avg = TRIPS.per100(tr.km, tr.l), cost = tc.cost(tr), time = tr.driveMs + tr.idleMs;
                    [
                        { label: 'Distance', value: tr.km, unit: 'km', decimals: 1 },
                        { label: 'Fuel used', value: tr.l, unit: 'l', decimals: 2 },
                        { label: 'Consumption', value: avg, unit: 'l/100 km', decimals: 1 },
                        { label: 'Cost', value: cost, unit: cost === null ? '' : cu, decimals: 2 },
                        { label: 'Time', text: dur(time), unit: 'h' },
                        { label: 'Average speed', value: time > 60000 ? tr.km / (time / 3600000) : null, unit: 'km/h', decimals: 0 },
                    ].map(readoutIn).forEach((c, i) => G.readout(cv, t, 48 + i * 254, 108, Object.assign({ size: 54, labelSize: 18 }, c)));
                    const notes = ['standing ' + unitText(tr.lIdle, 'l', 2), 'top speed ' + unitText(tr.vmax, 'km/h', 0)];
                    if (tr.odo0 !== null) notes.push('odometer ' + unitText(tr.odo0, 'km', 0) + ' - ' + unitText(tr.odo1, 'km', 0));
                    if (tr.tank0 !== null) notes.push('tank ' + unitText(tr.tank0, 'l', 0) + ' - ' + unitText(tr.tank1, 'l', 0));
                    if (details()) {
                        const src = cur ? Object.keys(cur.src) : (tr.src || '').split('+').filter(Boolean);
                        notes.push(src.length ? 'fuel from the ' + src.map((x) => (x === 'signal' ? 'car signal' : x)).join(' and ') : 'no fuel figure yet');
                    }
                    cv.text(fit(cv, notes.join('  ·  '), 19, 1500), 48, 232, 19, t.dim);
                    if (tr.noFuelMs > 60000) cv.text('no fuel figure for ' + dur(tr.noFuelMs) + ' h (not counted)', 1552, 88, 20, t.warn, { align: 'right' });
                }
                G.panel(cv, t, 24, 260, 1552, 252, 'Last ' + TRIPS.KEEP + ' trips');
                const cols = [{ label: 'Started', w: 240 }, { label: 'Time', w: 130, align: 'right' }, { label: 'Distance', w: 190, align: 'right' },
                    { label: 'Fuel', w: 170, align: 'right' }, { label: 'l/100 km', w: 170, align: 'right' }, { label: 'Cost', w: 240, align: 'right' },
                    { label: 'Top speed', w: 180, align: 'right' }, { label: 'Tank', w: 184, align: 'right' }];
                const rows = tc.trips.slice().reverse().map((x) => {
                    const c = tc.cost(x);
                    return [day(x.start) + ', ' + clock(x.start), dur(x.driveMs + x.idleMs) + ' h', f1(x.km) + ' km', f2(x.l) + ' l', f1(TRIPS.per100(x.km, x.l)),
                        c === null ? '--' : f2(c) + ' ' + cu, Math.round(x.vmax) + ' km/h', x.tank0 !== null ? x.tank0 + ' - ' + x.tank1 + ' l' : '--'];
                });
                G.table(cv, t, 48, 316, 1504, cols, rows, { rowH: 32, size: 22, empty: 'No finished trip yet' });
            }
            function drawTotals(cv, t, now, cu) {
                G.panel(cv, t, 24, 52, 1552, 300, 'Totals');
                titleButtons(cv, t, 'Totals', [{ label: 'Last trips', run: () => turnPage(-1), key: 'trips' }]);
                const cur = tc.cur, row = (name, x) => {
                    if (!x || !x.n) return [name, '0', '--', '--', '--', '--'];
                    const avg = TRIPS.per100(x.km, x.l);
                    return [name, String(x.n), unitText(x.km, 'km', 1), unitText(x.l, 'l', 2), avg === null ? '--' : U.shown({ n: avg, u: 'l/100 km', d: 1 }).n.toFixed(1),
                        x.cost === null ? '--' : f2(x.cost) + ' ' + cu];
                };
                const rows = [
                    row('This trip', cur ? { n: 1, km: cur.km, l: cur.l, cost: tc.cost(cur) } : null),
                    row('Last ' + TRIPS.KEEP + ' trips', tc.total('last', now)),
                    row('Today', tc.total('today', now)),
                    row('Last 7 days', tc.total('week', now)),
                    row('Last 30 days', tc.total('month', now)),
                    row('All recorded' + (tc.all.since ? ' (since ' + day(tc.all.since) + ' ' + new Date(tc.all.since).getFullYear() + ')' : ''), tc.total('all', now)),
                ];
                G.table(cv, t, 48, 108, 1504, [{ label: '', w: 470 }, { label: 'Trips', w: 130, align: 'right' }, { label: 'Distance', w: 220, align: 'right' },
                    { label: 'Fuel', w: 200, align: 'right' }, { label: shownUnit('l/100 km'), w: 200, align: 'right' }, { label: 'Cost', w: 284, align: 'right' }], rows, { rowH: 36, size: 24 });
                G.panel(cv, t, 24, 364, 1552, 148, 'Fuel price');
                titleButtons(cv, t, 'Fuel price', [{ label: 'Change', run: openPrice, key: 'price' }], 364);
                G.readout(cv, t, 48, 414, { text: tc.price ? tc.price.toFixed(2) : 'not set', unit: tc.price ? cu + ' a litre' : '', size: 56 });
                const tx = 560;
                cv.text((cv.own ? 'Change it with the knob or the buttons.' : 'The Fuel price button, then the knob.') + ' This trip, and trips that had no price, follow it; the others keep theirs.', tx, 426, 20, t.dim);
                cv.text(flow.k || sigDemo() ? 'Fuel: from the car\'s own fuel signal' : 'Fuel: from the engine unit until the car\'s fuel signal has learned its scaling', tx, 458, 20, t.dim);
                cv.text('A trip runs from the engine start until the engine has been off for 10 minutes.  Currency: Settings.', tx, 490, 20, t.dim);
            }

            /** a screen of your own: its gauges (the one chosen marked while browsing) */
            function drawScreen(cv, t, pg) {
                const sc = pg.screen, hint = browsing ? 30 : 0, L = SCR.layout(sc.layout);
                SCR.draw(cv, t, G, L, slotsOf(sc).map(slotData), { x: 24, y: 52, w: 1552, h: 460 - hint }, false, browsing ? cursor : -1, fit);
                // a gauge tapped or pressed: the choice of its value
                if (cv.own) SCR.boxes(L, 24, 52, 1552, 460 - hint, false).forEach((b, i) => cv.target(b.x, b.y, b.w, b.h, () => openGauge(i), 'gauge:' + i));
                if (browsing) cv.text('knob: choose a gauge  ·  press: its value and the layout  ·  push up / down: page', 800, 506, 20, t.dim, { align: 'center' });
            }
            /** the header's tabs: [this page's tab?, label, key] */
            function tabsOf(pg) {
                const pp = (x) => (x.n > 1 ? ' ' + (x.p + 1) + '/' + x.n : '');
                const ppTab = (x) => { const l = pages().filter((y) => tabOf(y.group) === tabOf(x.group)); return l.length > 1 ? ' ' + (l.indexOf(x) + 1) + '/' + l.length : ''; };
                const tabs = [[pg.group === 'gauges', pg.screen ? (pg.blank ? 'New screen' : 'Gauges' + pp(pg)) : 'Gauges', 'gauges']];
                if (tripsOn()) tabs.push([pg.group === 'trips', 'Trips', 'trips']);
                tabs.push([pg.group === 'log', 'Log' + (pg.group === 'log' ? pp(pg) : ''), 'log']);
                tabs.push([pg.group === 'signals', 'Signals' + (pg.group === 'signals' ? pp(pg) : ''), 'signals'],
                    [tabOf(pg.group) === 'engine', 'Engine' + (tabOf(pg.group) === 'engine' ? ppTab(pg) : ''), 'engine'],
                    [pg.group === 'units', pg.group === 'units' && pg.unit ? ECU[pg.unit.addr] ? ECU[pg.unit.addr].split(' ')[0] + pp(pg) : 'Unit' + pp(pg) : 'Units', 'units']);
                if (hunterTab.on()) tabs.push([pg.group === 'hunter', 'Hunter' + (pg.group === 'hunter' ? pp(pg) : ''), 'hunter']);
                return tabs;
            }
            return { drawUnits, drawLog, drawUnit, drawEngine, drawEnergy, drawSignals, drawTrips, drawScreen, tabsOf };
        })();

        let drawn = -1, btnPage = null, tabKeys = [];
        const groupOf = (x) => x.group;
        // the header tab a page is under: in the classic theme Energy's pages follow the Engine's
        const tabOf = (g) => (g === 'energy' && !modern() ? 'engine' : g);
        /** the next (d 1) or previous (-1) page of the group shown, round (Units: its unit's pages) */
        function turnPage(d) {
            const l = pages(), pg = current(), idx = [];
            l.forEach((x, j) => { if (tabOf(x.group) === tabOf(pg.group) && (pg.group !== 'units' || x.unit === pg.unit)) idx.push(j); });
            if (idx.length < 2) return;
            page = idx[(idx.indexOf(page) + d + idx.length) % idx.length]; cursor = 0;
            buttons(); changed();
        }
        /** header tab i: its first page; the tab shown: its next page (Units on a unit's page: back to the list) */
        function openTab(i, fromKnob) {
            const key = tabKeys[i], pg = current(), l = pages();
            if (!key) return;
            dropInline();
            if (tabOf(pg.group) === key && !fromKnob) {
                if (key === 'units' && pg.unit) { page = l.findIndex((x) => x.group === 'units' && !x.unit); cursor = 0; buttons(); changed(); return; }
                turnPage(1); return;
            }
            const j = l.findIndex((x) => x.group === key);
            if (j >= 0) { page = j; cursor = 0; buttons(); changed(); }
        }
        if (ctx.onTab) ctx.onTab((i) => { try { openTab(i); } catch (e) { log.warn('tab: ' + e); } });
        // a finger dragged on a list or the controller turned on it (cv.scroll): the list moves
        if (ctx.onScroll) ctx.onScroll((dy) => {
            const pg = current();
            if (!pg.unit && pg.group !== 'energy' && pg.group !== 'log') return false;
            const s = scrollOf(pg), y = G.clamp(s.y + dy, 0, s.max), moved = y !== s.y;
            s.y = y;
            if (moved) changed();
            return moved;
        });
        if (ctx.onLayout) ctx.onLayout(() => changed());
        const REST = 250;                 // a still page: looked at again this often (a change draws at once)
        let shotT = 0;
        async function render(force) {
            // drawn when something changed or still moves; a screen of your own at least every REST (its peaks, traces and
            // held numbers), the scan's sign 30 times a second
            // (the classic theme: a screen of your own, the scan and a unit read through every frame)
            const pg0 = current(), look = modern(), since = Date.now() - shotT;
            const due = pg0.group === 'hunter' && hunterTab.animated(pg0.p) ? 0 : busy && pg0.group === 'units' ? 33 : sweep && pg0.unit === sweep.u ? 100 : pg0.screen ? REST : Infinity;
            if (!look) {
                if (!force && drawn === version && !busy && !gliding && !pg0.screen && !(pg0.group === 'hunter' && hunterTab.animated(pg0.p)) && !(sweep && pg0.unit === sweep.u)) return 0;
            } else if (!force && drawn === version && !gliding && since < due) return Math.min(REST, due - since);
            drawn = version; shotT = Date.now();
            gliding = false;
            const t = ctx.theme();
            const cv = ctx.canvas(W, H);
            if (!look || pg0.group === 'hunter' || inline) cv.clear(t.bg); else LOOK.stage(cv, t);
            if (!!cv.own !== scrolls) {
                // the kit runs the screen now, or no longer: lists scroll or are paged; the same list stays shown
                scrolls = !!cv.own;
                if (!look) { pagesCache = null; page = Math.max(0, pages().findIndex((x) => x.group === pg0.group && x.unit === pg0.unit)); }
                cursor = 0;
            }
            const pg = current();
            if (pg !== btnPage) { btnPage = pg; buttons(); }       // the buttons of the page now (also after the knob changed it)
            const P = look ? { drawUnits, drawLog, drawUnit, drawEngine, drawEnergy, drawSignals, drawTrips, drawScreen, tabsOf } : classic;
            if (inline) inline.draw(cv, t);
            else if (pg.screen) P.drawScreen(cv, t, pg);
            else if (pg.group === 'trips') P.drawTrips(cv, t, pg);
            else if (pg.group === 'log') P.drawLog(cv, t, pg);
            else if (pg.group === 'signals') P.drawSignals(cv, t, pg);
            else if (pg.group === 'energy') P.drawEnergy(cv, t, pg);
            else if (pg.group === 'engine') P.drawEngine(cv, t, pg);
            else if (pg.group === 'hunter') hunterTab.draw(cv, t, pg.p);
            else if (pg.unit) P.drawUnit(cv, t, pg);
            else P.drawUnits(cv, t);
            const tabs = P.tabsOf(pg);
            tabKeys = tabs.map((x) => x[2]);
            const isDemo = (x) => (x.isSig ? !(x.sig && x.sig.tc) && sigDemo() : !!(x.unit && x.unit.demo));      // the trip computer's: always the car's
            const demoNow = pg.group === 'trips' ? false : pg.group === 'log' ? logSource().some(isDemo) : pg.group === 'hunter' ? hunterTab.demo() : pg.screen ? screenItems(pg.screen).some(isDemo) : pg.group === 'signals' ? sigDemo()
                : pg.group === 'energy' ? energyView().some((r) => r.unit && r.unit.demo)
                : pg.unit ? !!pg.unit.demo : demoUnits || (!units.length && useDemo());
            G.frame(cv, t, tabs.map((x) => x[1]), Math.max(0, tabs.findIndex((x) => x[0])),
                [demoNow && { text: 'DEMO' }, browsing && { text: 'KNOB', color: 'accent' }]);
            await ui.image('MAIN_GFX', cv);
            return !look || gliding || drawn !== version ? 0 : Math.min(REST, due);
        }

        /* ---------- home-screen widget: the screen Settings names ---------- */
        // big widget: a picture of its gauges (the HMI crops about 5 % of each edge, app.json startWidget.safe
        // keeps clear of that); small one: its values as the layout's text lines (it shows no picture)
        const wrec = {}, wcan = {}, wtext = {}, wlast = {};
        const wvalue = (d) => (G.isNum(d.n) ? SCR.numText(d) + (d.u ? ' ' + d.u : '') : d.text);
        function widgetCells(inst, sc) {
            const on = !inst.big, list = on && sc ? slotsOf(sc).map(slotData).filter((d) => !d.empty) : [];
            // one short line per text cell (each shows about 20 characters)
            const line = (d) => { if (!d) return ''; const v = wvalue(d); return SCR.short(d.name).slice(0, Math.max(4, 21 - v.length)) + ' ' + v; };
            const first = list[0], frac = first && G.isNum(first.n) ? G.clamp((first.n - first.sc.min) / (first.sc.max - first.sc.min), 0, 1) : null;
            const cells = {
                Title: [on ? 'Live Data' : '', 'Text'],
                TextRecordings: [on ? (sc ? line(list[0]) : 'Make a screen in the app') : '', 'Text'],
                TextCam: [on ? line(list[1]) : '', 'Text'],
                TimeElapsed: [on ? line(list[2]) : '', 'Text'],
                TimeRemaining: [on ? line(list[3]) : '', 'Text'],
                ProgressbarVisible: [on && frac !== null, 'Bool'],
                // the layout's progress bar takes a share 0..1 (a percentage showed it full at any value)
                Progress: [on && frac !== null ? Math.round(frac * 100) / 100 : 0, 'Float'],
            };
            const prev = wtext[inst.spawnId] || (wtext[inst.spawnId] = {});
            Object.keys(cells).forEach((k) => {
                const v = JSON.stringify(cells[k][0]);
                if (prev[k] === v) return;
                prev[k] = v;
                ctx.widget.set(inst.spawnId, k, cells[k][0], cells[k][1]);
            });
        }
        function renderWidget(inst) {
            // one out of sight: again every few seconds only (in case the HMI's "shown" never comes)
            if (!inst.visible && Date.now() - (wlast[inst.spawnId] || 0) < 3000) return null;
            wlast[inst.spawnId] = Date.now();
            const sc = widgetScreen();
            widgetCells(inst, sc);
            if (!inst.big) return null;
            const sw = ctx.spec.startWidget || {}, [w, h] = sw.size || [384, 256], key = w + 'x' + h;
            const scale = sw.scale || 1, rec = (wrec[key] || (wrec[key] = new Recorder(w, h, { textScale: scale }))).reset(), t = ctx.theme();
            const box = SCR.widgetBox(w, h, sw.safe, settings.get('widgetFit'));      // clear of the edges the HMI crops and fades
            if (sc) SCR.draw(rec, t, G, SCR.layout(sc.layout), slotsOf(sc).map(slotData), box, true, -1, fit);
            else {
                const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
                rec.text('Live Data', cx, cy - 6, 30, t.text, { align: 'center', font: 'bold' });
                rec.text(fit(rec, screens.length ? 'No Gauges ' + settings.get('widget') + ' (Settings)' : 'Make a screen in the app first', 16, box.w), cx, cy + 24, 16, t.text, { align: 'center' });
            }
            const cv = (wcan[key] || (wcan[key] = new ScaledCanvas(w, h, scale))).clear([0, 0, 0, 0]);
            play(rec.words(), cv);
            return cv.canvas;
        }
        if (ctx.widget) {
            ctx.widget.loop(() => settings.get('widgetFps') || 8, renderWidget);
            ctx.widget.onChange((why) => { if (why === 'resized' || why === 'placed') Object.keys(wtext).forEach((k) => delete wtext[k]); });
            // a tap opens the app (kit/mgu.js): on the widget's screen
            ctx.widget.onTap(() => {
                const i = pages().findIndex((x) => x.screen && x.screen === widgetScreen());
                if (i >= 0) { page = i; cursor = 0; dropInline(); changed(); }
            });
        }

        var loop = ctx.loop('MAIN', 4, () => render(false));
        let scannedOnOpen = false;
        // opened: the control units are scanned for the pages that show them (the classic theme has them always), else (modern)
        // only the engine's units are asked their type
        const maybeAuto = () => {
            const all = (pageOn('units') || pageOn('energy')) && settings.get('autoScan');
            if (!all && !modern()) return;
            if (all ? scannedOnOpen : scannedOnOpen || (named[0x12] && (named[0x13] || !isTwin()))) return;
            if (all) scannedOnOpen = true;
            setTimeout(all ? scanUnits : nameEngine, 1500);        // give the diagnostic link's availability a moment
        };
        const redraw = () => { changed(); setTimeout(changed, 600); };
        ui.onVisible((name, on) => {
            if (name !== 'MAIN') return;
            if (on) { maybeAuto(); redraw(); buttons(); } else { link.cancel(); browse(false); hunterSync(); }
        });
        if (ui.onFocus) ui.onFocus((name, on) => { if (name === 'MAIN' && on) redraw(); });
        if (ui.isVisible('MAIN')) maybeAuto();
        settings.onChange((key) => {
            // the ranges, peaks and traces so far are in the unit shown before
            if (UNITS.KEYS.indexOf(key) >= 0) { ranges.clear(); peaks.clear(); traces.clear(); }
            if (key === 'directLink') directSync();
            if (key === 'hunter' || key === 'advanced') hunterSync();
            if (key === 'logPage' && !pageOn('log') && logger.on) logger.stop('');
            if (key === 'unitsPage' && !pageOn('units') && sweep) endSweep('stopped');
            // the themes count the trip's average differently: its scale, peak and trace start again
            if (key === 'appTheme') [ranges, peaks, traces].forEach((m) => m.delete('sig:tcAvg'));
            relayout();
            if (key === 'appTheme') buttons();
            if ((key === 'appTheme' || key === 'unitsPage' || key === 'energyPage') && ui.isVisible('MAIN')) maybeAuto();
        });
        buttons();
        render(true).then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    }
}

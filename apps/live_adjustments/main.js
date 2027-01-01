'use strict';
/**
 * Engine Config - native live tweaks for the BMW MGU (iDrive 7), one tab each (drawn by ui.js and look.js, in the classic theme by ui_classic.js):
 *   Exhaust Flap - BMW's own 0x60FD on the DME, or MHD's flap setting with MHD picked (controller.js + adapters), always there;
 *   Engine Map / Burbles / Max Cooling / Active Sound / Valet - the tune picked in Settings
 *   ("Tuning software": Off, BM3, MHD, MG Flasher) gets its own tabs (tune.js). Off sends nothing;
 *   xDrive - EXPERIMENTAL, xDrive off until the ignition cycle (xdrive.js), only with its setting on;
 *   xDrive by the steering wheel - EXPERIMENTAL, hold the cruise Cancel key 4 s: off / back on (cancel_hold.js),
 *     its own setting, only with xDrive on; the BDC's key status is read, nothing else is sent;
 *   xDrive live - read only: front / rear split, wheel slip, steering, yaw and g, the highest with a reset (xdrive_live.js), with that setting
 *   or once the car showed it has xDrive;
 *   Data Log - read only: values of the engine unit, recorded, to a phone or a USB stick (datalog.js, logpage.js).
 *
 * Exhaust Flap modes: OEM (hand the flap back to the DME), OPEN (request it open) and
 * CLOSE (request it shut), and DRIVE MODE: the flap follows the
 * driving mode (auto.js: Sport -> Open, Comfort / Adaptive -> OEM, Eco Pro -> Close; saved with the
 * settings). On top (auto.js): Hold (Open / Close sent again every 15 s, the DME lets a tester's
 * command go after ~20 s) and "Close: hand back above" (Close paused above that engine speed, and
 * without a live engine speed). The command leaves the app only on a button press or, with Drive
 * mode chosen, on a driving mode change; opening the app sends nothing. Or, with "Open after every start" on (#364,
 * off by default), once after every start: the app starts with the car for that, and stays idle while it is off.
 * Control goes through a per-DME adapter over the car's own diagnostic link
 * (kit/diag.js, reused). With "Control source = Simulated" (the default) or when no
 * validated+armed adapter matches the car, it runs fully simulated and touches
 * nothing. The screen separates requested / accepted / confirmed and never shows a
 * request as done without a real read-back.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { Canvas } = require('./kit/canvas');
const MODERN = require('./ui'), CLASSIC = require('./ui_classic');      // (design.js: the theme picked)
const { modern } = require('./kit/design');
const { Controller, REFRESH_KEYS } = require('./controller');
const { TuneControl } = require('./tune');
const { XDriveControl } = require('./xdrive');
const { XDriveLive } = require('./xdrive_live');
const { CancelHold } = require('./cancel_hold');
const { rescan, EVERY_MS: RESCAN_MS } = require('./rescan');
const Car = require('./kit/car');
const { AutoFlap } = require('./auto');
const { PinLock } = require('./pin');
const { Motion } = require('./motion');
const { Names } = require('./names');
const { Meter } = require('./meter');
const { Logger } = require('./logger');
const { DataLog } = require('./datalog');
const { execFile } = require('child_process');
const path = require('path');

const FES = 'de.bmw.infotainment.drivingexcitement.FES';
const PIN_PAGES = ['Engine Map', 'Burbles'];   // behind the PIN when its setting is on (pin.js)
const HIDDEN_KEEP_MS = 20000;       // off the screen: every signal read this much longer (opened again: nothing built anew)
const MHD_READ_MS = 2000;           // MHD: the shown tab's setting read again
const FRAME_MS = 32, LIVE_MS = 100, STILL_MS = 250;   // a frame while something on the page moves, with live values, and while nothing does (a press draws at once)
const LIVE_PAGES = ['xDrive', 'xDrive live', 'Data Log'];
const RPM_STALE_MS = 5000;          // the Close rpm guard: an engine speed older than this is none

/** The tabs this car gets: the picked tune's pages, Exhaust Flap always, xDrive when switched on, xDrive live with it or
 * on a car that showed it has xDrive, Data Log always. */
function pagesFor(f, xdrive, live) {
    // (the classic theme's order: the flap first)
    if (!modern()) {
        return ['Exhaust Flap'].concat(f.map ? ['Engine Map'] : [], f.cooling ? ['Max Cooling'] : [], f.burbles ? ['Burbles'] : [], f.asd ? ['Active Sound'] : [],
            f.valet ? ['Valet'] : [], xdrive ? ['xDrive'] : [], xdrive || live ? ['xDrive live'] : [], ['Data Log']);
    }
    return [].concat(f.map ? ['Engine Map'] : [], f.burbles ? ['Burbles'] : [], f.cooling ? ['Max Cooling'] : [], ['Exhaust Flap'],
        f.asd ? ['Active Sound'] : [], f.valet ? ['Valet'] : [], xdrive ? ['xDrive'] : [], xdrive || live ? ['xDrive live'] : [], ['Data Log']);
}

/** whose car the pages show: the licence asks for it by name */
const creditsSheet = () => require('./kit/sheet').cardSheet({ title: 'Credits', heading: '2021 BMW M3 (G80)', subtitle: '3D car by twr422 · CC BY 4.0',
    rows: [['Changes', 'Colour changed, BMW logo removed']],     // (all of it: NOTICE)
    note: 'sketchfab.com/3d-models/2021-bmw-m3-g80-f153f11578314facb9f03ff96b3eed7a · creativecommons.org/licenses/by/4.0' });

// where the valves are for the current state (0 = shut, 1 = open); motion.js turns them there
function targetAngle(v) {
    const s = v.confirmed !== 'UNKNOWN' ? v.confirmed : v.requested;
    if (s === 'OPEN') return 1;
    if (s === 'CLOSED') return 0;
    if (s === 'OEM') return 0.18;          // DME in control: shown slightly ajar, dimmed
    return 0.5;
}

/**
 * Started with the car (app.json "autostart", #364): everything runs at once with "Open after every start" on and the
 * flap armed. Otherwise idle, nothing watched, asked or sent, until the page is first shown or the setting is switched on.
 */
async function lazyStart(ctx) {
    const { ui, settings, log } = ctx;
    const wanted = () => settings.get('arm') === 'on' && settings.get('openAtStart') === 'on';
    const atBoot = ctx.app && String(ctx.app.startReason) === 'AUTOSTART';
    if (!atBoot || wanted() || (ui.isVisible && ui.isVisible('MAIN'))) return runEngineConfig(ctx);
    log.info('started with the car, Open after every start off: idle until opened');
    let done = false;
    const go = (why) => {
        if (done) return;
        done = true;
        log.info('starting now (' + why + ')');
        runEngineConfig(ctx).catch((e) => log.error('start: ' + (e && e.stack || e)));
    };
    if (ui.onVisible) ui.onVisible((name, on) => { if (name === 'MAIN' && on) go('opened'); });
    settings.onChange(() => { if (wanted()) go('Open after every start on'); });
}

mgu.run({ start: lazyStart });

async function runEngineConfig(ctx) {
    {
        const { ui, settings, log } = ctx;
        const controller = new Controller(ctx);
        // engine speed for Max Cooling's rpm threshold: live values only, never the demo drive
        // xDrive (experimental) also wants speed and the selector: live values only as well
        const car = new Car(ctx, ['rpm', 'speed', 'gear', 'condition', 'accel', 'temps']);
        const tune = new TuneControl(ctx, { rpm: () => { const d = car.data(); return d.demo ? null : d.rpm; } });
        const xdrive = new XDriveControl(ctx, car);
        const xlive = new XDriveLive(ctx, car);
        /* The car's signals read now: all of them on screen, and while the flap's rpm guard may have to act (Close asked
         * for, Drive mode, the wheel shortcut); else in the background the ignition's state, and what the flap and xDrive
         * need while they are switched on. The car stops sending the rest, so the app sleeps. A car that never sent the
         * ignition's state: told by the engine speed. */
        let hiddenAt = 0;
        const readNow = () => {
            const now = Date.now(), x = xdrive.enabled || settings.get('xdriveWheel') === 'learn', known = Number.isFinite(car.data().condition);
            if (shown) hiddenAt = 0; else if (!hiddenAt) hiddenAt = now;
            const on = shown || now - hiddenAt < HIDDEN_KEEP_MS;
            const guard = controller.armedSetting && auto.limit && (auto.desired === 'CLOSED' || auto.linkOn || settings.get('xdriveWheel') === 'flap');
            car.need(on || guard ? ['rpm', 'speed', 'gear', 'condition', 'accel', 'temps']
                : ['condition'].concat(controller.armedSetting || x || !known ? 'rpm' : [], x || !known ? 'speed' : [], x ? 'gear' : []));
            xlive.read(on);
        };
        const motion = new Motion();
        let page = null;                    // by name: the tune's tabs come and go with the setting; null: the first
        let drawn = 0, soon = true;         // when the last frame was, and whether something on it moves
        let shown = false;                  // the page is on screen
        let loop = null;
        let nextRead = 0;
        let panicked = false;               // Stop all is on
        const repaint = () => { drawn = 0; return loop && loop.kick ? loop.kick() : render(); };
        // the Close rpm guard's engine speed: live and fresh only, never the demo drive
        const rpm = () => {
            const d = car.data();
            if (d.demo || !Number.isFinite(d.rpm) || d.rpm < 0 || !car.lastCar || Date.now() - car.lastCar > RPM_STALE_MS) return null;
            return d.rpm;
        };
        // what the flap should do (the buttons, Drive mode, hold, the rpm guard): every command goes through the controller
        const auto = new AutoFlap({ controller, get: (k) => settings.get(k), set: (k, v) => settings.set(k, v), rpm, log, onChange: () => repaint(),
            ignitionOn: () => { const d = car.data(); return !d.demo && d.condition >= 7; },
            ignitionOff: () => { const d = car.data(); return !d.demo && d.conditionKnown !== false && d.condition < 7; },
            ready: () => !panicked });

        const repick = controller.repick.bind(controller);
        controller.repick = async () => { const state = await repick(); await auto.dmeRead(state.confirmed); return state; };

        // the four mode presses, each kicks a repaint (used by both the HMI bar and
        // the on-canvas buttons the kit draws when the app owns the screen)
        // Stop all (kit/panic.js) from any app: the flap handed back to the DME (the OEM press, as the button), and no
        // flap, tune or xDrive request goes out until it ends (the tune and xDrive have no hand-back of their own)
        const setMode = controller.setMode.bind(controller);
        controller.setMode = (mode) => (panicked && mode !== 'OEM' ? Promise.resolve(controller.state) : setMode(mode));
        if (ctx.onPanic) {
            ctx.onPanic((on) => {
                panicked = on;
                if (on && (controller.state.requested !== 'OEM' || ['OPEN', 'CLOSED'].indexOf(controller.state.confirmed) >= 0)) {
                    setMode('OEM').then(repaint).catch((e) => log.error('stop all', e));
                }
                repaint();
            });
        }
        // the cruise Cancel key held 4 s: xDrive off / back on (its setting, xDrive on, never under Stop all);
        // the BDC is read only with the ignition on and the car stationary. Or the exhaust flap (#342): Open and back,
        // read with the ignition on, driving too
        const hold = new CancelHold(ctx, {
            fire: () => (panicked ? null : xdrive.triggerToggle().then(repaint)),
            fireFlap: () => (panicked ? null : auto.toggle().then(repaint)),
            armed: () => xdrive.enabled,
            window: () => xdrive.wheelWindow(),
            flapWindow: () => { const d = car.data(); return !d.demo && d.condition >= 7; },
            quiet: () => xdrive.reading || xdrive.busy,     // one request at a time with the xDrive reads / write (#318)
        });
        xdrive.linkBusy = () => hold.polling;
        const press = (mode) => () => { if (panicked && mode !== 'OEM') return null; const p = auto.press(mode); repaint(); return p.then(repaint).catch((e) => log.error('action', e)); };
        // a tune action: repaint at once (shows "Sending…"), then again with the DME's answer
        const tuneAct = (fn) => () => { if (panicked) return null; const p = fn(); repaint(); return p.then(repaint).catch((e) => log.error('tune', e)); };
        const acts = {
            oem: press('OEM'), open: press('OPEN'), close: press('CLOSED'), drive: press('DRIVE'),
            map: (n) => tuneAct(() => tune.setMap(n)),
            cooling: (on) => tuneAct(() => tune.setCooling(on)),
            aggDown: () => { tune.stepAggression(-0.5); repaint(); },
            aggUp: () => { tune.stepAggression(0.5); repaint(); },
            burblesApply: tuneAct(() => tune.applyBurbles(false)),
            burblesOff: tuneAct(() => tune.applyBurbles(true)),
            asd: (on) => tuneAct(() => tune.setAsd(on)),
            xdriveOff: tuneAct(() => xdrive.requestOff()),
            xdriveOn: tuneAct(() => xdrive.requestOn()),
        };
        // the PIN in front of the Engine Map and Burbles tabs (setting "PIN for Engine Map and Burbles"); locked again when the app leaves the screen
        const pin = new PinLock({ get: (k) => settings.get(k), set: (k, v) => settings.set(k, v) });
        acts.pinDigit = (n) => () => { pin.digit(n); repaint(); };
        acts.peaks = () => { xlive.reset(); repaint(); };
        acts.pinBack = () => { pin.back(); repaint(); };
        acts.slot = (n) => tuneAct(() => tune.setSlot(n));
        acts.valet = (on) => tuneAct(() => tune.setValet(on));
        acts.aggSet = (n) => () => { tune.pickAggression(n); repaint(); };
        // the maps' and slots' own names, typed on the page (names.js)
        const names = new Names({ get: (k) => settings.get(k), set: (k, v) => settings.set(k, v) });
        acts.names = () => {
            const m = tune.view(), mgf = m.tuner === 'mgf';
            if (at() === 'Burbles') names.open(m.tuner, 'burb', 6, 0); else names.open(m.tuner, 'map', m.maps, mgf ? 0 : 1);
            repaint();
        };
        acts.namesPick = (i) => () => { names.pick(i); repaint(); };
        acts.namesKey = (k) => () => { names.key(k); repaint(); };
        acts.namesDone = () => { names.done(); repaint(); };
        // the Data Log: the engine unit is asked with the ignition on and while no other request of the app is out
        const isDemo = () => settings.get('demo') === 'on';
        let ticking = null;             // Data Log's timer, only while its page shows figures or a recording runs
        const data = new DataLog({
            run: (on) => {
                if (on && ticking === null) ticking = setInterval(() => data.tick(), 100);
                else if (!on && ticking !== null) { clearInterval(ticking); ticking = null; }
            },
            get: (k) => settings.get(k), set: (k, v) => settings.set(k, v), demo: isDemo, changed: () => repaint(),
            meter: new Meter({ log,
                link: () => new (require('./kit/readonly-diag').ReadOnlyDiag)(ctx.signals, log, { gapMs: 10 }).init(),
                may: () => { const d = car.data(); return !panicked && !d.demo && d.condition >= 7 && !tune.busy && !controller.view().busy && !xdrive.busy && !xdrive.reading && !hold.polling; } }),
            logger: new Logger({ dir: path.join(ctx.dataDir || '.', 'logs'), log,
                space: (cb) => execFile('df', ['-kP', ctx.dataDir || '.'], { timeout: 5000 }, (e, out) => { const m = e ? null : /\s(\d+)\s+\d+%\s/.exec(String(out).split('\n')[1] || ''); cb(m ? Number(m[1]) / 1024 : null); }) }),
        });
        acts.log = (k) => () => { data.act(k); repaint(); };
        acts.logValue = (k) => () => { data.toggle(k); repaint(); };
        if (ui.onVisible) ui.onVisible((name, on) => { if (name !== 'MAIN') return; shown = on; readNow(); if (on) tune.opened(); else { pin.lock(); names.done(); data.show(false); } });
        if (ui.isVisible && ui.isVisible('MAIN')) shown = true;
        const pages = () => pagesFor(tune.features(), xdrive.enabled, xlive.seen);
        /** the tab shown: the first until one is picked, or when the picked one went away */
        const at = () => { const l = pages(); return l.indexOf(page) < 0 ? l[0] : page; };
        const go = (p) => { if (p !== at()) names.done(); page = p; repaint(); };
        if (ctx.settingsRow) ctx.settingsRow({ label: 'Credits', value: '3D car', open: creditsSheet });

        const render = async () => {
            const now = Date.now();
            const every = soon ? FRAME_MS : LIVE_PAGES.indexOf(at()) >= 0 ? LIVE_MS : STILL_MS;
            if (now - drawn < every && now >= drawn) return every - (now - drawn);
            drawn = now;
            const v = controller.view();
            const open = auto.desired === null ? 0.5 : targetAngle(v);       // null: not known (MHD)
            v.requested = auto.desired;          // the word when there is no read-back
            v.selected = panicked ? 'OEM' : auto.selected();     // the row lit: Drive mode, or the mode pressed (Close stays lit while paused); Stop all: handed back
            v.note = auto.note();
            // the steering wheel's flap shortcut (#342): its state on this tab (learning too, when xDrive is off)
            const wv = hold.view();
            v.wheel = wv.mode === 'flap' || (wv.mode === 'learn' && !xdrive.enabled) ? wv : null;
            v.pages = pages();
            v.page = at();
            data.show(shown && v.page === 'Data Log');
            // MHD: its own menu in the cluster changes the flap and the map too, so the tab shown keeps reading its one,
            // with the ignition on
            const live = car.data();
            if (!panicked && !live.demo && live.condition >= 7 && Date.now() >= nextRead) {
                nextRead = Date.now() + MHD_READ_MS;
                const r = v.page === 'Exhaust Flap' ? controller.readMhd().then((mode) => mode && auto.observe(mode))
                    : v.page === 'Engine Map' ? tune.readMap().then((changed) => changed && repaint()) : null;
                if (r) r.catch((e) => log.error('mhd', e));
            }
            v.tune = tune.view();
            v.pin = pin.locked() && PIN_PAGES.indexOf(v.page) >= 0 ? pin.view(v.page) : null;
            v.nameList = names.list(v.tune.tuner);
            v.names = names.view();
            v.demo = isDemo();
            v.colour = settings.get('carColour');
            if (v.page === 'Max Cooling') v.temps = live.demo && !v.demo ? {} : { coolant: live.coolant, oil: live.oil };
            if (v.page === 'Data Log') v.log = data.view();
            if (v.page === 'xDrive' || v.page === 'xDrive live') {
                const r = xdrive.tick();             // DBE1 read now and then, only on this tab
                if (r) r.then(repaint).catch((e) => log.error('xdrive', e));
                v.xdrive = xdrive.view();
                v.xdrive.wheel = hold.view();
                if (v.page === 'xDrive live') v.xlive = xlive.view();
            }
            const m = motion.step(v, now, open, !modern() || settings.get('carAnim') !== false);
            v.fx = m.fx; v.angle = m.fx.angle; soon = m.soon || !!v.names || !!(v.log && v.log.rec) || (!modern() && v.page === 'Exhaust Flap');     // (the classic page's smoke)
            const t = ctx.theme();
            const UI = modern() ? MODERN : CLASSIC, cv = ctx.canvas(UI.W, UI.H) || new Canvas(UI.W, UI.H);
            UI.draw(cv, G, t, v, acts);
            await ui.image('MAIN_GFX', cv);
            return soon ? 0 : LIVE_PAGES.indexOf(v.page) >= 0 ? LIVE_MS : STILL_MS;
        };

        loop = ctx.loop('MAIN', 20, render);

        // the four modes are rows of the page, so their buttons leave the HMI bottom bar; SETTINGS stays in it
        ['BTN_OPEN', 'BTN_CLOSE', 'BTN_OEM', 'BTN_DRIVE'].forEach((b) => ctx.hideButton && ctx.hideButton(b));
        ui.onClick('BTN_OPEN', acts.open);        // kept as a fallback if the bar button shows
        ui.onClick('BTN_CLOSE', acts.close);
        ui.onClick('BTN_OEM', acts.oem);
        ui.onClick('BTN_DRIVE', acts.drive);
        ui.onClick('BTN_PAGE', () => { const l = pages(); go(l[(l.indexOf(at()) + 1) % l.length]); return null; });
        ctx.onTab((i) => { const l = pages(); if (l[i]) go(l[i]); return null; });
        // the DME is looked at again when the flap's or the tune's setting changes, or (armed) while none was found
        // yet: it may have been asleep at start-up. A theme change with the DME found sends nothing.
        const lost = () => controller.armedSetting && !(controller.ident && controller.ident.present);
        settings.onChange((key, value) => { pin.settingChanged(key, value); repaint(); });
        settings.onChange((key) => Promise.resolve(REFRESH_KEYS.indexOf(key) >= 0 || lost() ? controller.refresh() : controller.ident.platform !== controller.platform && controller.repick())
            .then(() => key === 'tuner' && tune.refresh())
            .then(() => key === 'xdrive' && xdrive.refresh())
            .then(() => auto.settingsChanged(key))
            .then(repaint).catch((e) => log.error('settings', e)));

        // the driving mode (notified on change), also while the app is not on screen: Drive mode follows it
        ctx.signals.watch(FES, '1', {
            statusFESVehicleDynamicSwitchHMI: (s) => {
                const p = auto.driveMode(s && s.actualValueModeDrivingExperience);
                if (p) p.then(repaint);
            },
        }, log).then((s) => log.info('drive mode ' + (s && s.error ? 'error: ' + s.error : 'subscribed')));
        // the Close rpm guard, also while the app is not on screen
        setInterval(() => { auto.tick().catch((e) => log.error('rpm', e)); xdrive.watchIgnition(); }, 250);

        await controller.start();        // read-only: detect DME + read state, no actuation
        await tune.start(controller.link);   // nothing at all while "Tuning software" is Off
        await xdrive.start(controller.link); // nothing at all while "xDrive (experimental)" is Off
        xlive.start();
        readNow();
        setInterval(readNow, 1000);
        // the diagnostic link often comes up after the app started (at boot): detect again then
        // (the car came up: the DME starts on its own strategy, so what is wanted - Drive mode's - goes again)
        if (controller.link) controller.link.onAvailable((on) => controller.refresh().then(() => tune.refresh())
            .then(() => xdrive.refresh()).then(() => (on ? auto.linkUp() : null)).then(repaint).catch((e) => log.error('link', e)));
        // the engine unit (armed) or the DSC (xDrive on) not found at start-up: looked for again, ignition on (rescan.js)
        setInterval(rescan({ car, dmeLost: lost, xdrive, controller, log, repaint }), RESCAN_MS);
        await render();
        // the BDC is read for the Cancel key only now: the page is up and the units identified (one diagnostic link)
        setTimeout(() => hold.start(), 3000);
        log.info('exhaust_control ready (source=' + controller.source + ', adapter=' + controller.adapter.name + ')');
    }
}

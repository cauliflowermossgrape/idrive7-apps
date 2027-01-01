'use strict';
/**
 * Ambient config - any colour on the car's ambient light, animations, and a look for each driving mode.
 *
 * Tabs in the classic theme:
 *   Colour         the colour ring (and white) for the whole car, the upper lights or the lower ones, the
 *                  brightness, and the car from above lit as the car is; Original colour gives the light back
 *   Animations     Solid, Breathing, Rainbow, Smooth fade, Colour wave, how fast, shown moving on the car picture;
 *                  Turn signal glow (that side's door lines blink green with it), Open door red (its line blinking) and
 *                  Hazard red (every light pulses red while the hazards are on), each off until switched on
 *   Driving modes  for each driving mode the car has (Sport Plus and Sport Individual once the car has sent them): Choose colour (the Colour and Animations tabs change that mode's
 *                  look until Done), the animation button stepping through them, or Original colour (BMW's); with
 *                  nothing chosen, the Colour tab's colour; welcome sweep, Sport pulse, Redline's shift flash
 *   Favourites     six saved looks: tap to put one on
 * Tabs in the modern theme (Settings > App theme, kit/runtime/design.js):
 *   Colour         ten colours one tap each, the shades between them and the brightness as sliders, for the whole car,
 *                  the upper lights or the lower ones; beside them the cabin lit as the car is (carview.js)
 *   Animations     Solid, Breathing, Rainbow, Smooth fade, Colour wave, how fast, shown moving in the cabin
 *   Driving modes  a row for each driving mode the car has (Sport Plus and Sport Individual once the car has sent them):
 *                  the same colour as always (the Colour tab's), BMW's colour, or its own (the Colour and Animations
 *                  tabs change that mode's look until Done)
 *   Favourites     six saved looks, each the cabin in its colours: tap to put one on
 * Settings > Car picture: the cabin, or the whole car from above (carplan.js), turned with a finger.
 * In the settings: the welcome sweep, Sport pulse, Redline's shift flash, and what goes over every look, off until
 * switched on: Turn signal glow (that side's door lines blink green with it), Open door red (its line blinking) and
 * Hazard red (every light pulses red while the hazards are on).
 * Everything goes to the car as it is picked. The lights are driven through the body controller (lights.js); a car
 * whose body controller does not answer keeps BMW's own colours (ambient.js), offered on the Colour tab.
 * It runs from the platform's start (app.json "autostart"): the look and the driving modes work with the app closed.
 * With IterioDev's Comfort tool writing the same lights (others.js: its own ambient colour on), it stands aside (no
 * light writes until that is off or Comfort is gone) and the Colour and Animations tabs say so in red and recommend uninstalling it.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const K = require('./kit/look');
const { modern } = require('./kit/design');
const { withAlpha } = require('./kit/canvas');
const { Diag } = require('./kit/diag');
const Car = require('./kit/car');
const { watchPower } = require('./kit/condition');
const { Ambient, SLOTS } = require('./ambient');
const { Lights } = require('./lights');
const { Control } = require('./control');
const { Others } = require('./others');
const { gateChecks, gateWhy } = require('./strobe');
// the strobe with your own light sequence and Stealth (lamps.js, presets.js, seqview.js: from Exterior Lights, PR #254)
const { Lamps, stealthWhy, playWhy } = require('./lamps');
const Presets = require('./presets');
const { drawSequencer, drawStealth } = require('./seqview');
const { Lever, Beams, leverLog, pullsOf, holdOf, HOLDS } = require('./lever');
const { SpeedWatch } = require('./speed_watch');
const { t: translate } = require('./kit/i18n');
const { legendMark } = require('./cabin');
const { drawCarView } = require('./carview');
const { drawCarPlan, MAX_PITCH, MAX_ROLL } = require('./carplan');
const { sample } = require('./lin');
const S = require('./scenes');

const W = 1600, H = 520;
const TABS = ['Colour', 'Animations', 'Driving modes', 'Favourites'];
const MODE_NAMES = { sport: 'Sport', comfort: 'Comfort', eco: 'Eco Pro', adaptive: 'Adaptive', hybrid: 'Hybrid', electric: 'Electric',
    sportPlus: 'Sport Plus', sportInd: 'Sport Individual', m1: 'M1', m2: 'M2' };
const QUICK = [['Red', [255, 0, 0]], ['Orange', [255, 100, 0]], ['Amber', [255, 170, 0]], ['Yellow', [255, 235, 0]], ['Green', [0, 255, 60]],
    ['Cyan', [0, 230, 255]], ['Blue', [0, 70, 255]], ['Violet', [120, 60, 255]], ['Pink', [255, 40, 170]], ['White', [255, 255, 255]]];
// the classic Colour tab's ring and dial; its Driving modes buttons that are on until switched off
const RING = { cx: 290, cy: 288, R: 186, r: 136 }, DIAL = { cx: 655, cy: 400, R: 54, r: 43 };
const ON_BY_DEFAULT = ['follow', 'flashAlerts'];
// the modern one's shades
const HUES = ['#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ff0000'];

const MOVE_DRAW_MS = 250;            // a moving scene's picture: at most 4 a second
const FIND_LATER_MS = 5000;          // lights known from an earlier start: read again once the first colour is out
const FAULT_RECHECK_MS = 30000;      // a light faulty at the search: read again this long after our colour is on
const HELD_FIND_MS = 5000;           // a search for the lights put off while the strobe or its tab is on: looked at again this often
const IDLE_MS = 15 * 60000;          // without the car's own state: not driven nor the app used this long = parked and left
/* The car's turn signals (Light.StatusFunctionsIndicators activeFunctionIndicateDirection, by name or number): the
 * driver's (held or tapped), the driving assistant's, and the hazards; the lock and alarm flashes are none. */
const TURN = { DAUERBLINKEN_LINKS: 'left', TIPPBLINKEN_LINKS: 'left', DAUERBLINKEN_RECHTS: 'right', TIPPBLINKEN_RECHTS: 'right',
    WARNBLINKEN_MANUELL: 'both', CRASH_BLINKEN: 'both', AUFFAHRWARNBLINKEN: 'both', WARNBLINKEN_NACH_GEFAHRENBREMSUNG: 'both',
    FAS_WARNBLINKEN_AUSPRAEGUNG_1: 'both', FAS_WARNBLINKEN_AUSPRAEGUNG_2: 'both', FAS_WARNBLINKEN_AUSPRAEGUNG_3: 'both',
    FAS_RICHTUNGSBLINKEN_LOWPRIO_LINKS: 'left', FAS_RICHTUNGSBLINKEN_MIDPRIO_LINKS: 'left', FAS_RICHTUNGSBLINKEN_HIGHPRIO_LINKS: 'left',
    FAS_RICHTUNGSBLINKEN_LOWPRIO_RECHTS: 'right', FAS_RICHTUNGSBLINKEN_MIDPRIO_RECHTS: 'right', FAS_RICHTUNGSBLINKEN_HIGHPRIO_RECHTS: 'right' };
const TURN_NO = { 1: 'both', 6: 'both', 7: 'left', 8: 'right', 9: 'left', 10: 'right', 12: 'both', 13: 'both', 16: 'both', 18: 'left', 19: 'right',
    20: 'left', 21: 'right', 22: 'left', 23: 'right', 24: 'both', 25: 'both' };
/* A name the catalog doesn't have: some head units give these names shortened (#330, a G80 on iDrive 8: "RECHTS",
 * "DAUERBLINKEN", "WARNBLINKEN", "BLINKEN"): the hazards by WARN / CRASH, the side from the stalk's own field
 * (controlIndicateDirection: TIPP_ / DAUER_BLINKEN_LINKS_EIN 1 / 3, ..._RECHTS_EIN 2 / 4, BEIDSEITIGES_BLINKEN_EIN 8),
 * else from the name; BLINKEN (BLINKEN_AUS), the lock and alarm flashes and the rest are none. */
const CONTROL_NO = { 1: 'left', 3: 'left', 2: 'right', 4: 'right', 8: 'both' };
const sideOf = (s) => (/BEIDSEITIG/.test(s) ? 'both' : /RECH/.test(s) ? 'right' : /(^|_)LINK/.test(s) ? 'left' : null);   // (BLINKEN has LINK in it)
function turnByName(v, x) {
    // (off, and the lock, alarm, announcement and reversing flashes: none)
    if (typeof x !== 'string' || /AUS$|^BLINKEN$|ANKUEND|QUITT|DWA|REVERS|UEBERFALL/.test(x)) return null;
    if (/WARN|CRASH/.test(x)) return 'both';
    const c = v && typeof v === 'object' ? v.controlIndicateDirection : undefined;
    const byStalk = typeof c === 'number' ? CONTROL_NO[c] || null : typeof c === 'string' ? sideOf(c) : null;
    return byStalk || (/BLINKEN|RECH|LINK/.test(x) ? sideOf(x) : null);
}
const turnOf = (v) => { const x = v && typeof v === 'object' ? v.activeFunctionIndicateDirection : v; return (typeof x === 'number' ? TURN_NO[x] : TURN[x]) || turnByName(v, x); };
/* The doors (DoorsWindowsRoofMirrors.CentralLockingSystemAndPanelStatus): each door's switch, open = 1 or ..._OFFEN. */
const DOOR_FIELDS = { statusDoorSwitchDRD: 'driver front', statusDoorSwitchPSD: 'passenger front', statusDoorSwitchDRDR: 'driver rear',
    statusDoorSwitchPSDR: 'passenger rear' };
const doorsOf = (v) => Object.keys(DOOR_FIELDS).filter((k) => v && (v[k] === 1 || /_OFFEN$/.test(String(v[k])))).map((k) => DOOR_FIELDS[k]);
const DAY_NIGHT = { KEINE_AENDERUNG: 0, TAG: 1, NACHT: 2, SIGNAL_UNGUELTIG: 3 };

/*
 * Police on the high beam, as it looks: each flash is one request to the car (~200 ms on its diagnostic link), the
 * held headlight changed with one more (to or from both) or two (left to right); so in a burst dark = 200 - the
 * flash, between sides 400 or 600 - the flash. LOOKS: the three double flashes (2 a side, left, both, right).
 */
const REQ_MS = 200;
const LOOKS = [['Sharp', '60'], ['Even', '100'], ['Short gap', '150']];
const ORDER_SIDES = { lbr: ['l', 'b', 'r', 'b'], lr: ['l', 'r'], lrb: ['l', 'r', 'b', 'r', 'l', 'b'] };
function policeLook(burst, on, order) {
    const ph = ORDER_SIDES[order] || ORDER_SIDES.lbr;
    const gaps = ph.map((p, i) => REQ_MS * (1 + (p !== 'b' && ph[(i + 1) % ph.length] !== 'b' ? 2 : 1)) - on);
    const lo = Math.min.apply(null, gaps), hi = Math.max.apply(null, gaps), between = lo === hi ? lo + ' ms' : lo + '-' + hi + ' ms';
    const side = burst <= 1 ? 'One flash of ' + on + ' ms a side' : burst === 2 ? 'On ' + on + ' · dark ' + (REQ_MS - on) + ' · on ' + on + ' ms a side'
        : burst + ' flashes of ' + on + ' ms a side, ' + (REQ_MS - on) + ' ms apart';
    return side + ', then ' + between + ' dark';
}

/* The Strobe page's pattern: police unless another is chosen; In turn needs more than a high beam only controller. */
function strobePattern(settings, strobe) {
    const p = settings.get('strobePattern');
    return ['both', 'alternate', 'police'].indexOf(p) < 0 || (p === 'alternate' && strobe && strobe.only) ? 'police' : p;
}

/* The strobe's options as the Strobe page has them (its buttons' settings), for its Start and the flasher lever. */
function strobeOptions(settings, strobe) {
    const cyc = (key, vals, def) => { const v = String(settings.get(key) || def); return vals.indexOf(v) >= 0 ? v : def; };
    const pattern = strobePattern(settings, strobe);
    const o = { lights: strobe && strobe.patterns && settings.get('strobeLights') === 'high' ? 'high' : 'all', pattern,
        rate: settings.get('strobeRate') || 'normal', burst: cyc('policeBurst', ['1', '2', '3', '4'], '2'),
        flashMs: cyc('strobeFlashMs', ['50', '60', '80', '100', '150'], '60'), order: cyc('policeOrder', ['lbr', 'lrb', 'lr'], 'lbr') };
    if (strobe && strobe.kind === 'fn') o.every = +cyc('strobeEvery', ['0', '250', '333', '500', '1000'], '0');
    return o;
}

async function background(bg) {
    const { settings, signals, log } = bg;
    const ambient = new Ambient({ settings, signals, log });
    ambient.inventory('finding');
    await ambient.start();
    const diag = await new Diag(signals, log).init();
    diag.quiet = true; diag.busyLog = false;
    // the lights found at an earlier start: the colour goes out at once, and the buses are read again after it
    S.setDecor(settings.get('decorWith'));
    // light reads that failed (busy or silent) READ_FAILS times in a row: the body module's write is tried first and the
    // reads are left out, as they hang it on some cars (#197, lights.js "Blind")
    const READ_FAILS = 3;
    // keepColour (no button yet, true in settings.json): breathing in two colours as one brightness write a bus, the
    // colour bytes FF ("no change"); not shown on a car yet, an FF taken as 255 would show white (lin.js brightFrame)
    const lights = new Lights({ diag, log, known: settings.get('lightsKnown'), writeFirst: (Number(settings.get('lightsReadFails')) || 0) >= READ_FAILS,
        quietDriving: settings.get('lightsQuietDriving') === true, keepColour: settings.get('keepColour') === true });
    lights.on('quietDriving', () => settings.set('lightsQuietDriving', true));
    if (lights.keepColour) log.info('lights: keepColour on: breathing in two colours sets the brightness alone (FF colour bytes)');
    const control = new Control({ settings, lights, ambient, log });
    ambient.allowed = () => !control._away && !lights.held;
    const syncLight = () => lights.block(ambient.lightBlocked);
    ambient.on('change', syncLight);
    syncLight();
    control.start();
    // with the lights answering, the driving modes' looks replace BMW's colours by mode (ambient.js)
    lights.on('change', () => ambient.inventory(lights.state));
    lights.on('found', (l) => settings.set('lightsKnown', l));
    // lights that did not answer: asked again every 2 min while the car is in use (parked and left: the car sleeps)
    let retry;
    const again = () => {
        clearTimeout(retry);
        retry = setTimeout(() => { if (control._away) again(); else find(); }, 120000);
    };
    const counted = (l) => {
        const n = Number(settings.get('lightsReadFails')) || 0;
        if (l.length && !lights.blind && !lights.readFail) { if (n) settings.set('lightsReadFails', 0); }
        else if (!l.length && lights.readFail && !control._away) {
            settings.set('lightsReadFails', n + 1);
            if (n + 1 >= READ_FAILS && !lights.writeFirst) { lights.writeFirst = true; log.info('lights: the reads failed ' + (n + 1) + ' times: the write is tried first from now'); }
        }
        clearTimeout(retry);
        if (!l.length || lights.retryProbe) again();
        return l;
    };
    // not while the strobe or its tab has the body controller: a search in the middle of a run took the strobe's answer
    // and ended it (#347); looked at again until they are done
    let waiting = null;
    const find = () => {
        if (!lights.held) return search();
        if (!waiting) waiting = setTimeout(() => { waiting = null; find(); }, HELD_FIND_MS);
        return null;
    };
    const search = () => control._away ? again() : lights.find().then(counted, (e) => { log.warn('lights: ' + e); again(); });
    setTimeout(find, lights.lights.length ? FIND_LATER_MS : 0);
    // a light read as faulty at the search may only have been off (IterioDev's Comfort 0.6.5: an M8's footwells read
    // "faulty" with the car off and clean later): read once more FAULT_RECHECK_MS after our colour is on, once a start
    let faultCheck = null;
    lights.on('change', () => {
        if (faultCheck || lights.state !== 'ours' || !lights.lights.some((l) => l.fault)) return;
        faultCheck = setTimeout(() => {
            log.info('lights: ' + lights.lights.filter((l) => l.fault).map((l) => l.name).join(', ') + ' reported a fault at the search: read again, the lights on');
            find();
        }, FAULT_RECHECK_MS);
    });
    signals.watch('de.bmw.infotainment.vehicle.Vehicle', '1', {
        statusDayNightChangeOver: (v) => {
            const x = v && typeof v === 'object' ? v.dayNightChangeOver : v, c = typeof x === 'string' ? DAY_NIGHT[x] : x;
            if (c === 1 || c === 2) control.night(c === 2);
        },
    }, log).catch((e) => log.warn('day / night: ' + (e && e.message || e)));
    // the car locked and left (parked, standby: nobody in it) gives the lights back and nothing is written, so the car
    // can sleep; living, ignition, driving: ours again. A car that has not said its state: not driven and the app not
    // used for IDLE_MS counts as left
    let stateSeen = false, activeT = Date.now(), carState, headUnitOff = false;
    // away: the car locked and left, or the head unit off (nobody using it, going to sleep) with the ignition off: the
    // lights given back while the diagnostic link still sends (its sleep guard holds everything a minute later)
    const awayNow = () => control.away((carState !== undefined && carState <= 3) || (headUnitOff && !(carState >= 7)));
    watchPower(signals, log, (on) => { headUnitOff = !on; log.info('head unit ' + (on ? 'on' : 'off: the lights given back')); awayNow(); });
    const active = () => { activeT = Date.now(); if (!stateSeen && control._away) control.away(false); };
    // the state from either of the car's two copies (some cars send only the one without a CRC); without one, the
    // partial networks it keeps awake, numbered the same (KOM_PARKEN... = 1-3, no communication = parked)
    const conditionFrom = (v) => {
        const n = Car.conditionOf(v && v.statusConditionVehicle);
        if (n !== undefined) return n;
        const p = v && v.controlBasePartialNetworks;
        if (p === 0 || p === 'KEINE_KOMMUNIKATION') return 1;
        return Car.conditionOf(typeof p === 'string' ? p.replace(/^KOM_/, '') : p);
    };
    const sources = new Set();
    const onCondition = (field) => (v) => {
        const n = conditionFrom(v);
        if (n === undefined) return;
        if (!sources.has(field)) { sources.add(field); log.info('vehicle state: from ' + field + ' (' + n + ')'); }
        stateSeen = true;
        carState = n;
        awayNow();
    };
    signals.watch('de.bmw.infrastructure.VehicleCondition', '1', {
        VehicleCondition: onCondition('VehicleCondition'),
        vehicleConditionNoCrc: onCondition('vehicleConditionNoCrc'),
    }, log).catch((e) => log.warn('vehicle state: ' + (e && e.message || e)));
    // the speed: a car driven is in use, a car whose lights take no writes while driving is learned by it (lights.js),
    // and the strobe's checks go by it
    const car = new SpeedWatch({ signals, log, wanted: () => true, onSpeed: (kmh) => { if (kmh > 1 && kmh < 400) active(); } });
    lights.speed = () => car.speed();
    car.look();
    setInterval(() => {
        if (stateSeen || control._away || Date.now() - activeT <= IDLE_MS) return;
        log.info('vehicle state: none from the car, not driven or used for ' + IDLE_MS / 60000 + ' min: parked');
        control.away(true);
    }, 30000);
    // the turn signals: that side's door lines blink green; an open door: its line red (settings turnGlow, doorRed, both off
    // until switched on)
    // each value the car sends logged once (#330: why a glow doesn't come on), with the settings that show it
    const turnSeen = [], leverSays = leverLog(log);
    const lightFields = { StatusFunctionsIndicators: (v) => {
        const raw = v && typeof v === 'object' ? [v.controlIndicateDirection, v.activeFunctionIndicateDirection] : v, side = turnOf(v);
        if (turnSeen.length < 16 && turnSeen.indexOf(String(raw)) < 0) {
            turnSeen.push(String(raw));
            log.info('turn signals: the car sends ' + JSON.stringify(raw) + ' -> ' + (side || 'none')
                + ' (Turn signal glow ' + (settings.get('turnGlow') === true ? 'on' : 'off') + ', Hazard red ' + (settings.get('hazardRed') === true ? 'on' : 'off') + ')');
        }
        control.turn(side);
    } };
    const lightWatch = signals.watch('de.bmw.body.Light', '1', lightFields, log);
    lightWatch.then((r) => { if (r && r.error) log.warn('turn signals: ' + r.error); }, (e) => log.warn('turn signals: ' + (e && e.message || e)));
    signals.watch('de.bmw.body.DoorsWindowsRoofMirrors', '1', { CentralLockingSystemAndPanelStatus: (v) => control.doors(doorsOf(v)) }, log)
        .catch((e) => log.warn('doors: ' + (e && e.message || e)));
    settings.onChange((key) => {
        if (key === 'nightDim' || key === 'dayOff') control.night(null);
        if (key === 'decorWith') { S.setDecor(settings.get('decorWith')); lights.redraw(); }
        if (key === 'follow') control.apply();
        if (key === 'turnGlow' || key === 'doorRed' || key === 'hazardRed' || key === 'drive' || key === 'blinkBoth' || key === 'footwellDoor' || key === 'footwellCar') control.signals();
        if (key === 'doorCar') control.carDoorSetting();
    });
    const others = new Others({ log }).start();
    // IterioDev's Comfort tool writes the same lights while its own ambient colour is on: then ours stand aside (no
    // writes, so the two don't fight and the lights don't jump), and carry on once it is off or gone. Comfort running
    // for the Seats app alone (its ambient off) leaves the lights to us (others.js).
    const besideComfort = () => {
        lights.hold('comfort', others.comfort);
        if (others.comfort) log.warn('lights: IterioDev\'s Comfort tool has its ambient on, Ambient config stands aside until it is off or gone');
    };
    others.on('change', besideComfort);
    besideComfort();
    // the high beam strobe and the light show (strobe.js): only for use on private property, behind its setting,
    // with someone in the car; the light show also with the car standing still (speed_watch.js, checked again on every
    // step: it stops when the car moves off); why not, or null
    const checks = () => gateChecks({ setting: settings.get('strobe') === true, stealth: settings.get('stealth') === true, away: control._away,
        moving: car.moving() });
    // Stop all (kit/panic.js) from any app: nothing new starts until it ends
    let panicked = false;
    const gate = (what) => (panicked ? 'Stopped by Stop all' : gateWhy(checks(), what));
    // the high beam's channels learned on a headlight unit, kept in the data folder
    const fs = require('fs'), path = require('path');
    const chFile = bg.dataDir ? path.join(bg.dataDir, 'strobe_channels.json') : null;
    let channels = null;
    try { channels = chFile ? JSON.parse(fs.readFileSync(chFile, 'utf8')) : null; } catch (e) { channels = null; }
    // while the strobe runs, the ambient lights stop writing (the gateway takes one request at a time: theirs in
    // between got the strobe's refused)
    const strobe = new Lamps({ diag, log, allowed: gate, driving: () => carState === 10, channels, hold: (on) => lights.hold('strobe', on) });
    strobe.on('learned', (c) => { try { if (chFile) fs.writeFileSync(chFile, JSON.stringify(c)); } catch (e) { log.warn('strobe: ' + e); } });
    // the headlight units for Stealth (reads only), only with its setting on
    let finding = false, findAgain = null, findTries = 0;
    const findStrobe = async () => {
        if (finding || settings.get('strobe') !== true) return;
        finding = true;
        clearTimeout(findAgain); findAgain = null;
        try {
            if (!strobe.kind) await strobe.find();
            // no answer at the head unit's start is not "none": looked for again, 1, 2, 4 ... min apart, six times (#347: an
            // XM's body controller missed the one search, and the strobe did nothing until the next start)
            if (strobe.kind) findTries = 0;
            else if (strobe.unanswered && findTries < 6) {
                log.info('strobe: the body controller did not answer, looked for again in ' + Math.pow(2, findTries) + ' min');
                findAgain = setTimeout(() => { if (!control._away) findStrobe(); }, Math.pow(2, findTries++) * 60000);
            }
            if (settings.get('strobe') === true && settings.get('stealth') === true && !strobe.headKind) await strobe.findHeads();
        } catch (e) { log.warn('strobe: ' + e); }
        finally { finding = false; }
    };
    findStrobe();
    // the flasher lever (lever.js): three quick pulls while parked (also while driving with strobeLeverDriving, for
    // private property) start the strobe as the Strobe page has it, while its Lever start is on (off until switched on),
    // and the lever held while it flashes stops it; the light status read only from then on, 10 times a second (a quick pull
    // is shorter than a slower read)
    const lever = new Lever({ pulls: settings.get('strobeLeverPulls'), hold: settings.get('strobeLeverHold') });
    let leverWatch = null, leverRun = false;
    const beams = new Beams();
    // one reading of the lever: on, off or not known, at each flasher read and each main beam message
    const leverRead = (on) => {
        const t = Date.now();
        if (beams.took) lever.count = 0;
        // while the lights flash the signal follows them: the lever held stops it (however it was started;
        // stopping needs no checks), and their flashes are no pulls, then or just after
        if (strobe.running) {
            leverRun = true;
            if (lever.flashing(on, t)) { log.info('strobe: stopped with the flasher lever held'); strobe.stop(); }
            return;
        }
        if (leverRun) {
            // what the lever's reads showed while it flashed: tells a hold the strobe broke off from none (#317)
            const seen = lever.flashSeen();
            if (seen) log.info('strobe: flasher lever while it flashed: on in ' + Math.round(seen.on * 100) + '% of ' + seen.reads
                + ' reads, longest on ' + (seen.onMax / 1000).toFixed(1) + ' s, hold needed ' + (seen.hold / 1000).toFixed(1) + ' s');
            leverRun = false; lever.flashEnd(t);
        }
        const from = lever.onAt, set = lever.beam(on, t);
        if (on === false && from !== null) leverSays.pull(t - from, set ? lever.pulls : lever.count, lever.pulls);
        if (!set) return;
        // (while driving only with its setting, for private property)
        const parkedOk = car.moving() === false || settings.get('strobeLeverDriving') === true;
        if (settings.get('strobeLever') !== true) return;
        const why = !strobe.kind ? 'no lamp control found' : gate('strobe') || (parkedOk ? null : 'driving');
        if (why) { leverSays.refused(why); if (!strobe.kind) findStrobe(); return; }
        lever.cool(t);
        log.info('strobe: started with the flasher lever');
        strobe.start(strobeOptions(settings, strobe)).catch((e) => log.warn('strobe: ' + e));
    };
    const watchLever = () => {
        if (leverWatch || settings.get('strobeLever') !== true) return;
        leverWatch = Promise.resolve(signals.watch('de.bmw.infotainment.vehicle.Vehicle2', '1', {
            statusLightStatus: (v) => {
                const raw = v && v.statusMainBeam_headlightFlasher;
                leverSays.value('flasher', raw);
                leverRead(beams.flasher(raw));
            },
        }, log, { pollMs: 100 })).catch((e) => { leverWatch = null; log.warn('flasher lever: ' + (e && e.message || e)); });
        // the main beam too, on the light watch's own proxy (one watch per interface)
        lightWatch.then((r) => r && r.proxy && signals.on(r.proxy, 'LampExterior2', (v) => {
            const raw = v && v.controlFunctionMainBeam;
            leverSays.value('main beam', raw);
            leverRead(beams.main(raw));
        }, log)).catch((e) => log.warn('flasher lever: main beam: ' + (e && e.message || e)));
    };
    watchLever();
    settings.onChange((key) => {
        if (key === 'strobe') { if (settings.get('strobe') === true) findStrobe(); else strobe.stop(); }
        if (key === 'stealth') { if (settings.get('stealth') === true) findStrobe(); else if (strobe.running === 'stealth') strobe.stop(); }
        if (key === 'strobeLever') watchLever();
        if (key === 'strobeLeverPulls') lever.pulls = pullsOf(settings.get('strobeLeverPulls'));
        if (key === 'strobeLeverHold') lever.hold = holdOf(settings.get('strobeLeverHold'));
    });
    // Stop all: the strobe or light show stops (its own stop gives the lamps back) and the ambient lights hold their
    // writes, as for the Strobe tab, until it ends
    if (bg.onPanic) {
        bg.onPanic((on) => {
            panicked = on;
            if (on) { strobe.stop(); lights.hold('panic', true).catch((e) => log.warn('ambient: hold: ' + e)); } else lights.hold('panic', false);
        });
    }
    // (the car locked and left mid-flash: the gate says no at the next step and the strobe stops)
    return { ambient, lights, control, active, others, strobe, checks, lookAgain: () => lights.find({ force: true }).then(counted) };
}

const nearest = (rgb) => {
    const sat = (Math.max.apply(null, rgb) - Math.min.apply(null, rgb)) / Math.max(1, Math.max.apply(null, rgb));
    if (sat < 0.25) return 'White';
    const h = S.hueOf(rgb);
    let best = QUICK[0], d = 999;
    QUICK.forEach((q) => { if (q[0] === 'White') return; const e = Math.abs(((S.hueOf(q[1]) - h + 540) % 360) - 180); if (e < d) { d = e; best = q; } });
    return best[0];
};
const textOn = (rgb) => (rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11 > 150 ? '#101010' : '#ffffff');

mgu.run({
    background,
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const { ambient, lights, control, active, others, strobe, checks, lookAgain } = ctx.background || await background(ctx);
        // the Strobe tab only with its experimental setting on
        // and Sequencer with it; Stealth only with its own setting as well
        const tabs = () => TABS.concat(settings.get('strobe') === true ? ['Strobe', 'Sequencer'].concat(settings.get('stealth') === true ? ['Stealth'] : []) : []);
        // editing: null (the driver's own look) or a driving mode whose look the Colour and Animations tabs change
        let page = 0, part = 'all', dirty = true, editing = null;
        const T0 = Date.now();

        const look = () => (editing ? control.modeLook(editing) || control.look() : control.look());
        const setLook = (patch) => (editing ? control.setModeLook(editing, Object.assign(look(), patch)) : control.setLook(patch));
        const isOn = () => (editing ? !!control.modeLook(editing) : control.on());
        const done = () => { editing = null; page = 2; return redraw(); };
        // what the picture shows: a driving mode being changed as it will look, else the lights as the car shows them
        const pictureOf = (l, lk) => (editing ? (x) => S.lightAt(lk, x, Date.now() - T0) : l);
        const partColour = (l) => (part === 'lower' ? l.lower : l.upper);
        const shown = () => (lights.lights.length ? lights.lights : sample());
        const rhd = () => settings.get('drive') === 'rhd';
        // (a tap: the app in use - the car is not left, also for a car that does not say so)
        const redraw = () => { dirty = true; if (active) active(); return render(); };

        const setRgb = (rgb) => {
            const l = look(), b = partColour(l).bright;
            const c = { rgb: rgb.slice(), bright: b || 80 };
            if (part !== 'lower') l.upper = c;
            if (part !== 'upper') l.lower = Object.assign({}, c, part === 'all' ? {} : { bright: l.lower.bright });
            setLook({ upper: l.upper, lower: l.lower });
            return redraw();
        };
        const setBright = (b) => {
            const l = look(), v = Math.max(5, Math.min(100, Math.round(b)));
            if (part !== 'lower') l.upper.bright = v;
            if (part !== 'upper') l.lower.bright = v;
            setLook({ upper: l.upper, lower: l.lower });
            return redraw();
        };
        const stepHue = (d) => { const c = partColour(look()); return setRgb(S.hsv(S.stepHue(S.hueOf(c.rgb), d), 1, 1)); };

        // another ambient app's service writing the same lights: says so in place of the status, wrapped to width w
        const COMFORT_WARNING = 'IterioDev\'s Comfort tool has its ambient colour on and changes the same lights, so Ambient config ' +
            'has stopped changing them. Turn its colour and its drive-mode colours off in IterioDev\'s Ambient Light app (the seats ' +
            'keep working), or uninstall Comfort in the Store (Installed, Head-unit tools, Comfort).';
        // in red, so it is seen: nothing on these tabs reaches the lights while Comfort runs
        function warnOthers(cv, t, x, y, w) {
            const head = cv.textWidth(translate('Another ambient app is running'), 22, { font: 'bold', literal: true }) <= w
                ? 'Another ambient app is running' : 'Another ambient app';
            cv.text(head, x, y, 22, t.crit, { font: 'bold' });
            const lines = [];
            // translated whole before wrapping, so a localized build wraps its own sentence
            translate(COMFORT_WARNING).split(' ').forEach((word) => {
                const last = lines.length - 1, joined = last >= 0 ? lines[last] + ' ' + word : word;
                if (last >= 0 && cv.textWidth(joined, 18, { literal: true }) <= w) lines[last] = joined; else lines.push(word);
            });
            lines.forEach((line, i) => cv.text(line, x, y + 30 + i * 24, 18, t.crit, { literal: true }));
        }
        function status(cv, t, x, y) {
            if (others.comfort) return warnOthers(cv, t, x, y, 1560 - x);
            const n = lights.lights.length;
            const s = lights.state === 'finding' ? 'Looking for the car\'s lights...'
                : lights.state === 'none' ? 'The car\'s lights did not answer'
                    : lights.state === 'car' ? 'Original colour (as set in BMW\'s menu)'
                        : lights.blind ? 'On in the car: one colour on all lights' : 'On in the car: ' + n + ' lights';
            cv.text(s, x, y, 20, lights.state === 'none' ? t.warn : t.dim);
            if (lights.error && lights.state !== 'none') cv.text(lights.error, x, y + 26, 18, t.warn);
        }
        // the car picture: the lights as the car shows them (the car's own colour: grey)
        const carNow = (l) => (lights.scene ? lights.at(l) : null);

        /* ---- the modern theme's pages (the classic ones: below) ----
           the two pages that change the look: what to choose at the left, the cabin at the right ---- */
        const CAB = { x: 700, y: 44, w: 878 };              // the cabin's picture (its height: carview.js RATIO)
        // the whole car, the rear lights too, and how a finger has turned it: leaned back (pitch), rolled about its length
        const PLAN = { x: 800, y: 60, w: 678, h: 380 }, turned = { pitch: 0, roll: 0 };
        const planOn = () => settings.get('carPicture') === 'car';
        const cabin = (cv, t, colourOf) => (planOn() ? drawCarPlan(cv, t, PLAN, shown(), colourOf, Object.assign({ rhd: rhd() }, turned))
            : drawCarView(cv, t, CAB, shown(), colourOf, { rhd: rhd() }));
        let hold = null;                                    // the finger on the car: where it went down, how the car stood
        function planTouch(phase, x, y) {
            if (phase === 1) {
                hold = planOn() && page <= 1 && x >= PLAN.x && x < PLAN.x + PLAN.w && y >= PLAN.y && y < PLAN.y + PLAN.h ? { x, y, at: 0, r: turned.roll, p: turned.pitch } : null;
                return !!hold;
            }
            if (!hold) return false;
            turned.roll = G.clamp(hold.r + (x - hold.x) * 0.25, -MAX_ROLL, MAX_ROLL);
            turned.pitch = G.clamp(hold.p + (y - hold.y) * 0.25, 0, MAX_PITCH);
            if (phase === 3 || Date.now() - hold.at > 60) { hold.at = Date.now(); redraw(); }
            if (phase === 3) hold = null;
            return true;
        }
        const COL = { x: 40, w: 600 };                      // the column of choices
        const SWATCHES = QUICK;

        // a finger on a slider: the light follows it while it moves, sent at most every DRAG_MS and once more where it lets go
        const DRAG_MS = 120;
        let drag = null;                                    // { what: 'hue' | 'bright', f, at, timer }
        const dragApply = () => {
            if (!drag) return null;
            drag.at = Date.now(); clearTimeout(drag.timer); drag.timer = null;
            return drag.what === 'hue' ? setRgb(S.hsv(S.snapHue(drag.f * 359.9), 1, 1)) : setBright(drag.f * 100);
        };
        function dragTo(what, f, phase) {
            if (phase === 1 || !drag) drag = { what, f, at: 0, timer: null };
            drag.f = f;
            if (phase === 3) { dragApply(); drag = null; return; }
            const wait = drag.at + DRAG_MS - Date.now();
            if (wait <= 0) dragApply(); else if (!drag.timer) drag.timer = setTimeout(dragApply, wait);
        }

        function head(cv, t, title) {
            const x = COL.x;
            if (!editing) return cv.text(title, x, 84, 28, t.text, { font: 'bold' });
            cv.text(MODE_NAMES[editing], x, 84, 28, t.text, { font: 'bold' });
            return G.button(cv, t, x + COL.w - 150, 54, 150, 44, 'Done', done, { primary: true, key: 'done' });
        }
        // the lights the car reports as faulty, by name: not each of them is in the cabin's picture (the rear's are not)
        function faulty(cv, t, x, y) {
            const bad = lights.lights.filter((q) => q.fault).map((q) => translate(q.name)), more = bad.length - 3;
            if (bad.length) K.text(cv, K.fill('{n} faulty', { n: bad.slice(0, 3).join(', ') + (more > 0 ? ' +' + more : '') }), x, y, 19, t.warn, { lit: true, max: 620 });
        }
        // under the cabin: what is on, and what stands in its way
        function foot(cv, t, l) {
            const x = CAB.x + 60, y = 500;
            if (others.comfort) { cv.fillRect(CAB.x + 20, 348, 850, 164, withAlpha('#07090d', 0.86)); return warnOthers(cv, t, x, 380, 1560 - x); }
            const up = nearest(l.upper.rgb), lo = nearest(l.lower.rgb), at = (v) => ' ' + v.bright + '%';
            if (editing || lights.state === 'ours') {
                let a = x;
                const n = lights.lights.length;
                if (!editing) {
                    const s = lights.error || (lights.blind ? 'One colour on all lights' : K.fill('{n} lights', { n })), w = cv.text(s, x, y - 34, 19, lights.error ? t.warn : t.dim, { max: 760 });
                    if (lights.error) faulty(cv, t, x, y - 62); else faulty(cv, t, x + w + 24, y - 34);
                }
                const dot = (rgb, s) => { cv.circle(a + 9, y - 8, 9, rgb); a += 28; a += cv.text(s, a, y, 22, t.text) + 34; };
                dot(l.upper.rgb, 'Upper: ' + translate(up) + at(l.upper)); dot(l.lower.rgb, 'Lower: ' + translate(lo) + at(l.lower));
                if (l.kind !== 'solid') cv.text(S.NAMES[l.kind], a, y, 22, t.dim);
                return null;
            }
            faulty(cv, t, x, y - 34);
            return status(cv, t, x, y);
        }

        function drawColour(cv, t) {
            const l = look(), c = partColour(l), sel = nearest(c.rgb), x = COL.x;
            cabin(cv, t, pictureOf(carNow, l));
            head(cv, t, 'Colour');
            if (lights.state === 'none' && !editing) return drawBmwColours(cv, t);
            G.segment(cv, t, x, 106, COL.w, 46, [['all', 'Whole car'], ['upper', 'Upper lights'], ['lower', 'Lower lights']]
                .map(([k, n]) => ({ label: n, on: part === k, key: 'part-' + k, run: () => { part = k; return redraw(); } })));
            // the colours most pick, one tap each
            const on = editing ? isOn() : control.on();
            SWATCHES.forEach(([name, rgb], i) => {
                const cx = x + 60 + (i % 5) * 120, cy = 194 + Math.floor(i / 5) * 78, is = on && sel === name;
                if (is) { K.glow(cv, cx, cy, 74, S.hex(rgb), 0.55); cv.arc(cx, cy, 33, 36, 0, 360, '#ffffff'); }
                cv.circle(cx, cy, 27, rgb);
                cv.target(cx - 54, cy - 37, 108, 74, () => setRgb(rgb), name === 'White' ? 'white' : 'c-' + name, 0, 'line');
            });
            const h = S.hueOf(c.rgb), pure = S.hex(S.hsv(h, 1, 1));
            G.slider(cv, t, x, 322, COL.w, { label: 'Shade', value: h / 360, ramp: HUES, color: pure, key: 'h',
                less: () => stepHue(-15), more: () => stepHue(15), set: (f, phase) => dragTo('hue', f, phase) });
            G.slider(cv, t, x, 418, COL.w, { label: 'Brightness', text: c.bright + '%', value: c.bright / 100, color: sel === 'White' ? '#ffffff' : pure, key: 'b',
                less: () => setBright(c.bright - 10), more: () => setBright(c.bright + 10), set: (f, phase) => dragTo('bright', f, phase) });
            if (editing) return foot(cv, t, l);
            const by = 58, bw = 190;
            G.button(cv, t, x + COL.w - 2 * bw - 14, by, bw, 42, 'BMW\'s colour', () => { control.carColour(); return redraw(); }, { primary: !control.on(), key: 'car' });
            G.button(cv, t, x + COL.w - bw, by, bw, 42, 'Save favourite', () => { control.saveFav(); return redraw(); }, { key: 'save' });
            // one colour on all lights (the reads failed once, maybe with the ignition off): read again by hand (#347)
            if (lights.blind && !others.comfort && lights.state !== 'finding') G.button(cv, t, 1400, 466, 160, 44, 'Look again', () => { lookAgain().catch((e) => log.warn('lights: ' + e)); return redraw(); }, { key: 'again-blind' });
            return foot(cv, t, l);
        }

        // the body controller did not answer: BMW's own colours, as BMW's menu has them
        function drawBmwColours(cv, t) {
            const x = COL.x;
            cv.text('The car\'s lights did not answer. BMW\'s own colours:', x, 128, 20, t.dim);
            const now = ambient.slot();
            for (let i = 0; i < SLOTS; i++) {
                const n = i + 1;
                G.button(cv, t, x + (i % 4) * 152, 156 + Math.floor(i / 4) * 78, 140, 60, String(n), () => { ambient.setSlot(n); return redraw(); },
                    { primary: n === now, busy: !ambient.available, key: 'slot-' + n });
            }
            G.button(cv, t, x, 440, 220, 52, 'Look again', () => { lookAgain().catch((e) => log.warn('lights: ' + e)); return redraw(); }, { key: 'again' });
            if (others.comfort) foot(cv, t, look());
        }

        const KIND_SAYS = { solid: 'A steady colour', breathing: 'Slowly brighter and dimmer', rainbow: 'Every colour in turn',
            fade: 'Upper colour to lower and back', wave: 'Rolling from side to side' };
        function drawAnimations(cv, t) {
            const l = look(), x = COL.x;
            // the picture shows the animation picked even before the car has answered
            cabin(cv, t, pictureOf((q) => (lights.scene ? lights.at(q) : control.on() ? S.lightAt(l, q, Date.now() - T0) : null), l));
            head(cv, t, 'Animation');
            if (!editing) G.button(cv, t, x + COL.w - 190, 58, 190, 42, 'BMW\'s colour', () => { control.carColour(); return redraw(); }, { primary: !control.on(), key: 'car2' });
            // (over the cabin's dark roof)
            if (!others.comfort && lights.state === 'ours' && S.moves(lights.scene)) cv.text(lights.rate.toFixed(0) + ' writes a second, ' + lights.fps.toFixed(1) + ' frames a second', 1560, 82, 18, t.dim, { align: 'right' });
            const at = isOn() ? S.KINDS.indexOf(l.kind) : -1;
            K.rows(cv, S.KINDS.map((k) => ({ k: 'k-' + k, a: S.NAMES[k], b: KIND_SAYS[k], run: () => { setLook({ kind: k }); return redraw(); } })),
                x, 106, COL.w, 300, { pos: Math.max(0, at), show: at < 0 ? 0 : 1, s: 0 });
            cv.text('Speed', x + 2, 466, 22, t.dim);
            G.segment(cv, t, x + 110, 436, COL.w - 110, 46, [[1, 'Slow'], [2, 'Normal'], [3, 'Fast']]
                .map(([v, n]) => ({ label: n, busy: l.kind === 'solid', run: () => { setLook({ speed: v }); return redraw(); }, on: (l.speed || 2) === v, key: 'sp-' + v })));
            foot(cv, t, l);
        }

        /* a row for each driving mode: its colour; pressed, the Colour and Animations pages change it until Done */
        function drawModes(cv, t) {
            const cur = control.modeKey(), rows = ambient.modes(), on = settings.get('follow') !== false;
            const tw = cv.text('Colour by driving mode', 40, 84, 28, t.text, { font: 'bold' });
            cv.text('Same as always: the Colour tab\'s colour', 40 + tw + 28, 83, 20, t.dim);
            G.segment(cv, t, 1240, 54, 320, 46, [[true, 'On'], [false, 'Off']].map(([v, n]) => ({ label: n, on: on === v, key: 'tog-follow-' + n, run: () => { settings.set('follow', v); return redraw(); } })));
            const y0 = 116, step = Math.min(74, Math.floor(390 / Math.max(1, rows.length)));
            rows.forEach((m, i) => {
                const y = y0 + i * step, cy = y + step / 2, ml = control.modeLook(m), orig = control.modeOriginal(m), is = m === cur && on;
                if (is) G.picked(cv, t, 40, y + 2, 1520, step - 4);
                else if (i) K.hair(cv, 60, y, 1480, 0.17);
                const name = m === 'sportPlus' && ambient.settings && ambient.settings.get('carKind') === 'hybrid' ? 'Sport Plus / XtraBoost' : MODE_NAMES[m];
                const a = on ? 1 : 0.45, z = step > 60 ? 28 : 24, base = cy + z * 0.36;
                cv.text(name, 72, base, z, K.white(a), { font: 'bold' });
                const sub = m === 'sportPlus' || m === 'sportInd', lever = m === 'm1' || m === 'm2', kind = ml ? ml.kind : 'solid';
                if (ml) {
                    cv.circle(445, cy, 15, ml.upper.rgb); cv.circle(471, cy, 15, ml.lower.rgb);
                    cv.text(nearest(ml.upper.rgb) + ((!on || !cv.own) && kind !== 'solid' ? ' · ' + translate(S.NAMES[kind]) : ''), 502, base, z - 3, K.white(a));
                } else {        // what shows with nothing chosen
                    cv.text(orig ? 'BMW\'s original colour' : sub ? 'Sport\'s colour' : lever ? 'The driving mode\'s colour' : 'The Colour tab\'s colour', 430, cy + 7, 20, K.white(a * 0.6));
                }
                if (!on) return;
                const bh = Math.min(lever ? 40 : 48, step - 8), n = ml ? 2 : orig ? 1 : 0;
                // its animation, the next one each tap
                G.button(cv, t, 650, cy - bh / 2, 136, bh, S.NAMES[kind], () => { control.setModeLook(m, Object.assign(ml || control.look(), { kind: S.KINDS[(S.KINDS.indexOf(kind) + 1) % S.KINDS.length] })); return redraw(); },
                    { primary: kind !== 'solid', key: m + '-anim' });
                G.segment(cv, t, 796, cy - bh / 2, 762, bh, [
                    { label: sub ? 'As Sport' : lever ? 'The driving mode\'s colour' : 'Same as always', key: m + '-same', run: () => { control.setModeLook(m, null); return redraw(); } },
                    { label: 'BMW\'s colour', key: m + '-orig', run: () => { control.setModeLook(m, 'original'); return redraw(); } },
                    { label: 'Own colour', key: m + '-any', run: () => { editing = m; page = 0; return redraw(); } },
                ].map((q, j) => Object.assign(q, { on: j === n })));
            });
        }

        function drawFavs(cv, t) {
            const favs = control.favs(), mine = JSON.stringify(look()), w = 492, h = 222;
            for (let i = 0; i < 6; i++) {
                const x = 40 + (i % 3) * 514, y = 52 + Math.floor(i / 3) * 232, f = favs[i], on = f && control.on() && JSON.stringify(f) === mine;
                K.tile(cv, x, y, w, h);
                if (!f) {
                    G.glyph(cv, 'plus', x + w / 2, y + 88, 16, t.dim);
                    cv.text('Save the look on now', x + w / 2, y + 142, 22, t.dim, { align: 'center' });
                    cv.target(x, y, w, h, () => { control.saveFav(); return redraw(); }, 'fav-' + i, 0, 'line');
                    continue;
                }
                cv.clip(x + 2, y + 1, w - 2, 168);
                drawCarView(cv, t, { x: x - 8, y: y - 58, w: w + 16 }, shown(), (q) => S.lightAt(Object.assign({}, f, { kind: 'solid' }), q, 0), { rhd: rhd(), small: true });
                cv.noclip();
                if (on) G.picked(cv, t, x, y + 170, w, 50);
                cv.text(nearest(f.upper.rgb) + (nearest(f.lower.rgb) !== nearest(f.upper.rgb) ? ' / ' + translate(nearest(f.lower.rgb)) : ''), x + 20, y + 204, 24, t.text, { font: 'bold' });
                cv.text((f.kind !== 'solid' ? translate(S.NAMES[f.kind]) + '  ' : '') + f.upper.bright + (f.lower.bright !== f.upper.bright ? ' / ' + f.lower.bright : '') + '%', x + 350, y + 204, 20, t.dim, { align: 'right' });
                cv.target(x, y, w, 168, () => { control.useFav(i); return redraw(); }, 'fav-' + i, 0, 'line');
                G.button(cv, t, x + w - 128, y + 176, 118, 40, 'Delete', () => { control.dropFav(i); return redraw(); }, { key: 'del-' + i, confirm: true });
            }
        }

        /* ---- the classic theme's pages (design.js): the colour ring, the car as a line drawing, the modes' buttons ---- */
        const classic = (() => {
            // the car's picture on the Colour and Animations tabs, and how a finger has turned it (carplan.js): leaned back
            // (pitch) and turned about its length (roll), the nose always up
            const CAR_BOX = [{ x: 790, y: 92, w: 330, h: 404 }, { x: 700, y: 92, w: 420, h: 404 }];
            const carView = { pitch: 0, roll: 0 };
            const carAt = (x, y) => page <= 1 && x >= CAR_BOX[page].x && x < CAR_BOX[page].x + CAR_BOX[page].w && y >= CAR_BOX[page].y && y < CAR_BOX[page].y + CAR_BOX[page].h;

            function drawColour(cv, t) {
                const l = look(), c = partColour(l), sel = nearest(c.rgb);
                G.panel(cv, t, 24, 44, 736, 468, editing ? 'Colour for ' + MODE_NAMES[editing] : 'Colour');
                cv.arc(RING.cx, RING.cy, RING.r, RING.R, 0, 360, '#ff0000', { ramp: ['#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ff0000'], rampFrom: 0, rampTo: 360 });
                const h = S.hueOf(c.rgb), a = (90 - h) * Math.PI / 180, rm = (RING.R + RING.r) / 2;
                const kx = RING.cx + Math.cos(a) * rm, ky = RING.cy - Math.sin(a) * rm;
                cv.arc(kx, ky, 0, 22, 0, 360, '#ffffff'); cv.arc(kx, ky, 0, 16, 0, 360, S.hsv(h, 1, 1));
                const shownRgb = c.rgb.map((x) => Math.round(x * (0.35 + 0.65 * c.bright / 100)));
                cv.arc(RING.cx, RING.cy, 0, RING.r - 18, 0, 360, shownRgb);
                cv.text(nearest(c.rgb), RING.cx, RING.cy + 4, 38, textOn(shownRgb), { align: 'center', font: 'bold' });
                cv.text(part === 'all' ? 'Whole car' : part === 'upper' ? 'Upper lights' : 'Lower lights', RING.cx, RING.cy + 40, 20, textOn(shownRgb), { align: 'center' });
                G.button(cv, t, 44, 446, 56, 48, '<', () => stepHue(-15), { key: 'h-' });
                G.button(cv, t, 480, 446, 56, 48, '>', () => stepHue(15), { key: 'h+' });

                cv.text('Colouring', 566, 92, 20, t.dim);
                [['all', 'Whole car'], ['upper', 'Upper lights'], ['lower', 'Lower lights']].forEach(([k, n], i) => {
                    G.button(cv, t, 566, 104 + i * 56, 176, 46, n, () => { part = k; return redraw(); }, { primary: part === k, key: 'part-' + k });
                });
                // the ring has every colour at its fullest: white is its own button
                G.button(cv, t, 566, 272, 176, 46, 'White', () => setRgb([255, 255, 255]), { primary: isOn() && sel === 'White', key: 'white' });
                cv.arc(DIAL.cx, DIAL.cy, DIAL.r, DIAL.R, -135, 135, withAlpha('#ffffff', 0.12), { round: true });
                cv.arc(DIAL.cx, DIAL.cy, DIAL.r, DIAL.R, -135, -135 + 270 * c.bright / 100, S.hsv(h, 1, 1), { round: true });
                cv.text(c.bright + '%', DIAL.cx, DIAL.cy + 6, 28, t.text, { align: 'center', font: 'bold' });
                cv.text('Brightness', DIAL.cx, DIAL.cy + 32, 15, t.dim, { align: 'center' });
                G.button(cv, t, 580, 464, 64, 44, '-', () => setBright(c.bright - 10), { key: 'b-' });
                G.button(cv, t, 666, 464, 64, 44, '+', () => setBright(c.bright + 10), { key: 'b+' });

                G.panel(cv, t, 776, 44, 800, 468, editing ? MODE_NAMES[editing] + ' will look' : 'In the car');
                if (lights.state === 'none' && !editing) return drawBmwColours(cv, t);
                drawCarPlan(cv, t, CAR_BOX[0], shown(), pictureOf(carNow, l), Object.assign({ rhd: rhd() }, carView));
                const x = 1150;
                legend(cv, t, x, l, true);
                if (editing) return editBar(cv, t, x);
                G.button(cv, t, x, 210, 268, 48, 'Original colour', () => { control.carColour(); return redraw(); }, { primary: !control.on(), key: 'car' });
                G.button(cv, t, x, 270, 268, 48, 'Save favourite', () => { control.saveFav(); return redraw(); }, { key: 'save' });
                status(cv, t, x, 352);
                // one colour on all lights (the reads failed once, maybe with the ignition off): read again by hand (#347)
                if (lights.blind && !others.comfort && lights.state !== 'finding') G.button(cv, t, x, 392, 268, 48, 'Look again', () => { lookAgain().catch((e) => log.warn('lights: ' + e)); return redraw(); }, { key: 'again-blind' });
            }

            // the key to the car's picture: each part's mark, its colour (and brightness), where its lights are
            function legend(cv, t, x, l, bright) {
                [['upper', 'Upper', l.upper, 'Dash and door lines'], ['lower', 'Lower', l.lower, 'Footwells, door pockets and handles']].forEach(([k, n, v, where], i) => {
                    const y = 100 + i * 46;
                    legendMark(cv, k, x, y + 12, v.rgb);
                    cv.text(n + ': ' + nearest(v.rgb) + (bright ? ', ' + v.bright + '%' : ''), x + 40, y + 19, 20, t.text);
                    cv.text(where, x + 40, y + 37, 15, t.dim);
                });
            }
            // changing a driving mode's look: which mode, and Done back to the Driving modes tab
            function editBar(cv, t, x) {
                cv.text('Changing ' + MODE_NAMES[editing] + '\'s look', x, 222, 22, t.text, { font: 'bold' });
                cv.text('It shows whenever ' + MODE_NAMES[editing] + ' is on.', x, 250, 18, t.dim);
                G.button(cv, t, x, 280, 268, 48, 'Done', done, { primary: true, key: 'done' });
            }

            // the body controller did not answer: BMW's own colours, as BMW's menu has them
            function drawBmwColours(cv, t) {
                cv.text('Any colour needs the body module, which did not answer.', 796, 136, 20, t.warn);
                cv.text('BMW\'s own colours meanwhile:', 796, 164, 20, t.dim);
                const now = ambient.slot();
                for (let i = 0; i < SLOTS; i++) {
                    const n = i + 1;
                    G.button(cv, t, 796 + (i % 4) * 132, 186 + Math.floor(i / 4) * 62, 120, 50, String(n), () => { ambient.setSlot(n); return redraw(); },
                        { primary: n === now, busy: !ambient.available, key: 'slot-' + n });
                }
                G.button(cv, t, 796, 386, 0, 48, 'Look again', () => { lookAgain().catch((e) => log.warn('lights: ' + e)); return redraw(); }, { key: 'again' });
                if (others.comfort) warnOthers(cv, t, 1346, 136, 214);
            }

            function drawAnimations(cv, t) {
                const l = look();
                G.panel(cv, t, 24, 44, 640, 468, editing ? 'Animation for ' + MODE_NAMES[editing] : 'Animation');
                const kinds = [['solid', 'No animation, a steady colour'], ['breathing', 'Slowly brighter and dimmer'], ['rainbow', 'Every colour in turn'],
                    ['fade', 'Upper colour to lower colour and back'], ['wave', 'Colour rolling from side to side']];
                kinds.forEach(([k, d], i) => {
                    const y = 92 + i * 66, on = isOn() && l.kind === k;
                    G.button(cv, t, 44, y, 220, 50, S.NAMES[k], () => { setLook({ kind: k }); return redraw(); }, { primary: on, key: 'k-' + k });
                    cv.text(d, 284, y + 32, 20, on ? t.text : t.dim);
                });
                cv.text('Speed', 44, 470, 20, t.dim);
                G.segment(cv, t, 120, 440, 436, 48, [[1, 'Slow'], [2, 'Normal'], [3, 'Fast']]
                    .map(([v, n]) => ({ label: n, run: () => { setLook({ speed: v }); return redraw(); }, on: (l.speed || 2) === v, key: 'sp-' + v })));

                G.panel(cv, t, 678, 44, 898, 468, editing ? MODE_NAMES[editing] + ' will look' : 'In the car');
                // the picture shows the animation picked even before the car has answered
                const preview = (x) => (lights.scene ? lights.at(x) : control.on() ? S.lightAt(l, x, Date.now() - T0) : null);
                drawCarPlan(cv, t, CAR_BOX[1], shown(), pictureOf(preview, l), Object.assign({ rhd: rhd() }, carView));
                const x = 1150;
                legend(cv, t, x, l, false);
                cv.text('Colours: on the Colour tab', x, 214, 18, t.dim);
                if (editing) return editBar(cv, t, x);
                G.button(cv, t, x, 240, 0, 48, 'Original colour', () => { control.carColour(); return redraw(); }, { primary: !control.on(), key: 'car2' });
                status(cv, t, x, 330);
                // over every look, off until switched on: the turn signal's green glow, an open door's red, the hazards' red
                // pulse. Under the other ambient app's warning (4 lines, to y 440) all three side by side, a little lower
                const togs = others.comfort ? [[x, 460, 128, 40, 'Turn glow'], [x + 136, 460, 128, 40, 'Door red'], [x + 272, 460, 128, 40, 'Hazard red']]
                    : [[x, 400, 400, 48], [x, 456, 194, 48], [x + 206, 456, 194, 48]];
                [['turnGlow', 'Turn signal glow'], ['doorRed', 'Open door red'], ['hazardRed', 'Hazard red']].forEach(([k, n], i) => {
                    const [bx, by, bw, bh, short] = togs[i];
                    n = short || n;
                    G.button(cv, t, bx, by, bw, bh, n, () => { settings.set(k, settings.get(k) !== true); return redraw(); }, { primary: settings.get(k) === true, key: 'tog-' + k });
                });
                if (!others.comfort && lights.state === 'ours' && S.moves(lights.scene)) cv.text(lights.rate.toFixed(0) + ' writes a second, ' + lights.fps.toFixed(1) + ' frames a second', x, 390, 18, t.dim);
            }

            function drawModes(cv, t) {
                G.panel(cv, t, 24, 44, 1552, 468, 'By driving mode');
                const mine = control.look();
                const cur = control.modeKey();           // the row in use
                const rows = ambient.modes(), step = rows.length <= 4 ? 72 : Math.floor(316 / rows.length);
                const bh = Math.min(48, step - 4), dy = Math.round((48 - bh) / 2);      // (more than six rows: lower ones)
                rows.forEach((m, i) => {
                    const y = 92 + i * step, ml = control.modeLook(m);
                    if (m === cur) cv.roundRect(40, y - (step < 72 ? 1 : 6), 1520, step < 72 ? step - 2 : 62, 10, withAlpha(t.accent, 0.14));
                    const name = m === 'sportPlus' && ambient.settings && ambient.settings.get('carKind') === 'hybrid' ? 'Sport Plus / XtraBoost' : MODE_NAMES[m];
                    cv.text(name, 60, y + 34 - dy, name.length > 18 ? 22 : 28, t.text, { font: 'bold' });
                    const orig = control.modeOriginal(m), sub = m === 'sportPlus' || m === 'sportInd';
                    if (ml) { cv.roundRect(320, y + 6 - (dy ? 3 : 0), 38, Math.min(38, bh - 6), 9, ml.upper.rgb); cv.text(nearest(ml.upper.rgb) + (ml.kind !== 'solid' ? ', ' + S.NAMES[ml.kind] : ''), 374, y + 33 - dy, 22, t.text); }
                    else cv.text(orig ? 'BMW\'s original colour' : sub ? 'Sport\'s colour' : m === 'm1' || m === 'm2' ? 'The driving mode\'s colour' : 'The Colour tab\'s colour', 320, y + 33 - dy, 22, t.dim);
                    // any colour: the Colour and Animations tabs change this mode's look
                    G.button(cv, t, 760, y + 1, 250, bh, 'Choose colour', () => { editing = m; page = 0; return redraw(); }, { primary: !!ml, key: m + '-any' });
                    // the animation, one tap each: Solid, Breathing, Rainbow, Smooth fade, Colour wave
                    const kind = ml ? ml.kind : 'solid', next = S.KINDS[(S.KINDS.indexOf(kind) + 1) % S.KINDS.length];
                    G.button(cv, t, 1026, y + 1, 250, bh, S.NAMES[kind], () => { control.setModeLook(m, Object.assign(ml || mine, { kind: next })); return redraw(); },
                        { primary: !!ml && kind !== 'solid', key: m + '-anim' });
                    // Original colour: BMW's colour in this mode; tapped again, the Colour tab's colour back
                    G.button(cv, t, 1292, y + 1, 250, bh, 'Original colour', () => { control.setModeLook(m, orig ? null : 'original'); return redraw(); },
                        { primary: orig, key: m + '-orig' });
                });
                const subRows = rows.filter((m) => m === 'sportPlus' || m === 'sportInd').map((m) => MODE_NAMES[m]).join(' and ');
                cv.text('Nothing chosen: the Colour tab\'s colour' + (subRows ? ' (' + subRows + ': Sport\'s)' : '') + '. Tap Original colour again to undo it.', 60, step < 72 ? 422 : 412, 18, t.dim);
                const tog = (key, label, x) => x + 16 + G.button(cv, t, x, 440, 0, 48, label, () => { settings.set(key, !settings.get(key)); return redraw(); },
                    { primary: ON_BY_DEFAULT.indexOf(key) >= 0 ? settings.get(key) !== false : !!settings.get(key), key: 'tog-' + key });
                let x = 60;
                x = tog('follow', settings.get('follow') !== false ? 'Following driving mode' : 'Not following', x);
                x = tog('welcome', 'Welcome sweep at start', x);
                x = tog('sportPulse', 'Sport pulse', x);
                tog('flashAlerts', 'Redline shift flash', x);
            }

            function drawFavs(cv, t) {
                G.panel(cv, t, 24, 44, 1552, 468, 'Favourites');
                const favs = control.favs(), mine = JSON.stringify(look());
                for (let i = 0; i < 6; i++) {
                    const x = 44 + (i % 3) * 512, y = 92 + Math.floor(i / 3) * 206, f = favs[i];
                    const on = f && control.on() && JSON.stringify(f) === mine;
                    cv.roundRect(x, y, 492, 190, 16, on ? withAlpha(t.accent, 0.22) : withAlpha('#ffffff', 0.06));
                    if (!f) {
                        cv.text('Empty', x + 246, y + 86, 26, t.dim, { align: 'center', font: 'bold' });
                        cv.text('Tap to save the look on now', x + 246, y + 118, 20, t.dim, { align: 'center' });
                        if (cv.target) cv.target(x, y, 492, 190, () => { control.saveFav(); return redraw(); }, 'fav-' + i);
                        continue;
                    }
                    cv.roundRect(x + 24, y + 24, 120, 66, 14, f.upper.rgb);
                    cv.roundRect(x + 24, y + 98, 120, 66, 14, f.lower.rgb);
                    cv.text(nearest(f.upper.rgb) + (nearest(f.lower.rgb) !== nearest(f.upper.rgb) ? ' / ' + nearest(f.lower.rgb) : ''), x + 166, y + 60, 26, t.text, { font: 'bold' });
                    cv.text(S.NAMES[f.kind] + ', ' + f.upper.bright + '%', x + 166, y + 94, 20, t.dim);
                    if (cv.target) cv.target(x, y, 340, 190, () => { control.useFav(i); return redraw(); }, 'fav-' + i);
                    G.button(cv, t, x + 360, y + 130, 116, 44, 'Delete', () => { control.dropFav(i); return redraw(); }, { key: 'del-' + i, confirm: true });
                }
            }

            // the colour ring and the brightness dial under a finger (Colour tab): 'ring' or 'dial', else null
            const ringAt = (x, y) => { const dx = x - RING.cx, dy = y - RING.cy, d = Math.sqrt(dx * dx + dy * dy); return d >= RING.r - 12 && d <= RING.R + 12; };
            const dialAt = (x, y) => {
                const ex = x - DIAL.cx, ey = y - DIAL.cy, e = Math.sqrt(ex * ex + ey * ey), a = Math.atan2(ex, -ey) * 180 / Math.PI;
                return e >= DIAL.r - 14 && e <= DIAL.R + 14 && a >= -140 && a <= 140;
            };
            const hueAt = (x, y) => S.snapHue((Math.atan2(x - RING.cx, -(y - RING.cy)) * 180 / Math.PI + 360) % 360);
            const brightAt = (x, y) => (Math.max(-135, Math.min(135, Math.atan2(x - DIAL.cx, -(y - DIAL.cy)) * 180 / Math.PI)) + 135) / 270 * 100;
            // a finger on the ring or the dial: the colour or the brightness follows it while it moves, sent to the lights at
            // most every DRAG_MS and once more where it lets go (a tap: there at once)
            const DRAG_MS = 120;
            let drag = null;                                    // { what: 'ring' | 'dial' | 'car', at, x, y, timer }
            const dragApply = () => {
                if (!drag) return null;
                drag.at = Date.now(); clearTimeout(drag.timer); drag.timer = null;
                if (drag.what === 'car') {
                    // a finger across turns the car about its length, up and down leans it back; it stays as left
                    carView.roll = Math.max(-MAX_ROLL, Math.min(MAX_ROLL, drag.r0 + (drag.x - drag.x0) * 0.25));
                    carView.pitch = Math.max(0, Math.min(MAX_PITCH, drag.p0 + (drag.y - drag.y0) * 0.25));
                    return redraw();
                }
                return drag.what === 'ring' ? setRgb(S.hsv(hueAt(drag.x, drag.y), 1, 1)) : setBright(brightAt(drag.x, drag.y));
            };
            function touch(phase, x, y) {
                if (phase === 1) {
                    drag = null;
                    // the car's picture, where it shows (not over the body module's colour buttons)
                    if (carAt(x, y) && (page === 1 || lights.state !== 'none' || editing)) {
                        drag = { what: 'car', at: 0, x, y, x0: x, y0: y, r0: carView.roll, p0: carView.pitch, timer: null };
                        return true;
                    }
                    if (page !== 0) return false;
                    const what = ringAt(x, y) ? 'ring' : dialAt(x, y) ? 'dial' : null;
                    if (!what) return false;
                    drag = { what, at: 0, x, y, timer: null };
                    dragApply();
                    return true;
                }
                if (!drag) return false;
                drag.x = x; drag.y = y;
                if (phase === 3) { dragApply(); drag = null; return true; }
                const wait = drag.at + DRAG_MS - Date.now();
                if (wait <= 0) dragApply(); else if (!drag.timer) drag.timer = setTimeout(dragApply, wait);
                return true;
            }

            return { drawColour, drawAnimations, drawModes, drawFavs, touch };
        })();

        /*
         * Strobe (only for use on private property): the high beams flashed through the headlight units or the body
         * controller (strobe.js), both together or left and right in turn, fast / normal / slow, at most 30 s a press;
         * Learn high beam finds a headlight's high beam channels; and the light show, 15 s. Only with the setting on and someone in the car;
         * a press arms, a second starts; Stop, the setting off or the car locked and left stops it and gives the lamps back.
         */
        function drawStrobe(cv, t) {
            G.panel(cv, t, 24, 44, 736, 468, 'Strobe');
            const kindText = !strobe ? 'Not available' : strobe.kind ? 'Lamps: ' + strobe.kindName
                + (strobe.head ? (strobe.high ? ' · high beam channel ' + strobe.high.map((c) => c.ch).join(', ') : ' · high beam not learned yet') : '')
                : strobe.unverified || 'Looking for the headlights\' lamp control...';
            cv.text(kindText, 44, 112, 18, t.dim);
            // (three checks in the room two had: 26 px apart, the warning and the note under them)
            // (a high beam only controller has no light show: not its check either)
            const shown = strobe && strobe.only ? null : 'show';
            checks().filter((c) => !c[3] || c[3] === shown).forEach(([label, ok, why], i) => {
                const y = 140 + i * 26;
                cv.arc(52, y - 6, 0, 7, 0, 360, ok ? '#2fd27a' : t.crit);
                cv.text(label + (!ok && why ? ' · ' + why : ''), 70, y, 20, ok ? t.text : t.dim);
            });
            cv.text('Only for use on private property.', 44, 222, 20, t.warn, { font: 'bold' });
            // three quick pulls of the flasher lever while parked start it, the lever held stops it (lever.js), only while this is on
            const lever = settings.get('strobeLever') === true;
            G.button(cv, t, 520, 190, 220, 42, lever ? 'Lever start: On' : 'Lever start: Off', () => { settings.set('strobeLever', !lever); return redraw(); },
                { primary: lever, key: 'strobe-lever', busy: !strobe });
            if (strobe && strobe.note) cv.text(strobe.note, 44, 248, 18, strobe.noteType === 'warn' ? t.warn : t.dim);
            const pat = strobePattern(settings, strobe);
            const rate = settings.get('strobeRate') || 'normal';
            // the headlight units can flash every front light; the body controller only the high beams
            const lights = strobe && strobe.patterns && settings.get('strobeLights') === 'high' ? 'high' : 'all';
            // police on the high beam (light functions with the headlight units): its tuning in place of Lights
            const policeTune = strobe && strobe.kind === 'fn' && strobe.mask && pat === 'police';
            const cyc = (key, vals, def) => { const v = String(settings.get(key) || def); return vals.indexOf(v) >= 0 ? v : def; };
            const burst = cyc('policeBurst', ['1', '2', '3', '4'], '2'), flashMs = cyc('strobeFlashMs', ['50', '60', '80', '100', '150'], '60');
            const order = cyc('policeOrder', ['lbr', 'lrb', 'lr'], 'lbr');
            const next = (vals, v) => vals[(vals.indexOf(v) + 1) % vals.length];
            if (policeTune) {
                // what the three values give, in ms (policeLook): the line says it as it is now
                cv.text(policeLook(+burst, +flashMs, order), 44, 274, 18, t.dim);
                const ORDER_NAMES = { lrb: 'L R Both', lr: 'L R', lbr: 'L Both R' };
                [['policeBurst', burst + (burst === '1' ? ' flash' : ' flashes'), ['1', '2', '3', '4'], burst],
                    ['strobeFlashMs', flashMs + ' ms', ['50', '60', '80', '100', '150'], flashMs],
                    ['policeOrder', ORDER_NAMES[order], ['lbr', 'lrb', 'lr'], order]].forEach(([key, label, vals, v], i) => {
                    G.button(cv, t, 44 + i * 120, 284, 112, 42, label, () => { settings.set(key, next(vals, v)); return redraw(); }, { key: 'tune-' + key });
                });
                // the three double flashes (2 a side, left, both, right): only the flash's length differs
                LOOKS.forEach(([name, ms], i) => {
                    const mine = burst === '2' && order === 'lbr' && flashMs === ms;
                    G.button(cv, t, 416 + i * 110, 284, 104, 42, name, () => {
                        settings.set('policeBurst', '2'); settings.set('policeOrder', 'lbr'); settings.set('strobeFlashMs', ms); return redraw();
                    }, { primary: mine, key: 'look-' + ms });
                });
            } else if (strobe && strobe.patterns) {
                // (a high beam only controller has nothing to choose)
                if (!strobe.only) {
                    cv.text('Lights', 44, 274, 18, t.dim);
                    [['all', 'All lights'], ['high', 'High beam']].forEach(([k, n], i) => {
                        G.button(cv, t, 44 + i * 236, 284, 224, 42, n, () => { settings.set('strobeLights', k); return redraw(); }, { primary: lights === k, key: 'lights-' + k });
                    });
                }
                // the body controller's flashes take their length for every pattern, not only police (issue #157)
                if (strobe.kind === 'fn') {
                    cv.text('How long each flash is lit', 520, 274, 18, t.dim);
                    G.button(cv, t, 520, 284, 220, 42, flashMs + ' ms', () => { settings.set('strobeFlashMs', next(['50', '60', '80', '100', '150'], flashMs)); return redraw(); }, { key: 'tune-strobeFlashMs' });
                }
            }
            if (strobe && strobe.head) {
                // which channels are the high beam, seen while it is switched on with the stalk
                const learning = strobe.running === 'learn';
                G.button(cv, t, 520, 284, 220, 42, learning ? 'Stop' : 'Learn high beam', () => {
                    if (learning) strobe.stop(); else strobe.learn().catch((e) => log.warn('strobe: ' + e));
                    return redraw();
                }, { primary: learning, key: 'strobe-learn', busy: !learning && !!strobe.running });
            }
            cv.text('Pattern', 44, 346, 18, t.dim);
            // police: one headlight, then the other, the fastest there is (headlight units only)
            const pats = [['police', 'Police'], ['both', 'Strobe'], ['alternate', 'In turn']].filter(([k]) => (k !== 'police' || (strobe && strobe.patterns)) && !(k === 'alternate' && strobe && strobe.only));
            pats.forEach(([k, n], i) => {
                G.button(cv, t, 44 + i * 150, 356, 140, 42, n, () => { settings.set('strobePattern', k); return redraw(); }, { primary: pat === k, key: 'pat-' + k });
            });
            // the body controller's timed flashes: how often, as flashes a second (Max: as fast as the head unit passes them)
            const timed = strobe && strobe.kind === 'fn';
            const every = cyc('strobeEvery', ['0', '250', '333', '500', '1000'], '0');
            if (timed) {
                cv.text('Flashes a second (Max: about 5, as fast as the car takes them)', 44, 418, 18, t.dim);
                [['0', 'Max'], ['250', '4'], ['333', '3'], ['500', '2'], ['1000', '1']].forEach(([k, n], i) => {
                    G.button(cv, t, 44 + i * 94, 428, 86, 48, n, () => { settings.set('strobeEvery', k); return redraw(); }, { primary: every === k, key: 'every-' + k });
                });
            } else {
                cv.text('Speed', 44, 418, 18, t.dim);
                [['fast', 'Fast'], ['normal', 'Normal'], ['slow', 'Slow']].forEach(([k, n], i) => {
                    G.button(cv, t, 44 + i * 150, 428, 140, 48, n, () => { settings.set('strobeRate', k); return redraw(); }, { primary: rate === k, key: 'rate-' + k });
                });
            }
            // how many quick pulls of the flasher lever start it (issue #304), and how Lever start works
            const pulls = pullsOf(settings.get('strobeLeverPulls'));
            // and how long the stalk held stops it (#317): 2 s, or 0.5 / 1 s (tap to change)
            const holdMs = holdOf(settings.get('strobeLeverHold')), holdS = holdMs / 1000 + ' s';
            cv.text('Lever: start / stop', 520, 346, 18, t.dim);
            G.button(cv, t, 520, 356, 106, 42, pulls + ' flashes', () => { settings.set('strobeLeverPulls', String(pulls >= 5 ? 2 : pulls + 1)); return redraw(); },
                { key: 'strobe-pulls', busy: !lever });
            G.button(cv, t, 634, 356, 106, 42, 'Hold ' + holdS, () => { settings.set('strobeLeverHold', String(HOLDS[(HOLDS.indexOf(holdMs) + 1) % HOLDS.length])); return redraw(); },
                { key: 'strobe-hold', busy: !lever });
            cv.text('Lever start: flash the high beam ' + pulls + ' times quickly while parked to start it. Hold the stalk on ' + holdS + ' to stop it.', 44, 502, 16, t.dim);
            const on = strobe && strobe.running === 'strobe';
            G.button(cv, t, 520, 428, 220, 48, on ? 'Stop' : 'Start strobe', () => {
                if (on) strobe.stop(); else strobe.start(strobeOptions(settings, strobe)).catch((e) => log.warn('strobe: ' + e));
                return redraw();
            }, { primary: on, key: 'strobe-go', confirm: !on, busy: !strobe || !strobe.kind || (!!strobe.running && strobe.running !== 'strobe') });

            G.panel(cv, t, 776, 44, 800, 468, 'Light show');
            (strobe && strobe.only ? ['Not with this car\'s body controller.']
                : strobe && strobe.kind === 'fn' ? ['Every outside light flashes in turn for 15 s: high beam,', 'cornering, fog, indicators, brake, reverse and more.']
                : strobe && strobe.head ? ['The headlights flash fully on and dark, left and right in', 'turn, for 15 s.']
                : ['Every lamp output flashes for 15 s, run by the body controller', 'itself (BDC_G11 and BDC_G05).']).forEach((l, i) => cv.text(l, 796, 112 + i * 26, 18, t.dim));
            cv.text('Only for use on private property.', 796, 190, 20, t.warn, { font: 'bold' });
            ['Flashing headlights on public roads is illegal and dangerous', 'to other drivers.'].forEach((l, i) => cv.text(l, 796, 220 + i * 26, 18, t.text));
            if (paused) {
                cv.text('Ambient animation paused while this tab is open.', 796, 300, 20, t.warn, { font: 'bold' });
                cv.text('They carry on when you leave the Strobe tab.', 796, 326, 18, t.dim);
            }
            const srate = settings.get('showRate') === 'fast' ? 'fast' : 'normal';
            cv.text('Speed', 796, 414, 18, t.dim);
            [['fast', 'Fast'], ['normal', 'Normal']].forEach(([k, n], i) => {
                G.button(cv, t, 796 + i * 150, 426, 140, 48, n, () => { settings.set('showRate', k); return redraw(); }, { primary: srate === k, key: 'srate-' + k });
            });
            const showing = strobe && strobe.running === 'show';
            G.button(cv, t, 1336, 426, 220, 48, showing ? 'Stop' : 'Start show', () => {
                if (showing) strobe.stop(); else strobe.show({ rate: srate }).catch((e) => log.warn('light show: ' + e));
                return redraw();
            }, { primary: showing, key: 'show-go', confirm: !showing, busy: !strobe || !strobe.kind || !!strobe.only || (!!strobe.running && strobe.running !== 'show') });
        }

        /*
         * Sequencer (with the Strobe setting): six sequences of 16 beats on the body controller's light functions, kept
         * in presets.json; the preview steps through the chosen one on screen, Play runs it on the car (parked, 30 s).
         */
        const presetsFile = ctx.dataDir ? require('path').join(ctx.dataDir, 'presets.json') : null;
        const presets = presetsFile ? Presets.load(presetsFile) : Presets.DEFAULTS.map((d) => Presets.clean(null, d));
        let slot = 0;
        const savePresets = () => { if (presetsFile) Presets.save(presetsFile, presets); };
        function drawSeq(cv, t) {
            const p = presets[slot], playing = !!strobe && strobe.running === 'sequence';
            const beat = playing ? strobe.beat : Math.floor((Date.now() - T0) / p.beatMs) % Presets.BEATS;
            drawSequencer(cv, t, {
                presets, slot, preset: p, beat, playing, lit: Presets.lit(p, beat),
                blocked: !strobe ? 'not available' : playWhy(strobe) || (strobe.running && !playing ? 'the ' + strobe.running + ' is running' : null) || gateWhy(checks(), 'sequence'),
                note: strobe && strobe.note, noteType: strobe && strobe.noteType,
                pick: (i) => { slot = i; return redraw(); },
                toggle: (b, fn) => { Presets.toggle(p, b, fn); savePresets(); return redraw(); },
                play: () => { strobe.play(p.beats, { beatMs: p.beatMs, loops: 10 }).catch((e) => log.warn('sequence: ' + e)); return redraw(); },
                stop: () => { strobe.stop(); return redraw(); },
                effectName: (Presets.EFFECTS.find((e) => e[1] === p.name) || [])[1],
                effect: () => { const E = Presets.EFFECTS, k = E.findIndex((e) => e[1] === p.name); Presets.fill(p, E[(k + 1) % E.length][0]); savePresets(); return redraw(); },
                beatLen: () => { const v = [200, 250, 300, 400, 500]; p.beatMs = v[(v.indexOf(p.beatMs) + 1) % v.length]; savePresets(); return redraw(); },
            });
        }
        // Stealth (its own setting, private property only): the headlight units dark while parked, for the minutes set
        let stealthT0 = 0;
        function drawStealthTab(cv, t) {
            const on = !!strobe && strobe.running === 'stealth', mins = ['1', '5', '10'].indexOf(String(settings.get('stealthMin'))) >= 0 ? +settings.get('stealthMin') : 5;
            drawStealth(cv, t, {
                on, minutes: mins, leftMs: mins * 60000 - (Date.now() - stealthT0),
                why: !strobe ? 'not available' : stealthWhy(strobe), headName: strobe && strobe.headKind ? strobe.headKind.toUpperCase() : '',
                blocked: !strobe ? null : (strobe.running && !on ? 'the ' + strobe.running + ' is running' : null) || gateWhy(checks(), 'stealth'),
                note: strobe && strobe.note, noteType: strobe && strobe.noteType,
                start: () => { stealthT0 = Date.now(); strobe.stealth({ ms: mins * 60000 }).catch((e) => log.warn('stealth: ' + e)); return redraw(); },
                stop: () => { strobe.stop(); return redraw(); },
                cycleMinutes: () => { settings.set('stealthMin', String({ 1: 5, 5: 10, 10: 1 }[mins])); return redraw(); },
            });
        }

        async function render() {
            const t = ctx.theme(), cv = G.page(ctx.canvas(W, H), t);
            if (page >= tabs().length) page = 0;
            const P = modern() ? { drawColour, drawAnimations, drawModes, drawFavs } : classic;
            [P.drawColour, P.drawAnimations, P.drawModes, P.drawFavs, drawStrobe, drawSeq, drawStealthTab][page](cv, t);
            G.frame(cv, t, tabs(), page, []);
            dirty = false;
            await ui.image('MAIN_GFX', cv);
        }
        /*
         * The Strobe tab on screen: moving ambient lights stop writing (their animation's requests to the body controller
         * in between got the strobe's diagnostic session refused, issue #157), and carry on once the tab is left: another
         * tab, the screen gone (the loop stops ticking) or the Strobe setting off. A still colour goes on: it is only renewed
         * every 40 s, a run holds it by itself, and paused it ran out after 60 s, BMW's own colour in its place (#347).
         */
        let paused = false, strobeSeen = 0;
        const PAUSE_KEY = 'strobe-tab', SEEN_MS = 1500;
        const animating = () => !!((lights.scene && S.moves(lights.scene)) || (lights._overs && lights._overs.size));
        const pauseCheck = () => {
            // (and the Sequencer and Stealth tabs: the same body controller and headlights)
            const want = page >= 4 && tabs().length > 4 && Date.now() - strobeSeen < SEEN_MS && (paused || animating());
            if (want && !paused) {
                paused = true;
                log.info('ambient: animation paused for the Strobe tab');
                lights.hold(PAUSE_KEY, true).catch((e) => log.warn('ambient: hold: ' + e));
                dirty = true;
            } else if (!want && paused) {
                paused = false;
                log.info('ambient: the Strobe tab left, the lights carry on');
                lights.hold(PAUSE_KEY, false);
                dirty = true;
            }
        };
        setInterval(pauseCheck, 250);
        // moving lights redraw MOVE_DRAW_MS apart (the lights' writes share the app's one thread), the rest when something
        // changes
        let movedAt = 0;
        const tick = () => {
            if (page >= 4) { strobeSeen = Date.now(); pauseCheck(); }
            const moving = (lights.scene && S.moves(lights.scene)) || (page === 1 && control.on() && S.moves(look()));
            const due = moving && page <= 1 && Date.now() - movedAt >= MOVE_DRAW_MS;
            if (due) movedAt = Date.now();
            // (the Strobe tab: its checks follow the car, so it draws on each tick)
            return dirty || due || page >= 4 ? render() : null;
        };

        if (ctx.onTouch) ctx.onTouch((phase, x, y) => (modern() ? planTouch : classic.touch)(phase, x, y));
        if (ctx.settingsRow) ctx.settingsRow({ label: 'Credits', value: '3D cabin', open: () => require('./kit/sheet').cardSheet({ title: 'Credits', heading: '2021 BMW M3 (G80)',
            subtitle: '3D car by twr422 · CC BY 4.0', rows: [['Rendered for this app; lights added, colours changed', '']] }) });
        ctx.onTab((i) => { page = i; if (i >= 2) editing = null; if (i >= 4) strobeSeen = Date.now(); pauseCheck(); return redraw(); });
        lights.on('change', () => { dirty = true; });
        ambient.on('change', () => { dirty = true; });
        others.on('change', () => { dirty = true; });
        if (strobe) strobe.on('change', () => { dirty = true; });
        settings.onChange(() => { dirty = true; });
        ctx.loop('MAIN', 8, tick);
        render().then(() => log.info('first frame done')).catch((e) => log.warn('first render: ' + e));
    },
});

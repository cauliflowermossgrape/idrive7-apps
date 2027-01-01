'use strict';
/**
 * more.js - Service's own pages next to BMW's service items: what you follow yourself, recorded by extras.js.
 *
 *   Intervals      your own intervals (Overview / History / Driving): engine oil every 7 000 km instead of the car's
 *                  15 000 or more, spark plugs, gearbox oil, brake pads, filters, brake fluid by months; marked done
 *                  (Mark done, never "reset") with the odometer; how hard the driving since each service was on it (an
 *                  estimate). Once one is marked done they are also listed on the Service page under the car's own
 *                  items as "<name> (own)", so a car's "Brake fluid" and yours never read the same.
 *   Wheels         which set is on since when, km per set, tread depth, the bolts reminder after a swap
 *   Battery        the 12 V battery (Today / History): resting, the dip while starting, charging; the voltage is read
 *                  while this page shows (battery_read.js), each start's time and charge come from the background
 *   Garage         refuels seen by themselves and saved with one tap, consumption per tank and per station; parts,
 *                  mods and care noted from one Settings list; odometer milestones (Fuel / Parts / Milestones)
 *
 *   How it works   the same in plain words
 *
 *   In the modern theme Intervals is called My items (Items / History, and Driving with its setting on), and Wheels,
 *   Battery, Garage and How it works show only while they are on in Settings. Recording goes on either way (extras.js).
 *
 *   create(ctx, changed) -> { tabs() (the theme's, those on), ownName(modern) (the first one's name), has(name), draw(cv, t, name), rows(carDemo), openOwn(row), markOwn(key), OWN,
 *                             select(name), nextView(name), act(name), extraDemo() }
 *
 * Where the kit runs the screen (cv.own) everything is on the page: tap a card or a row, the view switch on the
 * top right, buttons that confirm with a second press. Elsewhere the bar's buttons do the same: Next item chooses,
 * Details switches the view, Reset service marks (twice). Nothing here is written to the car: BMW's own service
 * display and its resets stay as they are; these are the app's own lists in its data folder.
 */
const G = require('./kit/gauges');
const { withAlpha } = require('./kit/canvas');
const K = require('./kit/look');
const { modern } = require('./kit/design');
const { ITEMS, status } = require('./own_items');
const Wear = require('./own_wear');
const Wheels = require('./own_wheels');
const WheelsClassic = require('./own_wheels_classic');
const OwnView = require('./own_view');
const OwnViewClassic = require('./own_view_classic');
const BatteryView = require('./battery_view');
const BatteryViewClassic = require('./battery_view_classic');
const GarageView = require('./garage_view');
const GarageViewClassic = require('./garage_view_classic');
const { Garage } = require('./garage');
const { StartLog } = require('./battery_log');
const Extras = require('./extras');

const ownName = (m) => ((m === undefined ? modern() : m) ? 'My items' : 'Intervals');       // your own intervals' page
const isOwn = (name) => name === 'My items' || name === 'Intervals';
const REST = ['Wheels', 'Battery', 'Garage', 'How it works'];
const PAGE_ON = { Wheels: 'wheelsPage', Battery: 'batteryPage', Garage: 'garagePage', 'How it works': 'helpPage' };      // the setting that shows a page in the modern theme
const VIEWS = {
    Intervals: [['overview', 'Overview'], ['history', 'History'], ['driving', 'Driving']],
    'My items': [['overview', 'Items'], ['history', 'History'], ['driving', 'Driving']],
    Battery: [['today', 'Today'], ['history', 'History']],
    Garage: [['fuel', 'Fuel'], ['parts', 'Parts'], ['milestones', 'Milestones']],
};
const OWN = ' (own)';            // an own item's name on the Service page, next to the car's items of the same name
const CONFIRM_MS = 5000, DEMO_MS = 60000, DAY = 86400000, MONTH = 30.44 * DAY;
const STATE_COLOUR = { due: 1, soon: 2, ok: 3, unknown: 0 };

function create(ctx, changed) {
    const { settings, log } = ctx;
    const bg = ctx.background && ctx.background.own ? ctx.background : null;
    // without the background (safe mode, or no car): an empty stand-in, so Demo data "Never" shows honest empty pages
    const none = { own: {}, drives: [], garage: new Garage(null), L: new StartLog({}), v: {}, battery: {}, odo: () => null };
    const real = bg || none;
    const extraDemo = () => settings.get('demo') === 'on' || (settings.get('demo') !== 'off' && !(bg && bg.seen()));
    let demoData = null, demoAt = 0;
    const demoSrc = () => {
        const now = Date.now();
        if (!demoData) demoData = Extras.demo(now);
        else if (now - demoAt > DEMO_MS) { const d = Extras.demo(now); demoData.L = d.L; demoData.battery = d.battery; }   // (the wake's chart moves on; marks stay)
        if (now - demoAt > DEMO_MS) demoAt = now;
        return demoData;
    };
    const src = (demo) => (demo === undefined ? extraDemo() : demo) ? demoSrc() : real;
    const save = (s) => { if (s === real && bg) bg.saveOwn(); };

    const view = { own: 0, Battery: 0, Garage: 0 };
    let sel = 0, wheelPick = 0, armed = null, note = '', noteUntil = 0;
    const say = (s) => { note = s; noteUntil = Date.now() + 4000; changed(); };
    const noteNow = () => (Date.now() < noteUntil ? note : '');
    /** Pressed twice within CONFIRM_MS: true the second time (bar buttons and the cards; on-screen buttons confirm themselves). */
    const arm = (key) => {
        if (armed && armed.key === key && Date.now() - armed.at < CONFIRM_MS) { armed = null; return true; }
        armed = { key, at: Date.now() }; changed(); return false;
    };
    const armedKey = () => (armed && Date.now() - armed.at < CONFIRM_MS ? armed.key : null);
    const viewsOf = (name) => (name === 'My items' && !settings.get('wear') ? VIEWS[name].slice(0, 2) : VIEWS[name]);
    const viewKey = (name) => (isOwn(name) ? 'own' : name);
    const viewAt = (name) => view[viewKey(name)] % viewsOf(name).length;
    const viewOf = (name) => (VIEWS[name] ? viewsOf(name)[viewAt(name)][0] : null);
    const tabs = () => [ownName()].concat(REST.filter((n) => !modern() || settings.get(PAGE_ON[n]) === true));

    /* ---------- own intervals ---------- */
    const shown = () => ITEMS.filter((it) => settings.get(it.setting) > 0);
    function states(s, now) {
        const o = s.odo();
        return shown().map((it) => {
            const every = settings.get(it.setting), done = OwnView.record(s.own, it.key);
            return { it, every, done, s: status(it, every, done, o, now) };
        });
    }
    const wearOf = (s) => (it, done) => Wear.estimate(it, (s.drives || []).filter((d) => !done || d.at > done.at));
    function markOwn(key, s) {
        s = s || src();
        const it = ITEMS.find((x) => x.key === key), o = s.odo();
        if (!it) return false;
        if (it.unit === 'km' && !G.isNum(o)) { say('Waiting for the odometer from the car'); return false; }
        const r = OwnView.record(s.own, it.key) || { history: [] }, entry = { km: G.isNum(o) ? o : null, at: Date.now() };
        r.km = entry.km; r.at = entry.at; r.history = r.history.concat([entry]).slice(-30);
        s.own[it.key] = r;
        save(s);
        log.info('service: own ' + it.key + ' done at ' + o + ' km' + (s.demo ? ' (demo)' : ''));
        say(it.name + ' marked done at ' + (G.isNum(o) ? OwnView.km(o) + ' km' : 'today'));
        return true;
    }

    /** The own items for the Service page: none until one is marked done (or in the Service page's demo); in the modern theme only those marked. */
    function rows(carDemo) {
        const s = src(!!carDemo), now = Date.now();
        if (!modern() && !carDemo && !ITEMS.some((it) => s.own[it.key])) return [];
        return states(s, now).filter((x) => x.done || !modern()).map((x) => ({
            own: true, key: 'own-' + x.it.key, ownKey: x.it.key, name: x.it.name + OWN, native: false,
            colour: STATE_COLOUR[x.s.state] || 0, state: x.s.state,
            way: OwnView.leftLine(x), left: G.isNum(x.s.frac) ? Math.max(0, 1 - x.s.frac) : null,
            date: x.it.unit === 'months' && x.done ? OwnView.day(x.done.at + x.every * MONTH)
                : 'every ' + (x.it.unit === 'km' ? OwnView.km(x.every) + ' km' : x.every + ' months'),
            demo: !!carDemo,
        }));
    }
    /** An own row's card (where the kit runs the screen): what is left, the interval, the last service, Mark done. */
    function openOwn(row, cardSheet) {
        if (!ctx.sheet || !cardSheet) return false;
        const s = src(row.demo), it = ITEMS.find((x) => x.key === row.ownKey);
        const cur = () => states(s, Date.now()).find((x) => x.it.key === row.ownKey);
        const card = cardSheet({
            title: it.name + OWN, heading: it.name + OWN,
            subtitle: 'Your own interval (kept by this app, not BMW\'s)',
            color: () => { const x = cur(); const c = x && x.s.state; return c === 'due' ? '#ef2b2d' : c === 'soon' ? '#ffb020' : c === 'ok' ? '#2fd27a' : null; },
            rows: () => {
                const x = cur();
                if (!x) return [['Interval', 'off']];
                const w = wearOf(s)(x.it, x.done);
                return [
                    [x.s.left > 0 || x.s.state === 'unknown' ? 'Left' : 'Overdue', x.s.state === 'unknown' ? (x.done ? 'no odometer' : 'not marked') : OwnView.leftLine(x).replace(/ (left|overdue)$/, '')],
                    ['Every', x.it.unit === 'km' ? OwnView.km(x.every) + ' km' : x.every + ' months'],
                    ['Last done', x.done ? OwnView.day(x.done.at) : '--'],
                    w.applies && w.enough ? ['Wear since', w.extra >= 1 ? '+' + Math.round(w.extra) + ' %' : 'normal'] : null,
                ];
            },
            note: () => {
                const x = cur(), at = x && x.done && G.isNum(x.done.km) ? 'Last done at ' + OwnView.km(x.done.km) + ' km. ' : '';
                return noteNow() || at + (armedKey() === 'own' + row.ownKey ? 'Press Confirm done to mark it done today.' : 'Mark done notes it done today, with the odometer. The car\'s own items are not touched.');
            },
            actions: () => [{
                label: armedKey() === 'own' + row.ownKey ? 'Confirm done' : 'Mark done',
                color: armedKey() === 'own' + row.ownKey ? '#ef2b2d' : null,
                run: () => { if (arm('own' + row.ownKey)) markOwn(row.ownKey, s); return null; },
            }],
        });
        card.onClose = () => { armed = null; changed(); };
        return !!ctx.sheet(card);
    }

    /* ---------- the pages ---------- */
    function viewSwitch(cv, t, name) {
        const v = viewsOf(name), m = modern();
        if (!v || v.length < 2) return;
        const w = (m ? 140 : 132) * v.length, at = viewAt(name);
        if (cv.own) G.segment(cv, t, 1566 - w, m ? 48 : 50, w, m ? 44 : 34, v.map((x, i) => ({ label: x[1], on: i === at, key: 'view-' + (m ? '' : name) + i,
            run: () => { view[viewKey(name)] = i; armed = null; changed(); return null; } })));
        else cv.text(v[at][1] + ' ' + (at + 1) + '/' + v.length + ', details: next view',
            1552, 72, m ? 18 : 14, t.dim, Object.assign({ align: 'right', font: 'bold' }, m ? null : { spacing: 0.3 }));
    }

    function drawIntervals(cv, t, s, now) {
        const l = states(s, now);
        if (sel >= l.length) sel = 0;
        (modern() ? OwnView : OwnViewClassic).draw(cv, t, viewOf(ownName()), { l, sel, armed: armedKey() === 'own' + (l[sel] && l[sel].it.key), note: noteNow(), odo: s.odo(), store: s.own, now,
            wear: settings.get('wear') === true, wearOf: wearOf(s), act: { pick: (i) => { sel = i; armed = null; changed(); return null; }, done: () => { const x = l[sel]; if (x) markOwn(x.it.key, s); return null; } } });
    }
    function drawWheelsClassic(cv, t, s, now) {
        const sets = Wheels.setsOn(settings), pick = wheelPick % sets.length, live = armedKey() === 'wheels';
        WheelsClassic.draw(cv, t, { w: s.own.wheels, odo: s.odo(), sets, pick, armed: live, settings,
            note: noteNow() || (cv.own ? 'Tap the set that is on the car now, then tap it again to confirm.' : '') });
        if (cv.own) sets.forEach((x, i) => cv.target(48 + i * 236, 404, 224, 50, () => {
            if (i !== pick) { wheelPick = i; armed = null; }
            wheelPress(s);
            return null;
        }, 'wheel-set-' + x.key, 10));
    }
    function drawWheels(cv, t, s, now) {
        const sets = Wheels.setsOn(settings), pick = wheelPick % sets.length;
        Wheels.draw(cv, t, { w: s.own.wheels, odo: s.odo(), sets, pick, armed: armedKey() === 'wheels', settings, note: noteNow(),
            put: (i) => { wheelPick = i; armed = { key: 'wheels', at: now }; wheelPress(s); return null; } });
    }
    function wheelPress(s) {
        const sets = Wheels.setsOn(settings), set = sets[wheelPick % sets.length];
        if (!G.isNum(s.odo())) { say('Waiting for the odometer from the car'); return; }
        if (!arm('wheels')) { say('Press again: ' + set.name + ' wheels on the car today'); return; }
        s.own.wheels = Wheels.swap(s.own.wheels, set.key, s.odo(), Date.now());
        save(s);
        log.info('service: ' + set.key + ' wheels on at ' + s.odo() + ' km' + (s.demo ? ' (demo)' : ''));
        say(set.name + (modern() ? ' wheels on at ' : ' wheels marked on at ') + OwnView.km(s.odo()) + ' km');
    }
    function drawBattery(cv, t, s, now) {
        const L = s.L, b = s.battery || {}, v = s.v || {};
        (modern() ? BatteryView : BatteryViewClassic).draw(cv, t, viewOf('Battery'), { live: { v: b.v, soc: v.soc }, phase: L.phase(), cur: L.current(), trace: L.trace || [], startAt: L.startAt,
            entries: L.entries || [], source: b.source, now });
    }
    function garageState(s, now) {
        const g = s.garage, odo = s.odo();
        return { g, live: Object.assign({}, s.v, { odo }), now, brand: settings.get('fuelBrand'), octane: settings.get('octane'),
            partType: settings.get('partType'), armed: armedKey(), note: noteNow(), spec: ctx.spec,
            act: {
                save: () => { saveRefuel(s); return null; },
                drop: () => { dropRefuel(s); return null; },
                part: () => { notePart(s); return null; },
            } };
    }
    const keepGarage = (s) => { if (s === real && bg) bg.saveGarage(); };
    function saveRefuel(s) {
        const g = s.garage;
        if (!g.pending) { say('No refuel waiting: it shows by itself after filling up while parked'); return; }
        const e = g.saveRefuel(settings.get('fuelBrand'), settings.get('octane'));
        keepGarage(s); log.info('service: refuel saved ' + e.litres + ' l'); say('Saved: ' + e.litres + ' l');
    }
    function dropRefuel(s) { if (!s.garage.pending) return; s.garage.dropRefuel(); keepGarage(s); say('Dropped: not a refuel'); }
    function notePart(s) {
        const type = settings.get('partType'), odo = s.odo();
        s.garage.markPart(type, odo, Date.now()); keepGarage(s);
        say(type + ' noted at ' + (G.isNum(odo) ? OwnView.km(odo) + ' km' : 'today'));
    }

    function helpClassic(cv, t) {
        G.panel(cv, t, 24, 44, 1552, 468, 'How your own pages work');
        [
            ['Your own intervals, next to BMW\'s.', 'Set them in Settings (engine oil every 7 000 km, brake fluid every 24 months; 0 is off). Once one is marked done it is also on the Service page, named "(own)".'],
            ['Mark what was done.', (cv.own ? 'Tap the card, then Mark done and Confirm done.' : 'On Intervals: Next item picks it, Reset service twice marks it done (the car\'s items are not reset).') + ' Saved with today\'s date and odometer.'],
            ['How hard the driving was.', 'Every drive is counted in the background: short cold trips, stop and go, hot oil, hard braking, high load. Driving shows the extra wear: an estimate, not BMW data.'],
            ['Wheels and the 12 V battery.', 'Mark the set that goes on, for km per set and the bolts reminder. With the Battery page open the 12 V voltage is read: resting, starting and charging.'],
            ['The garage.', 'A refuel is seen by itself (the tank level rising while parked) and saved with one tap. Parts and care from Settings, and every 10 000 km, keep their dates.'],
        ].forEach((r, i) => {
            const yy = 124 + i * 72;
            cv.circle(70, yy - 8, 20, withAlpha(t.accent, 0.3));
            cv.text(String(i + 1), 70, yy, 22, t.text, { align: 'center', font: 'bold' });
            cv.text(r[0], 108, yy, 23, t.text, { font: 'bold' });
            cv.text(r[1], 108, yy + 30, 17, t.dim);
        });
        cv.text('Read only: the odometer, tank, speed and engine signals the car sends anyway, and the 12 V voltage by UDS while the Battery page shows. Nothing is written to the car.', 48, 496, 16, t.dim);
    }
    function help(cv, t) {
        G.panel(cv, t, 24, 44, 1552, 468, 'How your own pages work');
        [
            ['Your own intervals, next to BMW\'s.', 'Set them in Settings (engine oil every 7 000 km, brake fluid every 24 months; 0 is off). Once one is marked done it is also on the Service page, named "(own)".'],
            ['Mark what was done.', (cv.own ? 'Tap the card, then Mark done and Confirm done.' : 'On My items: Next item picks it, Reset service twice marks it done (the car\'s items are not reset).') + ' Saved with today\'s date and odometer.'],
            ['How hard the driving was.', 'Every drive is counted in the background: short cold trips, stop and go, hot oil, hard braking, high load. Driving shows the extra wear: an estimate, not BMW data.'],
            ['Wheels and the 12 V battery.', 'Mark the set that goes on, for km per set and the bolts reminder. With the Battery page open the 12 V voltage is read: resting, starting and charging.'],
            ['The garage.', 'A refuel is seen by itself (the tank level rising while parked) and saved with one tap. Parts and care from Settings, and every 10 000 km, keep their dates.'],
        ].forEach((r, i) => {
            const yy = 124 + i * 72;
            cv.text(String(i + 1), 70, yy + 12, 40, G.hue(t), { align: 'center', font: 'bold' });
            K.text(cv, r[0], 108, yy, 25, '#ffffff', { bold: true });
            K.text(cv, r[1], 108, yy + 30, 20, t.dim, { max: 1440 });
        });
        cv.text('The odometer, tank, speed and engine signals the car sends anyway, and the 12 V voltage by UDS while the Battery page shows. It only reads.', 48, 500, 19, t.dim);
    }

    function draw(cv, t, name) {
        const now = Date.now(), s = src();
        if (isOwn(name)) drawIntervals(cv, t, s, now);
        else if (name === 'Wheels') (modern() ? drawWheels : drawWheelsClassic)(cv, t, s, now);
        else if (name === 'Battery') drawBattery(cv, t, s, now);
        else if (name === 'Garage') (modern() ? GarageView : GarageViewClassic).draw(cv, t, viewOf('Garage'), garageState(s, now));
        else (modern() ? help : helpClassic)(cv, t);
        viewSwitch(cv, t, name);
    }

    /* ---------- the bar's buttons (where the kit does not run the screen) ---------- */
    function select(name) {
        const s = src();
        const fuel = name === 'Garage' && viewOf('Garage') === 'fuel';
        armed = fuel ? armed : null;
        if (isOwn(name)) { const n = shown().length; if (n) sel = (sel + 1) % n; }
        else if (name === 'Wheels') wheelPick = (wheelPick + 1) % Wheels.setsOn(settings).length;
        else if (fuel && s.garage.pending) { if (arm('drop')) dropRefuel(s); else say('Press Next item again: it was not a refuel'); }
        else if (VIEWS[name]) return nextView(name);
        changed();
        return null;
    }
    function nextView(name) {
        if (!VIEWS[name]) return false;
        view[viewKey(name)] = (viewAt(name) + 1) % viewsOf(name).length; armed = null; changed();
        return true;
    }
    // (an own row on the Service page is never marked from there: Reset service on that page is the car's reset)
    function act(name) {
        const s = src();
        if (isOwn(name)) {
            const x = states(s, Date.now())[sel];
            if (!x) say('No interval set: choose them in Settings');
            else if (arm('own' + x.it.key)) markOwn(x.it.key, s);
            else say('Press again to mark ' + x.it.name + ' done today');
        } else if (name === 'Wheels') wheelPress(s);
        else if (name === 'Garage' && viewOf('Garage') === 'fuel') saveRefuel(s);
        else if (name === 'Garage' && viewOf('Garage') === 'parts') { if (arm('part')) notePart(s); else say('Press again to note: ' + settings.get('partType')); }
        else say('Nothing to mark here: this page only reads');
        changed();
    }

    return { tabs, ownName, VIEWS, OWN, has: (name) => isOwn(name) || REST.indexOf(name) >= 0, draw, rows, openOwn, markOwn, select, nextView, act, extraDemo, note: noteNow,
        reset() { armed = null; } };
}

module.exports = { create, VIEWS };

'use strict';
// Ambient config (apps/ambient_config/ambient.js): the colour by driving mode, the driver's own colour back on
// "Leave as is", a colour chosen in BMW's menu kept as the driver's own, one write at a time with a gap, nothing
// written for a colour the car shows already, and the set struct naming only the slot.
//   node kit/tools/test_ambient_config.js
const path = require('path');
const { Ambient, modeOf, slotOf, request } = require(path.join(__dirname, '..', '..', 'apps', 'ambient_config', 'ambient'));

let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log('FAIL ' + msg); } };
const log = { info() {}, warn() {}, error() {} };

const mo = (x) => { const r = modeOf(x); return r && r.mode; };
ok(mo('SPORT_DYNAMIC') === 'sport' && mo(2) === 'sport' && mo('ECO_PRO_PLUS') === 'eco' && mo(5) === 'comfort' &&
    mo('ADAPTIVE') === 'adaptive' && mo(10) === 'adaptive' && mo('OFFROAD_ICE') === null && modeOf(undefined) === null, 'driving modes');
ok(mo('PHEV_SPORT_STANDARD') === 'sport' && mo('PHEV_HYBRID_STANDARD') === 'hybrid' && mo('PHEV_HYBRID_ECO') === 'hybrid' && mo('BOOST') === 'sport' && mo('PHEV_SPORT_PLUS') === 'sport' &&
    mo(20) === 'electric' && modeOf('PHEV_ELECTRIC_INDIVIDUAL').phev && !modeOf('SPORT_DYNAMIC').phev, 'a plug-in hybrid\'s modes');
ok(slotOf('FARBAUSWAHL_7') === 7 && slotOf(12) === 12 && slotOf('FARBAUSWAHL_13') === null && slotOf('SIGNAL_UNGUELTIG') === null, 'colour slots');
const r = request(4);
ok(r.controlMenuAmbientePanoramicRoofInteriorLighting === 'FARBAUSWAHL_4' && r.controlModeAmbientePanoramicRoofInteriorLighting === 'SIGNAL_UNBEFUELLT', 'the set names the slot only');

let t = 0;
const writes = [];
const subs = {};
const signals = {
    watch: async (iface, inst, h) => { subs[iface] = h; return { proxy: {}, error: null }; },
    set: async (p, field, v) => { writes.push(slotOf(v.controlMenuAmbientePanoramicRoofInteriorLighting)); },
};
const values = { carKind: 'ice', follow: true, sport: 3, comfort: 0, eco: 5, adaptive: 0, hybrid: 0, electric: 9, restore: true };
const settings = { get: (k) => values[k], set: (k, v) => { values[k] = v; } };
const a = new Ambient({ settings, signals, log, now: () => t });
const colour = (n) => subs['de.bmw.infotainment.misc.ComfortFunctionIuK'].statusAmbientLightInteriorColour({ statusMenuAmbientePanoramicRoofInteriorLighting: 'FARBAUSWAHL_' + n });
const mode = (m) => subs['de.bmw.infotainment.drivingexcitement.FES'].statusFESVehicleDynamicSwitchHMI({ actualValueModeDrivingExperience: m });
const tick = () => new Promise((res) => setImmediate(res));

(async () => {
    {
        const events = {}, sent = [], gets = [], field = 'currentInteriorLightProfile';
        let offer, late, allowed = true;
        const proxy = { getValue: async name => {
            gets.push(name);
            if (name === field) return new Promise(resolve => { late = resolve; });
            return name === 'ambientLightActive' ? true : 150;
        } };
        const native = new Ambient({ settings, log, allowed: () => allowed, signals: {
            proxy: async (name, id) => {
                ok(name === 'de.bmw.body.interiorillumination.AmbientLight' && id === '1', 'native instance');
                return proxy;
            },
            onAvailable: async (p, fn) => { offer = fn; fn(true); },
            on: async (p, name, fn) => { events[name] = fn; },
            watch: async () => ({ proxy: {}, available: true }),
            set: async (p, name, v) => sent.push([p === proxy, name, v.currentLightProfileId]),
        } });
        await native.start();
        native.setSlot(3);
        ok(!sent.length, 'no legacy setter on the strength of a proxy');
        await tick();
        ok(gets.length === 3 && native.active && native.brightness === 150, 'active and brightness from the initial offer');
        events[field]({ currentLightProfileId: 'COLOUR4' });
        events[field]({ currentLightProfileId: 'COLOUR13' });
        events.brightnessAmbientLight(111);
        late({ currentLightProfileId: 'COLOUR4' });
        await tick();
        native.colour({ statusMenuAmbientePanoramicRoofInteriorLighting: 3 });
        native.drive({ actualValueModeDrivingExperience: 1 });
        ok(native.slot() === 13 && native.brightness === 111 && !sent.length, 'notifications beat late getters, no saved legacy slot applied');
        allowed = false;
        native.setSlot(4);
        allowed = true;
        events.ambientLightActive(false);
        native.setSlot(4);
        ok(!sent.length && native.lightBlocked, 'away or BMW light off: no profile changes');
        events.ambientLightActive(true);
        native.setSlot(9);
        native.setSlot(4);
        await tick();
        ok(sent.length === 1 && sent[0].join() === 'true,currentInteriorLightProfile,COLOUR4', 'explicit selection sets only the current profile');
        events[field]({ currentLightProfileId: 4 });
        ok(native.slot() === 4, 'whole-cabin profile 4 to 13 and back');
        native.setSlot(13);
        offer(false);
        ok(!native.available && !native.lightBlocked && native.slot() === null, 'loss of service clears profile and permission, the app\'s own lights go on');
        offer(true);
        await tick();
        const old = late;
        offer(false);
        offer(true);
        await tick();
        late({ currentLightProfileId: 13 });
        old({ currentLightProfileId: 4 });
        await tick();
        ok(native.available && native.slot() === 13 && sent.length === 1, 'reconnect refreshes status and discards stale offers');
        events[field]({ currentLightProfileId: 'MODE1' });
        ok(native.slot() === null, 'a mode is not a colour slot');
        native.stop();
    }
    // BMW's ambient light off from the start (the app's scenes used instead): nothing blocked; switched off while the
    // app runs: the app's lights handed back until it is on again
    {
        const events = {};
        const off = new Ambient({ settings, log, signals: {
            proxy: async () => ({ getValue: async (name) => (name === 'ambientLightActive' ? false : 100) }),
            onAvailable: async (p, fn) => { fn(true); },
            on: async (p, name, fn) => { events[name] = fn; },
            watch: async () => ({ proxy: {}, available: true }),
            set: async () => {},
        } });
        await off.start();
        await tick();
        ok(off.active === false && !off.lightBlocked, 'BMW ambient off from the start: the app\'s own scenes not blocked');
        events.ambientLightActive(true);
        events.ambientLightActive(false);
        ok(off.lightBlocked, 'switched off in BMW\'s menu while running: handed back');
        events.ambientLightActive(true);
        ok(!off.lightBlocked, 'on again: the app\'s lights again');
        off.stop();
    }
    {
        const sent = [];
        const legacy = new Ambient({ settings, log, now: () => t, signals: {
            proxy: async () => { throw Error('missing'); },
            watch: async () => ({ proxy: {}, available: true }),
            set: async (p, key, v) => sent.push(slotOf(v.controlMenuAmbientePanoramicRoofInteriorLighting)),
        } });
        legacy.inventory('finding');
        await legacy.start();
        legacy.drive({ actualValueModeDrivingExperience: 1 });
        legacy.inventory('none');
        ok(!sent.length, 'no setter before legacy colour status');
        legacy.colour({ statusMenuAmbientePanoramicRoofInteriorLighting: 1 });
        await tick();
        ok(sent.join() === '3', 'the startup mode waits for a verified legacy slot');
        t += 2000;
        legacy.inventory('finding');
        legacy.drive({ actualValueModeDrivingExperience: 7 });
        ok(sent.join() === '3', 'no slot change during the search');
        legacy.inventory('none');
        await tick();
        ok(sent.join() === '3,5', 'the mode selected during a retry takes effect');
        legacy.inventory('finding');
        legacy.inventory('none');
        await tick();
        ok(sent.length === 2, 'discovery on its own does not set a profile');
        legacy.stop();
    }
    await a.start();
    colour(8);
    ok(a.own() === 8, 'the colour at the start is the driver\'s own');
    mode('COMFORT'); await tick();
    ok(writes.length === 0, 'Comfort on Leave as is, the own colour on: nothing');
    mode('SPORT_DYNAMIC'); await tick();
    ok(writes.join() === '3', 'Sport: its colour');
    colour(3);
    ok(a.own() === 8, 'the colour set by the mode is not the driver\'s own');
    mode('COMFORT'); await tick();
    ok(writes.join() === '3', 'within 1.5 s: waits');
    t += 1600; await new Promise((res) => setTimeout(res, 1700)); await tick();
    ok(writes.join() === '3,8', 'Comfort on Leave as is: the driver\'s own back, after the gap');
    colour(8);
    t += 2000;
    mode('ECO_PRO_EFFICIENT'); await tick();
    ok(writes.join() === '3,8,5', 'Eco Pro: its colour');
    colour(5);
    colour(10);       // the driver picks 10 in BMW's menu
    ok(a.own() === 10, 'a colour from BMW\'s menu is the driver\'s own');
    t += 2000;
    mode('COMFORT'); await tick();
    ok(writes.join() === '3,8,5', 'own colour showing: nothing to give back');
    values.restore = false;
    t += 2000;
    mode('SPORT_DYNAMIC'); await tick(); colour(3);
    t += 2000;
    mode('COMFORT'); await tick();
    ok(writes.join() === '3,8,5,3', 'restore off: Leave as is leaves the mode\'s colour');
    t += 2000;
    a.setSlot(6); await tick();
    ok(writes.join() === '3,8,5,3,6' && a.own() === 6, 'by hand: set, and the driver\'s own');
    values.follow = false;
    t += 2000;
    mode('ECO_PRO_EFFICIENT'); await tick();
    ok(writes.length === 5, 'not following: the mode changes nothing');
    ok(a.modes().join() === 'sport,comfort,eco,adaptive', 'a petrol or diesel car\'s modes');
    values.follow = true;
    t += 2000;
    mode('PHEV_ELECTRIC_STANDARD'); await tick();
    ok(values.carKind === 'hybrid' && a.modes().join() === 'sport,hybrid,electric,adaptive', 'a PHEV mode: the hybrid\'s modes (no Comfort, Eco Pro in Hybrid)');
    ok(writes[writes.length - 1] === 9, 'Electric: its colour');
    t += 2000;
    mode('ADAPTIVE'); await tick();
    ok(a.mode() === 'adaptive', 'Adaptive');
    ok(mo('PHEV_ADAPTIVE_NEW') === 'adaptive' && mo('SOMETHING_ELSE') === null, 'an unknown name by its words');

    // an M car (#330): the driving mode stays Comfort, M Setup's engine mode moves; whichever changed last counts
    {
        const subs2 = {}, w2 = [], v2 = { carKind: 'ice', follow: true, sport: 3, comfort: 7, eco: 5, adaptive: 0, hybrid: 0, electric: 9, restore: true };
        let t2 = 1000;
        const b = new Ambient({ settings: { get: (k) => v2[k], set: (k, v) => { v2[k] = v; } }, log, now: () => t2,
            signals: { watch: async (iface, inst, h) => { subs2[iface] = h; return { proxy: {}, error: null }; },
                set: async (p, field, v) => { w2.push(slotOf(v.controlMenuAmbientePanoramicRoofInteriorLighting)); } } });
        await b.start();
        const fes = (m) => subs2['de.bmw.infotainment.drivingexcitement.FES'].statusFESVehicleDynamicSwitchHMI({ actualValueModeDrivingExperience: m });
        const ms = (m) => subs2['de.bmw.infotainment.misc.MDrive'].controlDisplayMSystems({ controlDisplayEngineMode: m });
        ok(!!subs2['de.bmw.infotainment.misc.MDrive'], 'M Setup watched (MDrive controlDisplayMSystems)');
        fes('COMFORT'); await tick();
        ok(b.mode() === 'comfort', 'M car: Comfort from the driving mode');
        t2 += 5000; ms('SPORT'); await tick();
        ok(b.mode() === 'sport', 'M Setup engine Sport: Sport, though the driving mode still says Comfort');
        t2 += 5000; ms(3); await tick();
        ok(b.mode() === 'sport', 'Sport Plus (by its number) is Sport');
        t2 += 5000; ms('KOMFORT'); await tick();
        ok(b.mode() === 'comfort', 'M Setup back to Komfort: Comfort');
        t2 += 5000; ms('SIGNAL_UNBEFUELLT'); await tick();
        ok(b.mode() === 'comfort', 'a switch-off value keeps the mode');
        t2 += 5000; fes('SPORT_DYNAMIC'); await tick();
        ok(b.mode() === 'sport', 'the driving mode changed last: it counts');
        t2 += 5000; fes('COMFORT'); await tick();
        ok(b.mode() === 'comfort', 'and back');
        b.stop();
        // every new M Drive value logged once, an unknown one too (#347: an XM's M1 / M2)
        const said = [];
        b.log = { info: (m) => said.push(m), warn() {}, error() {} };
        ms('M1_ELEKTRISCH'); ms('M1_ELEKTRISCH'); await tick();
        ok(!said.some((m) => /M Drive .*UNBEFUELLT/.test(m)), 'fields the car leaves unfilled are not in the M Drive line');
        ok(said.filter((m) => /ambient: M Drive .*M1_ELEKTRISCH/.test(m)).length === 1 && b.mode() === 'comfort', 'an unknown M Drive value: logged once, the mode kept');
    }
    {
        // a car without MDrive: as before
        const subs3 = {}, v3 = { carKind: 'ice', follow: true, sport: 3, comfort: 0 };
        const c = new Ambient({ settings: { get: (k) => v3[k], set: () => {} }, log, now: () => 0,
            signals: { watch: async (iface, inst, h) => { subs3[iface] = h; return /MDrive/.test(iface) ? { proxy: null, error: 'not on this car' } : { proxy: {}, error: null }; }, set: async () => {} } });
        await c.start();
        subs3['de.bmw.infotainment.drivingexcitement.FES'].statusFESVehicleDynamicSwitchHMI({ actualValueModeDrivingExperience: 'SPORT_DYNAMIC' }); await tick();
        ok(c.mode() === 'sport', 'no M Setup on the car: the driving mode as before');
        c.stop();
    }
    // the turn signals as a head unit gives them shortened (#330, a G80 on iDrive 8): the side from the stalk's field
    {
        const src = require('fs').readFileSync(require('path').join(__dirname, '../../apps/ambient_config/main.js'), 'utf8');
        const turnOf = new Function(src.slice(src.indexOf('const TURN = '), src.indexOf('/* The doors')) + '; return turnOf;')();
        const T = (a, c) => turnOf({ activeFunctionIndicateDirection: a, controlIndicateDirection: c });
        ok(T('DAUERBLINKEN_LINKS') === 'left' && T(8) === 'right' && T('WARNBLINKEN_MANUELL') === 'both' && T('BLINKEN_AUS') === null, 'the full names and numbers as before');
        ok(T('RECHTS') === 'right' && T('RECH') === 'right' && T('DAUERBLINKEN', 'DAUER_BLINKEN_RECHTS_EIN') === 'right' && T('TIPPBLINKEN', 'TIPP_BLINKEN_LINKS_EIN') === 'left' && T('TIPPBLINKEN', 1) === 'left',
            'shortened names: the side from the name or the stalk');
        ok(T('WARNBLINKEN', 'BLINKEN_AUS') === 'both' && T('BLINKEN', 'DAUER_BLINKEN_RECHTS_EIN') === null && T('DAUERBLINKEN') === null, 'hazards both; BLINKEN off; no side known: none');
        ok(T('ANKUENDIGUNGSBLINKEN', 'BLINKEN_AUS') === null && T('DWA_BLINKEN', 4) === null && T('QUITTIERUNGSBLINKEN') === null, 'lock and alarm flashes: none');
    }
    // Sport's kinds (#335): a row of their own once the car has sent them; with no colour of their own, Sport's
    {
        const subs4 = {}, w4 = [], v4 = { carKind: 'ice', follow: true, sport: 3, sportPlus: 0, comfort: 7, restore: true };
        const s4 = { watch: async (iface, inst, h) => { subs4[iface] = h; return { proxy: {}, error: null }; }, set: async (p, f, v) => { w4.push(slotOf(v.controlMenuAmbientePanoramicRoofInteriorLighting)); } };
        let t4 = 0;
        const d = new Ambient({ settings: { get: (k) => v4[k], set: (k, v) => { v4[k] = v; } }, signals: s4, log, now: () => t4 });
        await d.start();
        d.colour({ statusMenuAmbientePanoramicRoofInteriorLighting: 1 });
        const m4 = (x) => subs4['de.bmw.infotainment.drivingexcitement.FES'].statusFESVehicleDynamicSwitchHMI({ actualValueModeDrivingExperience: x });
        const sub = (x) => { const q = modeOf(x); return q && q.sub; };
        ok(sub('SPORT_EXPERT') === 'sportPlus' && sub(2) === 'sportPlus' && sub('PHEV_SPORT_PLUS') === 'sportPlus' && sub('BOOST') === 'sportPlus' && sub(28) === 'sportPlus',
            'Sport Plus, XtraBoost: sportPlus');
        ok(sub('SPORT_INDIVIDUAL') === 'sportInd' && sub(16) === 'sportInd' && sub('SPORT_DYNAMIC') === null && sub('PHEV_SPORT_STANDARD') === null && sub('COMFORT') === null,
            'Sport Individual: sportInd; plain Sport and the rest: none');
        ok(sub('SPORT_PLUS_NEW') === 'sportPlus' && sub('SPORT_INDIVIDUAL_X') === 'sportInd', 'unknown names by their words');
        ok(d.modes().join() === 'sport,comfort,eco,adaptive', 'not seen yet: no rows of their own');
        m4('SPORT_EXPERT'); await tick();
        ok(d.mode() === 'sport' && d.variant() === 'sportPlus' && w4.join() === '3', 'Sport Plus with no colour of its own: Sport\'s');
        ok(d.modes().join() === 'sport,sportPlus,comfort,eco,adaptive' && v4.modesSeen.join() === 'sportPlus', 'seen: its row after Sport, kept in the settings');
        v4.sportPlus = 11; t4 += 2000; m4('SPORT_DYNAMIC'); await tick(); t4 += 2000; m4('SPORT_EXPERT'); await tick();
        ok(w4[w4.length - 1] === 11, 'a colour of its own: that one (' + w4.join() + ')');
        t4 += 2000; m4('COMFORT'); await tick(); m4('SPORT_INDIVIDUAL'); await tick();
        ok(d.modes().join() === 'sport,sportPlus,sportInd,comfort,eco,adaptive', 'Sport Individual seen too');
        d.stop();
        // M Setup's Sport Plus counts as Sport Plus
        const subs5 = {}, v5 = { carKind: 'ice', follow: true };
        const e = new Ambient({ settings: { get: (k) => v5[k], set: (k, v) => { v5[k] = v; } }, signals: { watch: async (i, n, h) => { subs5[i] = h; return { proxy: {}, error: null }; }, set: async () => {} }, log, now: () => 1 });
        await e.start();
        subs5['de.bmw.infotainment.misc.MDrive'].controlDisplayMSystems({ controlDisplayEngineMode: 'SPORT_PLUS' }); await tick();
        ok(e.mode() === 'sport' && e.variant() === 'sportPlus' && e.modes().indexOf('sportPlus') === 1, 'M Setup Sport Plus: Sport Plus, its row');
        e.stop();
        // M1 / M2 (#347, an XM: the driving mode stays Comfort)
        const subs6 = {}, v6 = { carKind: 'hybrid', follow: true, on: true };
        const set6 = { get: (k) => v6[k], set: (k, v) => { v6[k] = v; } };
        const f = new Ambient({ settings: set6, signals: { watch: async (i, n, h) => { subs6[i] = h; return { proxy: {}, error: null }; }, set: async () => {} }, log, now: () => 1 });
        await f.start();
        const m6 = (d) => subs6['de.bmw.infotainment.misc.MDrive'].controlDisplayMSystemsMDrive({ controlDisplayMSystemsDisclaimerMDrive: d });
        subs6['de.bmw.infotainment.drivingexcitement.FES'].statusFESVehicleDynamicSwitchHMI({ actualValueModeDrivingExperience: 'COMFORT' });
        ok(f.mActive() === null && f.modes().indexOf('m1') < 0, 'M1 / M2: no rows until the car has said one is on');
        const { Control } = require(path.join(__dirname, '..', '..', 'apps', 'ambient_config', 'control.js'));
        const shown = [], c6 = new Control({ settings: set6, lights: { show: (l) => shown.push(l), on() {}, giveBack() {}, set() {} }, ambient: f, log });
        const RED = { kind: 'solid', upper: { rgb: [255, 0, 0], bright: 50 }, lower: { rgb: [255, 0, 0], bright: 50 } };
        c6.apply = () => {}; c6._show = () => {}; c6.start();
        const why = () => { const t6 = c6.target(); return t6.why + ':' + (t6.look ? t6.look.upper.rgb.join() : '-'); }, base6 = why();
        v6.mode_m2 = RED; m6('M1_AKTIV');
        ok(f.mActive() === 'm1' && f.modes().slice(-1)[0] === 'm1' && why() === base6, 'M1 on with no look of its own: its row, the colour as it was');
        m6('M2_AKTIV');
        ok(f.modes().slice(-2).join() === 'm1,m2' && why() === 'mode:255,0,0' && c6.modeKey() === 'm2', 'M2 on: its look (' + why() + ')');
        m6('SIGNAL_UNBEFUELLT'); ok(f.mActive() === 'm2', 'no value: as it was');
        m6('KEINE_MKONFIGURATION_AKTIV'); ok(f.mActive() === null && why() === base6, 'back to Hybrid: the colour before');
        m6(1); m6(0); ok(f.mActive() === null && f.modes().length === 6, 'by wire number too');
        c6.stop(); f.stop();
    }
    a.stop();
    console.log('ambient config: ' + checks + ' checks, ' + fails + ' failed');
    process.exit(fails ? 1 : 0);
})();

'use strict';

// Replay the M Mode display changes with the real HUD and a fake renderer.
const assert = require('assert');
const TH = require('./redline_test_harness');
const tmp = TH.claimsDir('redline-m-mode-');
let cr;

TH.hookKit({
    clusterRender: TH.fakeClusterRender({
        set: 'merge',
        onCreate: (client) => {
            cr = client;
        },
    }),
});
const { HudClaim } = require('../runtime/hud_claim');

const M = require('../../apps/redline/m-mode');
const Hud = require('../../apps/redline/hud');
const Tach = require('../../apps/redline/m-tach');
const turn = require('./redline_nav_cases').SAMPLES.left;

// At 6,000 RPM the white strip covers the diagonal, the bend and part
// of the straight. Its first edge follows the same samples as the rail.
{
    let rail, strip, divider;
    Tach.draw(
        {
            polyline(points) {
                rail = points;
            },
            fill(points) {
                if (!strip) strip = points;
            },
            line(x, y, endX, endY) {
                if (y === endY) divider = y;
            },
            roundRect() {},
            text() {},
        },
        { rpm: 6000, gear: 3, speed: 51 }
    );

    assert.strictEqual(divider, 206);
    assert(strip.length > 4);
    // The last section ends at the moving tip, between rail samples.
    for (let i = 0; i < strip.length / 2 - 1; i++) {
        const [x, y] = rail[i];
        const [left, top] = strip[i];
        const [right, bottom] = strip[strip.length - 1 - i];

        // Distance perpendicular to the rail, including on the diagonal.
        const dx = rail[i + 1][0] - x;
        const dy = rail[i + 1][1] - y;
        const distance = (dx * (top - y) - dy * (left - x)) / Math.hypot(dx, dy);

        assert(Math.abs(distance - 11) < 0.01, 'constant tach spacing');
        assert(Math.abs(Math.hypot(right - left, bottom - top) - 9) < 0.01, 'constant bar width');
    }
}

const header = 'dcsm: Dcsm2 available for 300 s\ndcsm: last slot table 0 s ago\n';
const road =
    header +
    'slot 0x200 status 2: 0x1000500 class 256 map 1\nslot 0x220 status 0: 0x1000501 class 0 map 0';
const sport =
    header +
    'slot 0x200 status 2: 0x1000500 class 0 map 1\nslot 0x220 status 2: 0x1000501 class 0 map 1';
const track = sport.replace('status 2: 0x1000500 class 0 map 1', 'status 1: 0x1000500 class 0 map 0');
assert.strictEqual(M.fromStatus(road), 'road');
assert.strictEqual(M.fromStatus(sport), 'sport');
assert.strictEqual(M.fromStatus(track), 'track');
assert.strictEqual(M.fromStatus(track.replace('class 0', 'class 256')), 'track');
assert.strictEqual(M.fromStatus(road.replace('status 0:', 'status 1:')), null);
assert.strictEqual(M.fromStatus(road.replace('available', 'not available')), null);
assert.strictEqual(M.fromStatus('slot 0x323 status 0: 0x1000400 class 0 map 0'), null);

assert.strictEqual(M.fromMDrive(null), null);
assert.strictEqual(M.fromMDrive({ controlDisplayEngineMode: 'SPORT_PLUS' }), null);
for (const cid of ['MODE3_INFO', 'M1_AKTIV', 'M2_AKTIV', 0, 4, 15, 'KEINE_TAFEL_ANZEIGEN']) {
    assert.strictEqual(M.fromMDrive({ controlDisplayCID: cid }), null);
}

for (const cid of ['MODE1_INFO', 1, '1', { value: 1 }]) {
    assert.strictEqual(M.fromMDrive({ controlDisplayCID: cid, controlDisplayDrivingMode: 5 }), 'road');
}

for (const cid of ['MODE2_INFO', 2, '2', { name: 'MODE2_INFO' }]) {
    assert.strictEqual(M.fromMDrive({ controlDisplayCID: cid, controlDisplayDrivingMode: 5 }), 'sport');
}

for (const mode of ['FAHRMODUS_3_DEFAULT', 5, '5', { value: 5 }]) {
    assert.strictEqual(M.fromMDrive({ controlDisplayDrivingMode: mode }), 'track');
}

let now = 10000,
    frame;
const slowTicks = [];
const log = {
    info() {},
    warn() {},
    error(msg) {
        throw new Error(msg);
    },
};
const mMode = M.tracker(log, () => now);
const v = Object.assign({}, TH.redlineDefaults().def, {
    hud: 'on',
    hudComfortMode: 'same',
    hudIndicators: true,
    hudRoApart: true,
    hudFps: 20,
});
const listeners = [];
const settings = {
    get: (k) => v[k],
    set(k, x) {
        v[k] = x;
        for (const fn of listeners) fn(k, x);
    },
    onChange(fn) {
        listeners.push(fn);
    },
};

const data = { rpm: 2500, gear: 3, stage: 'D', speed: 50, oil: 95, coolant: 92, condition: 9 };
const src = {
    mMode,
    data: () => data,
    driveMode: () => 'comfort',
    redline: () => 6550,
    shiftPoint: () => ({ rpm: 6200, cold: false }),
    maxRpm: () => 8000,
    indicators: () => ({ turn: 'off', hold: 'holding' }),
    nav: { view: () => ({ show: turn, giveWay: false }) },
};

const interval = global.setInterval;
let hud;
try {
    // Run the real frame callback deterministically, without wall-clock sleeps.
    global.setInterval = (fn, ms) => {
        if (ms === 2000) slowTicks.push(fn);
        if (ms !== 50) return interval(fn, ms);
        frame = fn;
        return {};
    };

    const layers = (n, label) => {
        frame();
        assert.strictEqual(cr.images().length, n, label);
    };

    const open = () => Hud.start({ settings, log, dataDir: tmp.TMP }, src);

    hud = open();
    layers(4, 'unknown layout keeps the normal profile');
    assert.strictEqual(cr.asked, 0, 'no polling without MDrive display fields');
    assert.strictEqual(v.hudMMode, 'hide');
    assert.strictEqual(v.hudMEnabled, false);
    mMode.signal({ controlDisplayCID: 2 });
    layers(4, 'disabled feature keeps normal HUD in SPORT');
    assert.strictEqual(cr.asked, 0);
    mMode.signal({ controlDisplayCID: 1 });
    settings.set('hudMEnabled', true);

    cr.ready = false;
    cr.h.disconnected();
    assert.strictEqual(cr.images().length, 0, 'no cached gauge while mode still unknown');
    mMode.signal({ controlDisplayCID: 'MODE2_INFO' });
    cr.ready = true;
    cr.h.ready();
    layers(0, 'SPORT while disconnected');

    settings.set('hud', 'off');
    settings.set('hud', 'on');
    assert.strictEqual(cr.images().length, 0, 'HUD off/on retains confirmed SPORT');
    layers(0, 'hide a running HUD in SPORT');

    // A hidden overlay can still block the map by retaining its HUD claim.
    const mapId = 'robertn_waze_cluster';
    const held = () => HudClaim.others(mapId).includes('redline');
    HudClaim.standing(mapId, true);
    assert(held(), 'reserve the BMW display by default');

    settings.set('hudWithMap', 'map');
    frame();
    assert(!held(), 'respect explicit map priority in M Mode');

    settings.set('hudWithMap', 'route');
    src.nav.routing = () => true;
    frame();
    assert(!held(), 'yield to the map during a route');

    src.nav.routing = () => false;
    frame();
    assert(held(), 'reserve the BMW display again after routing');

    settings.set('hudWithMap', 'redline');
    HudClaim.standing(mapId, false);

    mMode.signal({ controlDisplayCID: 'KEINE_TAFEL_ANZEIGEN' });
    layers(0, 'card clears but SPORT persists');
    mMode.signal({ controlDisplayDrivingMode: 'FAHRMODUS_3_DEFAULT' });
    layers(0, 'TRACK confirmed');
    cr.h.target('hud', 'waiting', '', 'slot locked');
    cr.h.target('hud', 'shown', 'us');
    layers(0, 'HUD remap does not restore Redline');

    settings.set('hudMMode', 'nogauge');
    layers(2, 'TRACK shows only indicators and directions');
    assert.strictEqual(hud.corner(), 'nav');
    assert.strictEqual(hud.status(), 'HUD: custom in M Mode TRACK');

    settings.set('hudMMode', 'custom');
    layers(2, 'custom starts with the previous No gauge behaviour');
    assert(!hud.wantsIntake());

    const all = {
        boost: { visible: true },
        oil: { visible: true },
        coolant: { visible: true },
        intake: { visible: true },
        options: { hudTyreWidget: 'always' },
    };

    settings.set('hudMSetup', all);
    src.boost = () => 1.2;
    src.intake = () => 32;
    layers(3, 'custom widgets share a readout layer, no tach');

    const layerOf = (width) =>
        cr
            .images()
            .map((id) => cr.layers[id])
            .find((image) => image.iw === width);
    assert.strictEqual(layerOf(400), undefined);
    assert.strictEqual(layerOf(348).x, Hud.GLASS.x + 190);
    assert.strictEqual(layerOf(348).y, Hud.GLASS.y + 75);
    assert.strictEqual(layerOf(120).x, Hud.GLASS.x + 252);
    assert.strictEqual(layerOf(120).y, Hud.GLASS.y + 125);
    assert.strictEqual(layerOf(200).x, Hud.GLASS.x + 360);
    assert.strictEqual(layerOf(200).w, 180);
    assert(layerOf(200).y + layerOf(200).h <= Hud.GLASS.y + Hud.GLASS.h);
    assert(layerOf(348).y + layerOf(348).h <= layerOf(120).y);
    assert.strictEqual(layerOf(200).y + layerOf(200).h / 2, Hud.GLASS.y + 206);
    assert(hud.wantsIntake());

    const customN = cr.n;
    layers(3, 'steady custom frame');
    assert.strictEqual(cr.n, customN);

    settings.set('hudMSetup', {
        boost: { visible: false },
        coolant: { visible: false },
        intake: { visible: false },
        oil: { visible: true, x: 420, y: 110, size: 125 },
        signals: { visible: true, x: 340, y: 100 },
        tyres: { visible: true, x: 125, y: 115 },
    });
    layers(3, 'independent M Mode settings');
    assert.strictEqual(layerOf(105).x, Hud.GLASS.x + 420);
    assert.strictEqual(layerOf(105).y, Hud.GLASS.y + 110);
    assert.strictEqual(layerOf(120).x, Hud.GLASS.x + 340);
    assert.strictEqual(layerOf(200).x, Hud.GLASS.x + 125);
    assert.strictEqual(layerOf(200).y, Hud.GLASS.y + 115);
    assert.strictEqual(hud.wantsIntake(), false);
    assert.strictEqual(hud.corner(), 'nav');

    settings.set('hudMSetup', {
        oil: { visible: true },
        options: { hudIndicators: false, hudTyreWidget: 'off' },
    });
    layers(2, 'directions still take priority when tyres are hidden');
    src.nav.view = () => ({ show: null, giveWay: false });
    layers(1, 'custom readouts alone');
    cr.h.target('hud', 'parked', 'bmw');
    const oldFrames = cr.frames.length;
    mMode.signal({ controlDisplayCID: 1 });
    layers(3, 'ROAD restores original readout and tach');
    assert(cr.frames.length > oldFrames, 'ROAD repaints after dropping the last parked readout');
    assert(layerOf(400));
    assert(layerOf(250));
    assert(!hud.wantsIntake());
    mMode.signal({ controlDisplayCID: 2 });
    layers(1, 'SPORT restores custom readouts');

    settings.set('hudMSetup', all);
    src.tyres = { value: () => require('../../apps/redline/hud-tyres').SAMPLE };
    settings.set('hudTyreWidget', 'off');
    layers(3, 'M tyre switch independent of ROAD');
    assert.strictEqual(hud.corner(), 'tyres');
    assert.strictEqual(layerOf(200).y + layerOf(200).h / 2, Hud.GLASS.y + 206, 'psi aligns with speed');
    settings.set('hudMEnabled', false);
    layers(3, 'disable immediately restores driving profile');
    assert(layerOf(400));
    assert(!hud.wantsIntake());
    assert.strictEqual(mMode.mode(), null);
    mMode.signal({ controlDisplayCID: 2 }, false);
    assert.strictEqual(mMode.mode(), null);
    settings.set('hudMEnabled', true);
    mMode.signal({ controlDisplayCID: 2 });
    layers(3, 'enable restores saved M widgets');
    src.chip = () => ({ verdict: 'EARLY', at: Date.now() });

    settings.set('hudMSetup', {
        options: { hudChip: 'simple', hudTyreWidget: 'off', hudIndicators: false },
    });
    layers(1, 'shift alert without a gauge');
    assert(layerOf(213));
    assert(!layerOf(400));
    src.chip = () => null;
    src.downshift = (P) => (P.get('downCue') === 'always' ? 2 : 0);

    settings.set('hudMSetup', {
        options: { downCue: 'always', hudTyreWidget: 'off', hudIndicators: false },
    });
    layers(1, 'M Mode downshift arrows use the M setup');
    src.downshift = () => 0;
    settings.set('hudMMode', 'hide');
    layers(0, 'custom to hidden removes every layer');
    assert(!hud.wantsIntake());
    src.nav.view = () => ({ show: turn, giveWay: false });

    settings.set('hudMMode', 'nogauge');

    settings.set('hudMSetup', {});
    layers(2, 'reset restores the normal side positions');
    const before = cr.n;
    layers(2, 'no placeholder gauge');
    assert.strictEqual(cr.n, before);
    mMode.signal({ controlDisplayCID: 1, controlDisplayDrivingMode: 5 });
    mMode.signal({ controlDisplayDrivingMode: 0 });
    layers(4, 'ROAD arrives before the TRACK flag clears');
    const sides = cr.images().slice(0, 2);
    hud.play(3000, 'sport');
    mMode.signal({ controlDisplayCID: 2 });
    layers(2, 'SPORT drops gauge and separate readouts');
    assert.strictEqual(hud.playing(), false, 'M Mode cancels demo widgets');
    assert.deepStrictEqual(cr.images(), sides, 'same side layers in place');
    cr.h.target('hud', 'parked', 'bmw');
    settings.set('hudMMode', 'hide');
    layers(0, 'drop last side image while parked');

    settings.set('hudMMode', 'nogauge');
    const nframes = cr.frames.length;
    layers(2, 'widgets restored');
    assert(cr.frames.length > nframes, 'new widgets send pixels without waiting for target');
    settings.set('hudComfortMode', 'hide');
    layers(2, 'M Mode overrides Comfort hide');
    src.nav.view = () => ({ show: null, giveWay: false });
    src.tyres = { value: () => require('../../apps/redline/hud-tyres').SAMPLE };
    settings.set('hudTyreWidget', 'always');
    layers(2, 'tyres in place of directions');
    assert.strictEqual(hud.corner(), 'tyres');
    settings.set('hudIndicators', false);
    layers(1, 'indicators disabled');
    settings.set('hudTyreWidget', 'off');
    layers(0, 'all widgets disabled');
    settings.set('hudIndicators', true);

    src.nav.view = () => ({ show: null, giveWay: true });
    layers(0, 'BMW directions take priority');
    src.nav.view = () => ({ show: turn, giveWay: false });
    layers(2, 'widgets return after BMW directions');
    mMode.signal({ controlDisplayCID: 1 });
    layers(0, 'ROAD respects Comfort hide');
    settings.set('hudComfortMode', 'same');
    settings.set('hudMMode', 'hide');
    layers(4, 'normal Comfort restored');

    now += 2000;
    frame();
    assert.strictEqual(cr.asked, 1);
    mMode.signal({ controlDisplayCID: 2 });
    cr.h.status(road);
    layers(0, 'old status reply cannot undo a new SPORT event');
    mMode.signal({ controlDisplayCID: 1 });
    layers(4, 'ROAD restores all layers');

    cr.ready = false;
    cr.h.disconnected();
    assert.strictEqual(cr.images().length, 0, 'nothing to replay on reconnect');
    mMode.signal({ controlDisplayCID: 2 });
    cr.ready = true;
    cr.h.ready();
    layers(0, 'respect SPORT received while disconnected');

    now += 2000;
    frame();
    now += 1100;
    cr.h.status(road);
    layers(0, 'late reply discarded');
    now += 1000;
    frame();
    cr.h.status(road.replace('0 s ago', '262 s ago'));
    layers(0, 'a recent reply containing an old table is still stale');

    now += 2000;
    frame();
    cr.h.status(road);
    layers(4, 'fresh ROAD snapshot recovers without a button press');
    data.condition = 5;
    layers(0, 'ignition off');
    data.condition = 9;
    layers(4, 'normal profile pending first recognized layout');
    cr.h.status(sport);
    layers(0, 'SPORT at start');
    assert.strictEqual(mMode.mode(), 'sport');

    settings.set('hud', 'off');
    data.condition = 5;
    for (const tick of slowTicks) tick();
    assert.strictEqual(mMode.mode(), null, 'ignition clears mode even with HUD off');
    data.condition = 9;
    settings.set('hud', 'on');
    hud.stop();
    listeners.length = 0;
    src.mMode = M.tracker(log, () => now);
    src.mMode.signal({
        controlDisplayCID: 'KEINE_TAFEL_ANZEIGEN',
        controlDisplayDrivingMode: 'KEINE_AENDERUNG',
    });

    hud = open();
    frame();
    assert.strictEqual(cr.asked, 1, 'initial idle MDrive card enables layout check');
    cr.h.status(track);
    layers(0, 'TRACK at start');
    assert.strictEqual(src.mMode.mode(), 'track');
    const current = cr;

    settings.set('hud', 'test');
    assert.strictEqual(cr.images().length, 1, 'explicit test pattern');
    settings.set('hud', 'on');
    assert.strictEqual(cr, current);
    layers(0, 'return to TRACK after test');
    src.mMode.signal({ controlDisplayCID: 2 });
    now += 1500;
    frame();
    now += 600;
    cr.h.status(road.replace('0 s ago', '1 s ago'));
    layers(0, 'rounded slot age could predate SPORT at request time');
    now += 1500;
    frame();
    cr.h.status(road.replace('last slot table 0 s ago', ''));
    layers(0, 'undated table is not current');
    console.log('Redline M MODE: signal, slot table and HUD layer checks passed');
} finally {
    global.setInterval = interval;
    if (hud) hud.stop();
    TH.rmTree(tmp.TMP);
}

'use strict';
// The diagnostic link's sleep guard (kit/runtime/diag.js, kit/runtime/condition.js): nothing is sent once the head
// unit is going to sleep or the car says the customer is not in it (locked and left) for a minute.
// A parked car's sleep errors in the body module (801C16, 8040C6) came from apps that kept asking. Node 8 compatible.
const assert = require('assert');
const path = require('path');
const { Diag } = require(path.join(__dirname, '..', 'runtime', 'diag'));
const C = require(path.join(__dirname, '..', 'runtime', 'condition'));

function fakeSignals() {
    const s = { calls: 0, watches: {}, holdPolls: (fn) => { s.held = fn; } };
    s.proxy = async () => ({});
    s.on = async () => {};
    s.onAvailable = async (p, fn) => fn(true);
    s.call = async () => { s.calls++; return 'NO_ERROR'; };
    s.watch = async (iface, inst, handlers) => { s.watches[iface + '@' + inst] = handlers; return { shutdown() {} }; };
    s.feed = (iface, inst, field, v) => s.watches[iface + '@' + inst][field](v);
    s.car = (field, v) => s.feed('de.bmw.infrastructure.VehicleCondition', '1', field, v);
    s.power = (v) => s.feed('de.bmw.infotainment.lifecycle.lifecycle.Lifecycle', 'Front', 'powerStateDetailed', v);
    return s;
}
const logs = [];
const log = { info: (m) => logs.push(m), warn: (m) => logs.push('W ' + m), error() {} };
let checks = 0;
const ok = (c, m) => { checks++; assert.ok(c, m); };

(async () => {
    const sig = fakeSignals();
    const d = await new Diag(sig, log).init();
    const ask = () => d.physical(0x12, 0x22, [0xF4, 0x0C], 5);
    const sent = async () => { const n = sig.calls; await ask(); return sig.calls - n; };
    const age = (k) => { d[k] = Date.now() - 61000; };

    ok(await sent() === 1, 'nothing said: sent as before');

    // the car locked and left: sent for the first minute (an app hands back what it holds), then nothing
    sig.car('VehicleCondition', { statusConditionVehicle: 'PARKEN_BN_IO' });
    ok(await sent() === 1, 'parked: still sent within the grace');
    age('parkedSince');
    ok(await sent() === 0 && (await ask()) === null, 'parked a minute: not sent, no reply');
    ok((await d.functional(0x22, [0xF1, 0x50])).size === 0 && sig.calls === 2, 'functional: no replies, nothing sent');
    ok(sig.held() === true, 'an app\'s re-reads of signals held too');
    ok(logs.filter((m) => /the car is locked and left, nothing sent/.test(m)).length === 1, 'logged once');
    sig.car('VehicleCondition', { statusConditionVehicle: 'WOHNEN' });
    ok(await sent() === 1 && !sig.held(), 'someone in the car again: sent');
    ok(logs.some((m) => /the car is in use again \(\d+ requests held meanwhile\)/.test(m)), 'the held requests counted in the log');

    // the copy without a CRC alone does it too (some cars send only that one)
    sig.car('vehicleConditionNoCrc', { statusConditionVehicle: 'STANDFUNKTIONEN_KUNDE_NICHT_IM_FZG' });
    age('parkedSince');
    ok(await sent() === 0, 'vehicleConditionNoCrc: parked');
    sig.car('vehicleConditionNoCrc', { statusConditionVehicle: 'PRUEFEN_ANALYSE_DIAGNOSE' });
    ok(await sent() === 1, 'the ignition on (diagnosis, standing): sent');

    // never guessed: the partial networks alone don't stop anything
    sig.car('VehicleCondition', { controlBasePartialNetworks: 'KEINE_KOMMUNIKATION' });
    d.parkedSince = 0;
    ok(await sent() === 1 && !d.parkedSince, 'partial networks only: not taken for parked');

    // the head unit off (nobody using it), the car's state not ignition: nothing after the grace; on again: sent
    sig.car('VehicleCondition', { statusConditionVehicle: 'WOHNEN' });
    sig.power('COMMUNICATION_MODE_USER_OFF');
    ok(await sent() === 1, 'head unit off: still sent within the grace');
    age('offSince');
    ok(await sent() === 0, 'head unit off a minute (someone in, ignition off): not sent');
    sig.car('VehicleCondition', { statusConditionVehicle: 'FAHREN' });
    ok(await sent() === 1, 'the screen off while driving (state 10): sent');
    sig.car('VehicleCondition', { statusConditionVehicle: 'PRUEFEN_ANALYSE_DIAGNOSE' });
    ok(await sent() === 1, 'the screen off with the ignition on (state 7): sent');
    sig.car('VehicleCondition', { statusConditionVehicle: 'WOHNEN' });
    ok(await sent() === 0, 'ignition off again: not sent');
    sig.power('FULL_ON_USER_ON');
    ok(await sent() === 1, 'head unit on: sent');
    sig.power(255);
    ok(!d.offSince && await sent() === 1, 'an invalid power mode changes nothing');
    sig.power({ powerStateDetailed: 'SLEEPDELAY_MODE_USER_OFF' });
    age('offSince');
    ok(await sent() === 0, 'sleep delay (as a struct): not sent');

    const clock = Date.now;
    let now = clock();
    Date.now = () => now;
    try {
        const state = (field, value) => sig.car(field, { statusConditionVehicle: value });
        state('VehicleCondition', 10);
        ok(await sent() === 0, 'sleep delay overrides the last driving state');
        sig.power(50);
        ok(await sent() === 1, 'leaving sleep delay with the screen still off: driving resumes');
        sig.power('POWERDOWN_MODE_USER_OFF');
        ok(await sent() === 0, 'power down after communication mode does not restart the grace');
        sig.power('FULL_ON_USER_ON');
        ok(await sent() === 1, 'wake after power down');

        state('VehicleCondition', 12);
        state('vehicleConditionNoCrc', 12);
        state('VehicleCondition', 15);
        sig.power('SLEEPDELAY_MODE_USER_OFF');
        now += 59999;
        ok(await sent() === 1, 'sleep delay leaves time to hand back control');
        sig.power({ value: 0 });
        now += 1;
        ok(await sent() === 0, 'asleep for a minute with a silent second copy');
        const calls = sig.calls;
        ok((await d.functional(0x22, [0xF1, 0x50], { maxMs: 5 })).size === 0 && sig.calls === calls, 'asleep: no broadcast');
        for (const mode of [7, 'SHUTDOWN_MODE_USER_OFF', 47]) {
            sig.power(50);
            sig.power(mode);
            sig.power(255);
            ok(await sent() === 0, 'ignition cannot override ' + mode);
        }
        sig.power(99);
        sig.power(9);
        now += 59999;
        const call = sig.call;
        let attempts = 0;
        sig.call = async () => { attempts++; now++; return 'BUSY'; };
        const verdict = await d.send(0x12, 0x22, [0xF4, 0x0C], { retryBaseMs: 1 });
        sig.call = call;
        ok(verdict === 'BUSY' && attempts === 1, 'a busy request cannot retry past the sleep grace');
        sig.power('COMMUNICATION_MODE_USER_OFF');
        state('VehicleCondition', 12);
        state('vehicleConditionNoCrc', 12);
        state('VehicleCondition', 15);
        now += 5000;
        ok(await sent() === 1, 'the other copy still reports ending drive readiness');
        state('vehicleConditionNoCrc', 'SIGNAL_UNBEFUELLT');
        now += 2000;
        ok(await sent() === 1, 'brief loss of both signals');
        state('vehicleConditionNoCrc', 15);
        now += 1100;
        ok(await sent() === 0, 'repeated unavailable signals cannot extend the ignition exception');
        state('VehicleCondition', 12);
        ok(await sent() === 1, 'the same state can return on either copy');
        state('VehicleCondition', 15);
        now += 3100;
        ok(await sent() === 0, 'a single reporting copy can also go unavailable');
        sig.power('FULL_ON_USER_ON');
        ok(await sent() === 1, 'an unavailable state alone does not block diagnostics');
        state('VehicleCondition', 2);
        now += 5000;
        ok(await sent() === 1, 'a parked car still has time to hand back control');
        now += 60000;
        state('VehicleCondition', 15);
        ok(await sent() === 0, 'an unavailable signal cannot clear a parked state');
    } finally { Date.now = clock; }

    // the values
    ok(C.powerOn('ENTERTAINMENT_MODE_USER_ON') === true && C.powerOn(99) === true && C.powerOn('GOODBYE_SCREEN') === true, 'power: on modes');
    ok(['SLEEP_MODE_ALL_OFF', 'POWERDOWN_MODE_USER_OFF', 'FLASH_MODE_USER_OFF', 'FETRAWE_USER_OFF', 50].every((x) => C.powerOn(x) === false), 'power: off modes');
    ok(C.powerOn('SIGNAL_INVALID') === undefined && C.powerOn(123) === undefined && C.powerOn(undefined) === undefined, 'power: invalid');
    ok([1, 2, 3].every(C.isParked) && ![5, 7, 8, 10, 12, undefined].some(C.isParked), 'parked: 1-3 only');

    // a link on signals without watch() (tests, the preview): no guard, sent as before
    const bare = fakeSignals(); delete bare.watch;
    const d2 = await new Diag(bare, log).init();
    await d2.physical(0x12, 0x22, [0xF4, 0x0C], 5);
    ok(bare.calls === 1, 'no watch(): sent');

    console.log('diag sleep guard: ' + checks + ' checks passed');
})().catch((e) => { console.log('FAIL ' + (e.stack || e)); process.exit(1); });

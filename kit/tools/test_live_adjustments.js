'use strict';

// Live Adjustments tune functions against in-memory DMEs, per "Tuning software" setting: Off, MHD
// (echo), BM3 (synthetic ROM, memory + read-back), the wrong tune and an untuned DME. No SDK, vehicle or capture needed:
//   node kit/tools/test_live_adjustments.js

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { TuneControl } = require('../../apps/live_adjustments/tune');
const { parseTune } = require('../../apps/live_adjustments/mhd');
const { XDriveControl } = require('../../apps/live_adjustments/xdrive');

function dme(kind) {
    const calls = [];
    const memory = { D001D006: [1, 1], D001D099: [0], D001D116: Array(24).fill(0) };   // BM3 ROM 011000 layout
    const mhd = { map: 0, rom: [0x08, 0, 0, 0x5C, 0x64, 0x14, 0x6E, 0x06], cal: [0x0D, 0, 0, 1, 2, 3, 4, 5],       // MHD's active map in the DME's memory
        name: 'x1 v1.0 stg1 91_95 - 93 100 - E30 60 - 95 80-1', mute: false };
    let inflight = 0;
    const physical = async (target, sid, data) => {
        // one_unit.js: the engine unit's index, and whether a second one answers (not in calls)
        if (sid === 0x22 && data[0] === 0xF1 && data[1] === 0x50) {
            d.asked.push(target);
            const r = target === 0x12 ? d.master : d.second;
            return typeof r === 'function' ? r() : r;
        }
        assert.strictEqual(target, 0x12);
        calls.push([sid].concat(data).map((b) => b.toString(16).padStart(2, '0')).join(' '));
        d.maxInflight = Math.max(d.maxInflight, ++inflight);
        await new Promise(setImmediate);                                // the DME answers later
        inflight--;
        const addr = () => Buffer.from(data.slice(1, 5)).toString('hex').toUpperCase();
        if (kind === 'bm3') {
            if (sid === 0x2C) return [0x6C, data[0], 0xF3, 0x01];
            if (sid === 0x22) {
                const marker = Buffer.alloc(255);
                marker.write('BM3_R#011000#');
                return [0x62, 0xF3, 0x01].concat(Array.from(marker));
            }
            if (sid === 0x23) return [0x63].concat(memory[addr()].slice(0, data[5]));
            if (sid === 0x3D) { memory[addr()] = data.slice(6); return [0x7D]; }
            if (sid === 0x2E) return [0x6E].concat(data.slice(0, 2));
        }
        if (sid === 0x2C) return [0x7F, 0x2C, 0x33];                    // no BM3 ROM (as on an MHD car)
        if (kind === 'mhd' && sid === 0x2F) { if (data[0] === 1) mhd.map = data[1]; return [0x6F].concat(data); }  // MHD-style: echo
        if (kind === 'mhd' && sid === 0x22 && data[0] === 0xF1 && data[1] === 0x01) return [0x62, 0xF1, 0x01].concat(Array(17).fill(1), mhd.rom, mhd.cal);
        if (kind === 'mhd' && sid === 0x31) return mhd.mute ? null : [0x71].concat(data.slice(0, 3), Array(60).fill(0x5F), [...Buffer.from(mhd.name.padEnd(64, '\0'))]);
        if (kind === 'mhd' && sid === 0x23) return addr() === 'B00060FD' ? [0x63, mhd.map] : [0x7F, 0x23, 0x31];
        return [0x7F, sid, 0x31];                                       // untuned: requestOutOfRange
    };
    // the app's DiagLink, reduced to what tune.js uses
    const link = {
        available: true,
        onAvailable() {},
        diag: { available: true, physical },
        async sendToDme(sid, data) {
            const r = await physical(0x12, sid, data);
            if (!r || !r.length) return { ok: false, reason: 'timeout' };
            if (r[0] === 0x7F) return { ok: false, nrc: r[2], reason: 'NRC ' + r[2].toString(16) };
            return { ok: true, sid: r[0], data: r.slice(1) };
        },
    };
    const d = { calls, memory, mhd, link, maxInflight: 0, asked: [], master: [0x62, 0xF1, 0x50, 0x0F, 0x26, 0xE8], second: null };
    return d;
}

async function setup(kind, tuner, available, rpm) {
    const d = dme(kind);
    if (available === false) d.link.available = false;
    const ctx = { settings: { get: (k) => (k === 'tuner' ? tuner : undefined) },
        log: { info() {}, warn() {}, error() {} }, spec: { config: { bm3MarkerAddress: '807FFE50' } } };
    const engine = { value: rpm === undefined ? 800 : rpm, rpm() { return this.value; } };   // engine running by default
    const tune = new TuneControl(ctx, engine);
    await tune.start(d.link);
    return { tune, d, ctx, engine };
}
const NONE = { map: false, cooling: false, burbles: false, asd: false, valet: false };

// A DSC (0x29) that behaves as on ezl0l's G22: DBE1 reads 0 with the engine off, the write is
// accepted only with the engine off, and the value holds until the ignition is cycled.
function dsc(kind) {
    // front: ezl0l's AWD sample; its requested-torque qualifier (last byte) follows the written value
    // (00 20 active, 00 E8 switched off, as in his logs) unless a test sets st.front itself
    const st = { calls: [], engine: false, lmv: 1, written: false, session: 1, front: null };
    const front = () => st.front || [0x00, 0x9E, 0x00, 0x02, 0x00, 0x98, 0x00, st.lmv ? 0x20 : 0xE8];
    // g01: a G01 X3 M40i (DSC_G30N 0F2850, LMV 0F29E0) as measured: the write is taken with the
    // engine running too, DBE1 reads the value with the engine off as well, 01 brings xDrive back
    const g01 = kind === 'g01';
    const physical = async (target, sid, data, timeoutMs, accept) => {
        const req = [sid].concat(data).map((b) => b.toString(16).padStart(2, '0')).join(' ');
        st.calls.push((target === 0x29 ? 'dsc ' : target === 0x19 ? 'lmv ' : target === 0x39 ? 'vip ' : 'other ') + req);
        let r;
        // G05 xDrive45e (issue #52): IB_G05 at 0x29 answers DBE1 but it does nothing; VIP_G05 at 0x39
        // g05ice: a diesel X5 (IB_G05 0F2500, VIP_G05 0F2520) as measured: the VIP takes the job only with the engine
        // off and the ignition on; the engine running gets NRC 33
        const g05 = kind === 'g05' || kind === 'g05vip33' || kind === 'g05ice';
        if (g05 && target === 0x29 && sid === 0x22 && data[0] === 0xF1) r = [0x62, 0xF1, 0x50, 0x00, 0x0F, 0x25, 0x00];
        else if (g05 && target === 0x39 && sid === 0x22 && data[0] === 0xF1) r = [0x62, 0xF1, 0x50, 0x00, 0x0F, 0x25, kind === 'g05ice' ? 0x20 : 0x30];
        else if (g05 && target === 0x39 && sid === 0x22 && data[0] === 0xDB && data[1] === 0x44) r = [0x62, 0xDB, 0x44, st.vip === undefined ? 1 : st.vip];
        else if (g05 && target === 0x39 && sid === 0x2E && data[0] === 0xDB && data[1] === 0x2F) {
            if (kind === 'g05vip33' || (kind === 'g05ice' && st.engine)) r = [0x7F, 0x2E, 0x33];
            else if (kind === 'g05ice') { st.vip = data[2]; r = [0x6E, 0xDB, 0x2F]; }
            else if (!st.engine) r = [0x7F, 0x2E, 0x22];
            else { st.vip = data[2]; r = [0x6E, 0xDB, 0x2F]; }
            if (r[0] === 0x6E && st.vipToLmv) st.lmv = data[2];     // a transfer case whose qualifier follows the VIP write
        } else if (target === 0x39 && sid === 0x22 && data[0] === 0xF1) r = [0x62, 0xF1, 0x50, 0x00, 0x0F, 0x25, 0x30];  // G22: VIP_G05 too
        else if (target === 0x19 && sid === 0x22 && data[0] === 0xF1 && data[1] === 0x50) r = kind === 'nolmv' ? [0x7F, 0x22, 0x31] : [0x62, 0xF1, 0x50, 0x00, 0x0F, g01 ? 0x29 : 0x21, g01 ? 0xE0 : 0x80];
        else if (target === 0x19 && sid === 0x22 && data[0] === 0xDB && data[1] === 0x32 && st.refuse32) throw new Error('transport refused: APP_REQUEST_TEMPORARILY_NOT_ACCEPTED');
        else if (target === 0x19 && sid === 0x22 && data[0] === 0xDB && data[1] === 0x32) r = kind === 'nolmv' ? [0x7F, 0x22, 0x31] : [0x62, 0xDB, 0x32].concat(front());
        else if (target !== 0x29) r = [0x7F, sid, 0x11];
        else if (kind === 'none') r = [0x7F, sid, 0x31];
        else if (sid === 0x22 && data[0] === 0xF1 && data[1] === 0x50) r = [0x62, 0xF1, 0x50, 0x00, 0x0F, g01 ? 0x28 : 0x25, g01 ? 0x50 : 0x10];
        else if (sid === 0x22 && data[0] === 0xDB && data[1] === 0xE1) r = [0x62, 0xDB, 0xE1, st.engine || g01 ? st.lmv : 0];
        else if (sid === 0x10) {
            if (kind === 'nosession') r = [0x7F, 0x10, 0x22];
            else { st.session = data[0]; r = [0x50, data[0], 0x00, 0x32, 0x01, 0xF4]; }
        } else if (sid === 0x2E && data[0] === 0xDB && data[1] === 0xE1) {
            if ((kind === 'session' || kind === 'nosession' || kind === 'session7e') && st.session !== 3) r = [0x7F, 0x2E, kind === 'session7e' ? 0x7E : 0x7F];
            else if (kind === 'refuse' || (st.engine && !g01)) r = [0x7F, 0x2E, st.engine ? 0x33 : 0x22];
            else if (kind === 'dsc33') r = [0x7F, 0x2E, 0x33];      // G26 outside diagnostic mode (issue #63)
            else { st.lmv = data[2]; st.written = true; r = [0x6E, 0xDB, 0xE1]; }
        } else r = [0x7F, sid, 0x31];
        if (accept) assert(accept(r), 'reply filter rejects the answer to ' + req);
        return r;
    };
    st.link = { available: true, diag: { available: true, physical } };
    return st;
}

/** The PIN in front of the Engine Map tab (pin.js): choose, confirm, unlock, wrong tries, off only with the PIN. */
function pinChecks() {
    const { PinLock, WAIT_MS } = require('../../apps/live_adjustments/pin');
    const vals = { mapPin: false, mapPinCode: {} };
    let clock = 1000;
    let pin = null;
    const set = (k, v) => { vals[k] = v; pin.settingChanged(k, v); };
    pin = new PinLock({ get: (k) => vals[k], set, now: () => clock });
    const type = (d) => String(d).split('').forEach((c) => pin.digit(Number(c)));
    assert.strictEqual(pin.locked(), false, 'locked with the setting off');
    set('mapPin', true);
    assert.strictEqual(pin.locked(), true);
    assert.strictEqual(pin.view().mode, 'choose');
    type('1234'); assert.strictEqual(pin.view().mode, 'again');
    type('9999'); assert.strictEqual(pin.view().mode, 'choose', 'two different PINs were taken');
    type('1234'); type('1234');
    assert.strictEqual(pin.locked(), false, 'not open after choosing');
    assert(vals.mapPinCode.hash && !JSON.stringify(vals.mapPinCode).includes('1234'), 'the PIN is saved as it was typed');
    pin.lock();
    assert.strictEqual(pin.locked(), true, 'still open after leaving the screen');
    type('12'); pin.back(); type('235');            // 1235: wrong
    assert.strictEqual(pin.locked(), true, 'Delete did not take the digit back');
    assert(/4 tries left/.test(pin.view().msg));
    assert.strictEqual(pin.view('Burbles').title, 'Burbles is locked');
    type('1234'); assert.strictEqual(pin.locked(), false, 'the right PIN did not open it');
    pin.lock();
    for (let i = 0; i < 5; i++) type('0000');
    assert(pin.view().wait > 0, 'no wait after 5 wrong PINs');
    type('1234'); assert.strictEqual(pin.locked(), true, 'taken during the wait');
    clock += WAIT_MS + 1;
    type('1234'); assert.strictEqual(pin.locked(), false);
    // off while locked: back on until the PIN; off while open: at once
    pin.lock();
    set('mapPin', false);
    assert.strictEqual(vals.mapPin, true, 'turned off without the PIN');
    assert.strictEqual(pin.view().title, 'Enter the PIN to turn the lock off');
    type('1234');
    assert.strictEqual(vals.mapPin, false);
    assert.deepStrictEqual(vals.mapPinCode, {}, 'the PIN outlived the lock');
    set('mapPin', true); type('5555'); type('5555');
    set('mapPin', false);
    assert.strictEqual(vals.mapPin, false, 'open: not off at once');
    assert.deepStrictEqual(vals.mapPinCode, {});
}

/** cancel_hold.js: the cruise Cancel key held 4 s, seen in the BDC's key status (read only), toggles xDrive. */
async function cancelHoldChecks() {
    const { CancelHold } = require('../../apps/live_adjustments/cancel_hold');
    const rig = (values) => {
        let clock = 0, fired = 0, armed = true, open = true, busy = false;
        const listeners = [], vals = Object.assign({}, values), calls = [];
        const settings = { get: (k) => vals[k], set: (k, v) => { vals[k] = v; listeners.forEach((fn) => fn(k, v)); }, onChange: (fn) => listeners.push(fn) };
        const link = { available: true, read: async (addr, did) => { calls.push([addr, did]); return null; } };
        const quiet = { info() {}, warn() {}, error() {} };
        const h = new CancelHold({ log: quiet, settings }, { fire: () => { fired++; }, armed: () => armed, window: () => open, quiet: () => busy, now: () => clock, link, setTimer: () => null });
        h.start();
        const feed = async (bytes, ms) => { clock += ms === undefined ? 250 : ms; h.onReply(bytes); await Promise.resolve(); await Promise.resolve(); };
        return { h, vals, calls, feed, fired: () => fired, setArmed: (a) => { armed = a; }, setOpen: (o) => { open = o; }, setBusy: (b) => { busy = b; } };
    };
    const E4B4 = (changes) => { const b = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFD, 0xFD, 0xFD, 0, 0, 0]; Object.keys(changes || {}).forEach((i) => { b[i] = changes[i]; }); return [0x62, 0xE4, 0xB4].concat(b); };
    const D081 = (changes) => { const b = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; Object.keys(changes || {}).forEach((i) => { b[i] = changes[i]; }); return [0x62, 0xD0, 0x81].concat(b); };

    // Off (default): the BDC is not read at all
    let r = rig({});
    await r.h.poll();
    assert.deepStrictEqual(r.calls, [], 'setting off: the BDC was read');

    // BDC_G05: D081 refused -> E4B4; Cancel (STAT_FGR_OFF, byte 5) held 4 s fires once, no learning
    r = rig({ xdriveWheel: 'on' });
    await r.h.poll();
    assert(r.calls.every((c) => c[0] === 0x40), 'only the BDC is asked');
    r.h.onReply([0x7F, 0x22, 0x31]);
    r.calls.length = 0; await r.h.poll();
    assert.deepStrictEqual(r.calls[r.calls.length - 1], [0x40, 0xE4B4], 'E4B4 after D081 was refused');
    await r.feed(E4B4());                                                    // idle
    for (let i = 0; i < 12; i++) await r.feed(E4B4({ 5: 1 }));              // 3 s
    await r.feed(E4B4());
    assert.strictEqual(r.fired(), 0, 'a 3 s hold fired');
    for (let i = 0; i < 18; i++) await r.feed(E4B4({ 5: 1 }));              // 4.25 s
    assert.strictEqual(r.fired(), 1, 'a 4 s hold did not fire');
    for (let i = 0; i < 30; i++) await r.feed(E4B4({ 5: 1 }));
    assert.strictEqual(r.fired(), 1, 'one fire per hold');
    await r.feed(E4B4());
    for (let i = 0; i < 20; i++) await r.feed(E4B4({ 15: 1 }));             // LIM: the limiter, not used
    assert.strictEqual(r.fired(), 1, 'LIM fired');
    r.h.onReply(null);
    assert.strictEqual(r.h.supported, true, 'a missed reply changed the state');

    // ignition off or moving: not read, a hold in progress is dropped; back on: read again
    await r.feed(E4B4());
    for (let i = 0; i < 8; i++) await r.feed(E4B4({ 5: 1 }));               // 2 s held...
    r.setOpen(false); r.calls.length = 0; await r.h.poll();
    assert.deepStrictEqual(r.calls, [], 'ignition off / moving: the BDC was read');
    assert(/ignition on, car stationary/.test(r.h.view().text), r.h.view().text);
    r.setOpen(true); await r.h.poll();
    assert.deepStrictEqual(r.calls[r.calls.length - 1], [0x40, 0xE4B4], 'stationary again: not read');
    for (let i = 0; i < 9; i++) await r.feed(E4B4({ 5: 1 }));               // ...2.25 s more: not 4 s in one go
    assert.strictEqual(r.fired(), 1, 'a hold split by a pause fired');
    r.setOpen(false); r.h.settings.set('xdriveWheel', 'learn'); r.calls.length = 0; await r.h.poll();
    assert.deepStrictEqual(r.calls, [], 'learning with the ignition off: the BDC was read');
    r.h.settings.set('xdriveWheel', 'on'); r.setOpen(true);

    // an xDrive read or write of this app is out (#318: the transport takes one request at a time): not read
    r.setBusy(true); r.calls.length = 0; await r.h.poll();
    assert.deepStrictEqual(r.calls, [], 'the BDC was read while an xDrive request was out');
    r.setBusy(false); await r.h.poll();
    assert(r.calls.length > 0, 'not read again after the xDrive request');

    // xDrive (experimental) off: not read
    r.setArmed(false); r.calls.length = 0; await r.h.poll();
    assert.deepStrictEqual(r.calls, [], 'xDrive off: the BDC was read');

    // the exhaust flap's shortcut (#342): read with the ignition on even while moving and with xDrive off; the hold
    // fires the flap, never xDrive
    {
        let clock = 0, flap = 0, xd = 0, ign = true;
        const vals = { xdriveWheel: 'flap' }, calls = [];
        const settings = { get: (k) => vals[k], set: (k, v) => { vals[k] = v; }, onChange: () => {} };
        const link = { available: true, read: async (addr, did) => { calls.push([addr, did]); return null; } };
        const f = new CancelHold({ log: { info() {}, warn() {}, error() {} }, settings }, { fire: () => { xd++; }, fireFlap: () => { flap++; },
            armed: () => false, window: () => false, flapWindow: () => ign, now: () => clock, link, setTimer: () => null });
        await f.poll();
        assert(calls.length > 0, 'flap: the BDC was not read while moving with xDrive off');
        const feed = async (b) => { clock += 250; f.onReply(b); await Promise.resolve(); await Promise.resolve(); };
        f.onReply([0x7F, 0x22, 0x31]);
        await feed(E4B4());
        for (let i = 0; i < 18; i++) await feed(E4B4({ 5: 1 }));
        assert.strictEqual(flap, 1, 'flap: a 4 s hold did not fire the flap');
        assert.strictEqual(xd, 0, 'flap: the hold fired xDrive');
        assert(/exhaust flap/.test(f.view().text) || f.downAt, f.view().text);
        // the setting's 2 s: fires at 2 s, not before
        vals.xdriveWheelHold = '2'; clock += 10000; await feed(E4B4());
        for (let i = 0; i < 8; i++) await feed(E4B4({ 5: 1 }));
        assert.strictEqual(flap, 1, 'flap: 2 s: fired too soon');
        await feed(E4B4({ 5: 1 }));
        assert.strictEqual(flap, 2, 'flap: a 2 s hold did not fire the flap');
        await feed(E4B4()); assert(/Hold Cancel 2 s/.test(f.view().text), f.view().text);
        ign = false; calls.length = 0; await f.poll();
        assert.deepStrictEqual(calls, [], 'flap: the BDC was read with the ignition off');
        assert(/ignition on$/.test(f.view().text), f.view().text);
    }

    // BDC_G11 (D081): learned once - the field that goes back on release; a latched one is left out
    r = rig({ xdriveWheel: 'learn' });
    await r.feed(D081());
    for (let i = 0; i < 8; i++) await r.feed(D081({ 3: 1, 12: 2 }));
    await r.feed(D081({ 12: 2 }));
    assert.strictEqual(r.vals.xdriveWheelKey, 'D081:3=01');
    assert.strictEqual(r.vals.xdriveWheel, 'on', 'learning switches the hold on');

    // a BDC that refuses both: says so and stops asking; a settings change looks again
    r = rig({ xdriveWheel: 'on' });
    r.h.onReply([0x7F, 0x22, 0x31]); r.h.onReply([0x7F, 0x22, 0x31]);
    assert.strictEqual(r.h.supported, false);
    assert(/does not report/.test(r.h.view().text), r.h.view().text);
    r.calls.length = 0; await r.h.poll();
    assert.deepStrictEqual(r.calls, [], 'refused: asked again');
    r.h.settings.set('xdriveWheel', 'learn');
    assert.strictEqual(r.h.supported, null, 'a settings change did not look again');

    // read only: the module talks to the car through the kit's ReadOnlyDiag only
    const src = fs.readFileSync(path.join(__dirname, '../../apps/live_adjustments/cancel_hold.js'), 'utf8');
    assert(/require\('\.\/kit\/readonly-diag'\)/.test(src) && !/require\('\.\/(kit\/diag|diaglink|controller)'\)/.test(src), 'cancel_hold.js is not read only');
}

async function xdriveChecks() {
    let clock = 100000;
    const mk = async (setting, kind, live, decorate) => {
        const d = dsc(kind);
        if (decorate) d.link.diag.physical = decorate(d.link.diag.physical);
        const events = [], lines = [];
        const ctx = { spec: { version: 'test-version' },
            settings: { get: (k) => (k === 'xdrive' ? setting : undefined) },
            log: { info(line) {
                lines.push(line);
                const prefix = 'xdrive-diagnostic ';
                if (line.indexOf(prefix) === 0) events.push(JSON.parse(line.slice(prefix.length)));
            }, warn() {}, error() {} } };
        const car = { v: Object.assign({ rpm: 0, speed: 0, stage: 'P', demo: false }, live), data() { return Object.assign({}, this.v); } };
        const x = new XDriveControl(ctx, car, () => clock);
        await x.start(d.link);
        return { x, d, car, events, lines };
    };
    const writes = (d) => d.calls.filter((c) => c.startsWith('dsc 2e'));

    // Off (default) and unknown values: nothing at all is sent, no tab, a press does nothing
    for (const v of [undefined, 'off', 'yes']) {
        const s = await mk(v, 'g22');
        await s.x.requestOff(); await s.x.requestOff(); s.x.tick();
        assert.deepStrictEqual(s.d.calls, [], 'xdrive ' + v + ' sent something');
        assert.strictEqual(s.x.view().enabled, false);
    }

    // On: identification and DBE1 are reads only; the variant is the tested DSC_G20
    let s = await mk('on', 'g22');
    assert.deepStrictEqual(s.d.calls, ['dsc 22 f1 50', 'dsc 22 db e1', 'lmv 22 f1 50']);
    assert.strictEqual(s.x.view().index, '0F2510');
    assert.strictEqual(s.x.view().tested, true);
    assert.strictEqual(s.x.view().lmvIndex, '0F2180');              // transfer case identified (read only)
    assert.strictEqual(s.x.view().lmvName, 'LMV-G ATC13');
    assert.strictEqual(s.x.view().mode, 'UNKNOWN');                 // engine off: DBE1 = 0 means nothing

    // two presses: the first only asks, the second sends the one write
    await s.x.requestOff();
    assert.deepStrictEqual(writes(s.d), []);
    assert.strictEqual(s.x.view().confirming, true);
    await s.x.requestOff();
    assert.deepStrictEqual(writes(s.d), ['dsc 2e db e1 00']);
    assert.strictEqual(s.x.noteType, 'go');
    // the transfer case is read at once after the accepted write: its qualifier (.. 00 E8) says off
    assert.strictEqual(s.x.view().mode, 'RWD');
    assert.strictEqual(s.x.view().modeFrom, 'lmv');
    assert.strictEqual(s.events.filter((e) => e.event === 'command_accepted').pop().physicalEffect, 'verified_by_lmv');
    // engine started in the same ignition cycle: DBE1 read 0, the LMV still says off -> RWD
    s.car.v.rpm = 700; s.d.engine = true; clock += 5000;
    await s.x.tick();
    assert.strictEqual(s.x.view().mode, 'RWD');
    // ignition cycled (the DSC is back to 1, the LMV qualifier back to 20): AWD, the request is forgotten
    s.d.lmv = 1; clock += 5000;
    await s.x.tick();
    assert.strictEqual(s.x.view().mode, 'AWD');
    assert.strictEqual(s.x.requested, false);
    // no "xDrive on" on a DSC_G20: not measured there, the button is not offered and a press sends nothing
    assert.strictEqual(s.x.view().onAvailable, false);
    await s.x.requestOn(); await s.x.requestOn();
    assert(!s.d.calls.some((c) => /^dsc (11|2e db e1 01|31|2f)/.test(c)), 'xDrive sent something besides the one write: ' + s.d.calls);
    // polling: DBE1 not more often than every 4 s
    const dbe1 = () => s.d.calls.filter((c) => c === 'dsc 22 db e1').length;
    const n = dbe1();
    await s.x.tick(); clock += 1000; await s.x.tick();
    assert.strictEqual(dbe1(), n);

    // front-axle torque from the LMV: every second with the engine running, decoded as BMW's LMV_MOMENT
    // (ezl0l's AWD sample 00 9E 00 02 00 98 00 20 = 39.5 Nm actual / 38.0 Nm requested)
    s.car.v.speed = 9; clock += 1000;
    await s.x.tick();
    assert.deepStrictEqual(s.x.view().torque, { actual: 39.5, requested: 38 });
    assert.strictEqual(s.x.view().peakRequested, 38);
    s.d.front = [0xFF, 0xFE, 0x00, 0x02, 0x00, 0x00, 0x00, 0xE8]; clock += 1000;   // xDrive off: -0.5 / 0.0
    await s.x.tick();
    assert.deepStrictEqual(s.x.view().torque, { actual: -0.5, requested: 0 });
    assert.strictEqual(s.x.view().peakRequested, 38);                // the peak stays
    const lmvReads = s.d.calls.filter((c) => c.startsWith('lmv ')).length;
    await s.x.tick();                                                // within the second: no read
    assert.strictEqual(s.d.calls.filter((c) => c.startsWith('lmv ')).length, lmvReads);
    assert(s.d.calls.filter((c) => c.startsWith('lmv ')).every((c) => c === 'lmv 22 db 32' || c === 'lmv 22 f1 50'),
        'the LMV only gets reads (variant, torque)');
    // engine off: the transfer case is still read (its qualifier gives the mode), the Nm are not shown
    s.car.v.rpm = 0; s.car.v.speed = 0; clock += 5000;
    const before = s.d.calls.filter((c) => c.startsWith('lmv ')).length;
    await s.x.tick();
    assert.strictEqual(s.d.calls.filter((c) => c.startsWith('lmv ')).length, before + 1);
    assert.strictEqual(s.x.view().torque, null);
    assert.strictEqual(s.x.view().mode, 'RWD');                     // .. 00 E8 from st.front

    // an LMV that refuses the torque read (engine running): asked once, then left alone
    s = await mk('on', 'nolmv', { rpm: 800 });
    clock += 5000; await s.x.tick(); clock += 5000; await s.x.tick();
    assert.strictEqual(s.d.calls.filter((c) => c === 'lmv 22 db 32').length, 1);
    assert.strictEqual(s.x.view().torqueOk, false);
    // torque is read only on an xDrive car (the DSC answered DBE1)
    s = await mk('on', 'none', { rpm: 800 });
    clock += 5000; s.x.tick();
    assert(!s.d.calls.some((c) => c.startsWith('lmv ')));

    // a DSC that takes the write only in the extended session: 10 03, then the same write once more
    for (const kind of ['session', 'session7e']) {
        s = await mk('on', kind);
        await s.x.requestOff(); await s.x.requestOff();
        assert.deepStrictEqual(s.d.calls.filter((c) => /^dsc (2e|10)/.test(c)), ['dsc 2e db e1 00', 'dsc 10 03', 'dsc 2e db e1 00'], kind);
        assert.strictEqual(s.x.view().mode, 'RWD', kind);
        assert.strictEqual(s.x.noteType, 'go');
    }
    // the session is refused: no second write, the note says why
    s = await mk('on', 'nosession');
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(s.d.calls.filter((c) => /^dsc (2e|10)/.test(c)), ['dsc 2e db e1 00', 'dsc 10 03']);
    assert.strictEqual(s.x.view().mode, 'UNKNOWN');
    assert(/refused the extended diagnostic session \(NRC 22\)/.test(s.x.note), s.x.note);
    // a plain refusal (conditions) does not open a session
    s = await mk('on', 'refuse');
    await s.x.requestOff(); await s.x.requestOff();
    assert(!s.d.calls.some((c) => c.startsWith('dsc 10')), 'opened a session for NRC 22');

    // BMW's vehicle state arrives as a name or a wire number
    const Car = require('../../kit/runtime/car');
    assert.strictEqual(Car.conditionOf('FAHREN'), 10);
    assert.strictEqual(Car.conditionOf(7), 7);
    assert.strictEqual(Car.conditionOf('SIGNAL_UNBEFUELLT'), undefined);
    assert.strictEqual(Car.conditionOf(15), undefined);
    // a hybrid on the DBE1 path (G30 530e): READY with the engine stopped may send, as in 0.7.1
    s = await mk('on', 'g22', { rpm: 0, condition: 10 });
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(writes(s.d), ['dsc 2e db e1 00'], 'READY with the engine stopped must send');
    assert(/drive without switching/.test(s.x.note), s.x.note);
    assert.strictEqual(s.x.view().checks.length, 6);
    assert(!s.d.calls.some((c) => c.startsWith('vip ')), 'a DSC_G20 car never talks to the VIP');

    // G05 xDrive45e (issue #52): IB_G05 at 0x29 -> the VIP path, never the DBE1 write
    s = await mk('on', 'g05', { rpm: 0, condition: 7 });
    assert.deepStrictEqual(s.d.calls, ['dsc 22 f1 50', 'vip 22 f1 50', 'vip 22 db 44', 'lmv 22 f1 50']);
    assert.strictEqual(s.x.view().path, 'vip');
    assert.strictEqual(s.x.view().unit, 'IB_G05');
    assert.strictEqual(s.x.view().vipIndex, '0F2530');
    // ignition on only: the VIP job wants the car running / READY - nothing is sent
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(s.d.calls.filter((c) => / 2e /.test(c)), []);
    assert(/engine running or READY/.test(s.x.note), s.x.note);
    // READY, stationary in P: the one VIP write, nothing to the DSC
    s.car.v.condition = 10; s.d.engine = true;
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(s.d.calls.filter((c) => / 2e /.test(c)), ['vip 2e db 2f 00']);
    // the transfer case is read back right after the accepted VIP write (#318), its qualifier logged in a short line
    const afterWrite = s.d.calls.slice(s.d.calls.indexOf('vip 2e db 2f 00') + 1);
    assert.strictEqual(afterWrite[0], 'lmv 22 db 32', 'DB32 not read back after the VIP write: ' + afterWrite);
    assert(s.lines.some((l) => /^xdrive: read-back after the VIP write: DB32 qualifier 0020 -> xDrive on$/.test(l)), s.lines.join('\n'));
    // its qualifier still .. 00 20 in the stub (the VIP write changed nothing there): this cycle's accepted
    // request is not overruled by it, the tab shows it requested and not AWD
    assert.strictEqual(s.x.view().mode, 'REQUESTED');
    assert.strictEqual(s.x.requested, true);
    assert.strictEqual(s.x.noteType, 'go');
    // the mode is not read from DB44 (it read 0 in AWD on the G22); torque is shown
    s.car.v.speed = 10; clock += 5000;
    await s.x.tick();
    assert.strictEqual(s.x.view().mode, 'REQUESTED');
    assert.deepStrictEqual(s.x.view().torque, { actual: 39.5, requested: 38 });
    // the ignition goes off: request, the transfer case's last word and the "Accepted by the VIP" note are dropped
    s.car.v.speed = 0; s.car.v.condition = 5;
    s.x.watchIgnition();
    assert.strictEqual(s.x.requested, false);
    assert.strictEqual(s.x.lmvState, null);
    assert.strictEqual(s.x.note, null, 'the accepted note stayed after the ignition went off');
    assert.strictEqual(s.x.view().mode, 'UNKNOWN');
    // back on (READY): the transfer case says AWD and that is shown again
    s.car.v.condition = 10; clock += 5000;
    await s.x.tick();
    assert.strictEqual(s.x.view().mode, 'AWD');
    assert.strictEqual(s.x.view().modeFrom, 'lmv');
    assert(!s.d.calls.some((c) => /^dsc (2e|10|11)/.test(c)), 'sent something to the IB: ' + s.d.calls);
    assert(s.d.calls.filter((c) => c.startsWith('vip ')).every((c) => /^vip (22 f1 50|22 db 44|2e db 2f 00)$/.test(c)));
    // #318: on the VIP path one request at a time (DB44 to the VIP, then DB32 to the transfer case)
    {
        let out = 0, most = 0;
        const slow = (physical) => async function () {
            out++; most = Math.max(most, out);
            await new Promise((res) => setTimeout(res, 5));
            try { return await physical.apply(null, arguments); } finally { out--; }
        };
        s = await mk('on', 'g05', { rpm: 0, condition: 10 }, slow);
        s.d.calls.length = 0; most = 0; clock += 5000;
        await s.x.tick();
        assert.deepStrictEqual(s.d.calls, ['vip 22 db 44', 'lmv 22 db 32']);
        assert.strictEqual(most, 1, 'VIP path: ' + most + ' requests out at once');
        // another request of this app out (the BDC wheel poll): no read this frame
        s.x.linkBusy = () => true; clock += 5000; s.d.calls.length = 0;
        assert.strictEqual(s.x.tick(), null);
        assert.deepStrictEqual(s.d.calls, []);
        s.x.linkBusy = null;
    }
    // #318: a DB32 read turned away by the transport does not keep the old AWD: not read, unknown
    s = await mk('on', 'g05', { rpm: 0, condition: 10 });
    clock += 5000; await s.x.tick();
    assert.strictEqual(s.x.view().mode, 'AWD');
    s.d.refuse32 = true; clock += 5000;
    await s.x.tick();
    assert.strictEqual(s.x.view().mode, 'UNKNOWN', 'a refused DB32 read kept the old mode');
    assert.strictEqual(s.x.lmvState, null);
    assert.notStrictEqual(s.x.torqueOk, false, 'a transport refusal stopped the reads');
    const short = s.lines.filter((l) => /^xdrive UDS 19 22 DB 32 <- transport_error transport refused: APP_REQUEST_TEMPORARILY_NOT_ACCEPTED$/.test(l));
    assert(short.length && short.every((l) => l.length < 300), 'no short line for the refused read');
    // answered again: the mode is back
    s.d.refuse32 = false; clock += 5000; await s.x.tick();
    assert.strictEqual(s.x.view().mode, 'AWD');
    // the transfer case follows the VIP write (qualifier .. 00 E8): verified, RWD at once
    s = await mk('on', 'g05', { rpm: 0, condition: 10 });
    s.d.engine = true; s.d.vipToLmv = true;
    await s.x.requestOff(); await s.x.requestOff();
    assert.strictEqual(s.x.view().mode, 'RWD');
    assert.strictEqual(s.x.view().modeFrom, 'lmv');
    assert.strictEqual(s.events.filter((e) => e.event === 'command_accepted').pop().physicalEffect, 'verified_by_lmv');
    assert(/transfer case reports it/.test(s.x.note), s.x.note);
    assert(s.lines.some((l) => /read-back after the VIP write: DB32 qualifier 00E8 -> xDrive off/.test(l)));
    // the read-back turned away: said in the log, the tab shows the request (not an old AWD)
    s = await mk('on', 'g05', { rpm: 0, condition: 10 });
    clock += 5000; await s.x.tick();
    assert.strictEqual(s.x.view().mode, 'AWD');
    s.d.engine = true; s.d.refuse32 = true;
    await s.x.requestOff(); await s.x.requestOff();
    assert.strictEqual(s.x.view().mode, 'REQUESTED');
    assert(s.lines.some((l) => /^xdrive: read-back after the VIP write: DB32 not read \(transport refused/.test(l)), s.lines.join('\n'));
    assert(s.lines.filter((l) => !/^xdrive-diagnostic /.test(l)).every((l) => l.length < 300), 'a long xDrive log line');

    // moving: no write
    s = await mk('on', 'g05', { rpm: 0, condition: 10, speed: 12 });
    s.d.engine = true;
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(s.d.calls.filter((c) => / 2e /.test(c)), [], 'sent while moving');
    // infotainment only (WOHNEN, 5): the DSC answers NRC 33 there (issue #52) - nothing is sent
    s = await mk('on', 'g22', { rpm: 0, condition: 5 });
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(writes(s.d), [], 'sent with the ignition off');
    assert(/ignition on/.test(s.x.note), s.x.note);
    // ignition on only (PRUEFEN_ANALYSE_DIAGNOSE): sent; then READY in electric mode (rpm 0) reads the mode
    s = await mk('on', 'g22', { rpm: 0, condition: 7 });
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(writes(s.d), ['dsc 2e db e1 00']);
    assert.strictEqual(s.x.view().mode, 'RWD');                    // the LMV qualifier, read right after
    s.car.v.condition = 10; s.d.engine = true; clock += 5000;
    await s.x.tick();
    assert.strictEqual(s.x.view().mode, 'RWD', 'READY with rpm 0 must read the mode');
    s.car.v.speed = 20; clock += 1000;
    await s.x.tick();
    assert.deepStrictEqual(s.x.view().torque, { actual: 39.5, requested: 38 }, 'front torque is read while READY');
    // the DSC dropped the request on the way to READY: shown as AWD, not as "requested"
    s.d.lmv = 1; clock += 5000;
    await s.x.tick();
    assert.strictEqual(s.x.view().mode, 'AWD');

    // G01 X3 M40i (DSC_G30N 0F2850, measured): the write goes with the engine running, stationary in P
    s = await mk('on', 'g01', { rpm: 700, condition: 10 });
    s.d.engine = true;
    assert.strictEqual(s.x.view().unit, 'DSC_G30N');
    assert.strictEqual(s.x.view().tested, true);
    assert.strictEqual(s.x.view().lmvName, 'LMV-G ATC13_2');
    assert.strictEqual(s.x.view().onAvailable, true);
    assert(!s.x.view().checks.some((c) => c.label === 'Engine off'), 'no "Engine off" check on 0F2850');
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(writes(s.d), ['dsc 2e db e1 00'], 'engine running must send on 0F2850');
    assert.strictEqual(s.x.view().mode, 'RWD');
    assert.strictEqual(s.x.view().modeFrom, 'lmv');
    assert(/transfer case reports it/.test(s.x.note), s.x.note);
    // ...and stationary in D on the brake (the owner's report): sent; not moving, not in R, not with the ignition off
    {
        const t = await mk('on', 'g01', { rpm: 700, condition: 10, stage: 'D' });
        t.d.engine = true;
        await t.x.requestOff(); await t.x.requestOff();
        assert.deepStrictEqual(writes(t.d), ['dsc 2e db e1 00'], 'g01 stationary in D must send');
    }
    // the steering-wheel hold reads the BDC only with the ignition on and the car stationary
    for (const [live, want] of [[{ rpm: 700, condition: 10 }, true], [{ rpm: 0, condition: 7 }, true], [{ rpm: 0, condition: 5 }, false],
        [{ rpm: 0, condition: 2 }, false], [{ rpm: 700, condition: 10, speed: 1 }, false], [{ rpm: 0, condition: 7, speed: null }, false]]) {
        const t = await mk('on', 'g01', live);
        assert.strictEqual(t.x.wheelWindow(), want, 'wheelWindow ' + JSON.stringify(live));
    }
    for (const live of [{ speed: 4 }, { stage: 'R' }, { stage: 'D', speed: 1 }, { condition: 5, rpm: 0 }]) {
        const t = await mk('on', 'g01', Object.assign({ rpm: 700, condition: 10 }, live));
        t.d.engine = true;
        await t.x.requestOff(); await t.x.requestOff();
        assert.deepStrictEqual(writes(t.d), [], 'g01 sent with ' + JSON.stringify(live));
    }
    // "xDrive on": its own double press (a confirm from the other button does not count), 2E DB E1 01,
    // the LMV qualifier back to 20 -> AWD, the note names the stored DTC
    await s.x.requestOn();
    assert.strictEqual(s.x.view().confirmWhat, 'on');
    assert.deepStrictEqual(writes(s.d), ['dsc 2e db e1 00']);
    await s.x.requestOff();                                          // asks again for "off" instead
    assert.strictEqual(s.x.view().confirmWhat, 'off');
    assert.deepStrictEqual(writes(s.d), ['dsc 2e db e1 00']);
    await s.x.requestOn(); await s.x.requestOn();
    assert.deepStrictEqual(writes(s.d), ['dsc 2e db e1 00', 'dsc 2e db e1 01']);
    assert.strictEqual(s.x.view().mode, 'AWD');
    assert.strictEqual(s.x.requested, false);
    assert(/480724/.test(s.x.note), s.x.note);
    assert.strictEqual(s.events.filter((e) => e.event === 'command_accepted').pop().physicalEffect, 'verified_by_lmv');
    // the steering-wheel hold (cancel_hold.js): one hold = the confirm; off when on, back on when off, never moving
    await s.x.triggerToggle();
    assert.deepStrictEqual(writes(s.d), ['dsc 2e db e1 00', 'dsc 2e db e1 01', 'dsc 2e db e1 00'], 'hold with xDrive on: off');
    assert.strictEqual(s.x.view().mode, 'RWD');
    await s.x.triggerToggle();
    assert.deepStrictEqual(writes(s.d).slice(2), ['dsc 2e db e1 00', 'dsc 2e db e1 01'], 'hold again: back on');
    s.car.v.speed = 3;
    await s.x.triggerToggle();
    assert.strictEqual(writes(s.d).length, 4, 'a hold while moving sends nothing');
    assert(/stationary/i.test(s.x.note), s.x.note);
    s.car.v.speed = 0;
    // the engine off on the G01: DBE1 reads the value there too; the write is taken as before
    s = await mk('on', 'g01', { rpm: 0, condition: 7 });
    clock += 5000; await s.x.tick();
    assert.strictEqual(s.x.view().mode, 'AWD');
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(writes(s.d), ['dsc 2e db e1 00']);
    assert.strictEqual(s.x.view().mode, 'RWD');

    // issue #28: rpm still above 50 just after switching off, but the car says ignition on (7): sent
    for (const rpm of [80, 600, null]) {
        s = await mk('on', 'g22', { rpm, condition: 7 });
        await s.x.requestOff(); await s.x.requestOff();
        assert.deepStrictEqual(writes(s.d), ['dsc 2e db e1 00'], 'stale rpm ' + rpm + ' with ignition on must send');
    }
    // ...but with the engine running (READY, rpm up) it is still blocked
    s = await mk('on', 'g22', { rpm: 750, condition: 10 });
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(writes(s.d), [], 'sent with the engine running');

    // the ICE G05 (VIP 0F2520): the job with the engine off and the ignition on, never while it runs
    s = await mk('on', 'g05ice', { rpm: 800, condition: 10 });
    s.d.engine = true;
    assert.strictEqual(s.x.view().vipIndex, '0F2520');
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(s.d.calls.filter((c) => / 2e /.test(c)), [], 'sent with the engine running');
    assert(/engine off/.test(s.x.note), s.x.note);
    s.car.v.condition = 7; s.car.v.rpm = 0; s.d.engine = false;
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(s.d.calls.filter((c) => / 2e /.test(c)), ['vip 2e db 2f 00']);
    assert.strictEqual(s.x.noteType, 'go');
    assert(/start the engine without switching the ignition off/.test(s.x.note), s.x.note);
    assert(!s.d.calls.some((c) => /^dsc (2e|10|11)/.test(c)), 'sent something to the IB: ' + s.d.calls);
    // its NRC 33 says the engine runs (an rpm the car still reports while it stops), not an unlock
    s = await mk('on', 'g05ice', { rpm: 0, condition: 7 });
    s.d.engine = true;
    await s.x.requestOff(); await s.x.requestOff();
    assert(/engine is running/.test(s.x.note) && !/unlock/.test(s.x.note), s.x.note);

    // a VIP that wants security access (G05, issue #52): said plainly, nothing recorded as done
    s = await mk('on', 'g05vip33', { rpm: 0, condition: 10 });
    s.d.engine = true;
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(s.d.calls.filter((c) => / 2e /.test(c)), ['vip 2e db 2f 00']);
    assert(/VIP refused: security access/.test(s.x.note), s.x.note);
    assert.strictEqual(s.x.requested, false);

    // a confirm press that comes too late only asks again
    s = await mk('on', 'g22');
    await s.x.requestOff(); clock += 7000; await s.x.requestOff();
    assert.deepStrictEqual(writes(s.d), []);

    // the head unit sees a condition not met: nothing is sent, the note says which
    for (const [live, why] of [[{ rpm: 800 }, /engine off/], [{ rpm: null }, /engine off/], [{ speed: 3 }, /stationary/],
        [{ speed: null }, /stationary/], [{ stage: 'D' }, /selector/], [{ stage: 'R' }, /selector/], [{ demo: true }, /live car data/i]]) {
        s = await mk('on', 'g22', live);
        await s.x.requestOff(); await s.x.requestOff();
        assert.deepStrictEqual(writes(s.d), [], 'sent with ' + JSON.stringify(live));
        assert(why.test(s.x.note), JSON.stringify(live) + ': ' + s.x.note);
    }
    // the selector unknown (some cars send no P): allowed, the DSC checks it itself
    s = await mk('on', 'g22', { stage: undefined });
    await s.x.requestOff(); await s.x.requestOff();
    assert.deepStrictEqual(writes(s.d), ['dsc 2e db e1 00']);

    // NRC 33 with the engine off and every check green (G26 outside diagnostic mode, issue #63): the tab says
    // to try diagnostic mode, nothing recorded as done
    s = await mk('on', 'dsc33');
    await s.x.requestOff(); await s.x.requestOff();
    assert(/DSC refused: .*diagnostic mode: press Start 3 times without the brake/.test(s.x.note), s.x.note);
    assert.strictEqual(s.x.requested, false);
    // the DSC refuses the write (e.g. parking brake off): shown, nothing recorded as done
    s = await mk('on', 'refuse');
    await s.x.requestOff(); await s.x.requestOff();
    assert.strictEqual(s.x.requested, false);
    assert(/DSC refused: conditions not met/.test(s.x.note), s.x.note);

    // a DSC without LMV_FUNKTION (rear-wheel-drive car): the read is refused and no write is ever sent
    s = await mk('on', 'none');
    assert.strictEqual(s.x.view().supported, false);
    await s.x.requestOff(); await s.x.requestOff(); clock += 10000; s.x.tick();
    assert.deepStrictEqual(writes(s.d), []);
    assert.strictEqual(s.d.calls.length, 2);                         // no polling after the refusal

    // no diagnostic link: nothing sent until it comes up
    s = await mk('on', 'g22');
    s.d.link.available = false; s.d.calls.length = 0;
    await s.x.refresh(); await s.x.requestOff(); await s.x.requestOff(); s.x.tick();
    assert.deepStrictEqual(s.d.calls, []);

    // Diagnostics observe existing traffic; raw NRCs do not imply an engine-state diagnosis.
    for (const kind of ['g22', 'g05']) {
        for (const nrc of [0x13, 0x22, 0x31, 0x33, 0x42, 0x83, 0x90]) {
            const live = { rpm: kind === 'g05' ? 800 : 0, condition: kind === 'g05' ? 10 : 7 };
            s = await mk('on', kind, live, (physical) => async (target, sid, data, timeout, accept) =>
                sid === 0x2E ? [0x7F, sid, nrc] : physical(target, sid, data, timeout, accept));
            await s.x.requestOff(); await s.x.requestOff();
            const tx = s.events.find((e) => e.event === 'uds_request' && e.request.startsWith('2E'));
            const rx = s.events.find((e) => e.event === 'uds_result' && e.exchangeId === tx.exchangeId);
            assert.strictEqual(rx.status, 'negative_response');
            assert.strictEqual(rx.response, '7F 2E ' + nrc.toString(16).padStart(2, '0').toUpperCase());
            assert.strictEqual(rx.nrc.hex, nrc.toString(16).padStart(2, '0').toUpperCase());
            assert.strictEqual(typeof rx.nrc.name, 'string');
            if (nrc === 0x42) assert.strictEqual(rx.nrc.name, 'unknownNrc');
            if (nrc === 0x33) assert.strictEqual(rx.nrc.name, 'securityAccessDenied');
            assert.strictEqual(rx.target, kind === 'g05' ? '39' : '29');
            assert.strictEqual(tx.request, kind === 'g05' ? '2E DB 2F 00' : '2E DB E1 00');
            assert.strictEqual(rx.attemptId, tx.attemptId);
            assert.strictEqual(rx.snapshot.vehicle.rpm, live.rpm);
            assert.strictEqual(rx.snapshot.vehicle.condition, live.condition);
            assert.strictEqual(rx.snapshot.vehicle.parkingBrake.status, 'unknown');
            assert.strictEqual(rx.snapshot.appVersion, 'test-version');
            assert.strictEqual(rx.snapshot.physicalClutchState, 'not_measured');
            assert.strictEqual(s.x.requested, false);
        }
    }

    for (const kind of ['session', 'session7e', 'nosession']) {
        s = await mk('on', kind, { condition: 7 });
        await s.x.requestOff(); await s.x.requestOff();
        const requests = s.events.filter((e) => e.event === 'uds_request');
        assert.deepStrictEqual(requests.map((e) => e.request),
            kind === 'nosession' ? ['2E DB E1 00', '10 03'] : ['2E DB E1 00', '10 03', '2E DB E1 00']);
        assert.strictEqual(new Set(requests.map((e) => e.exchangeId)).size, requests.length);
        assert.strictEqual(new Set(requests.map((e) => e.attemptId)).size, 1);
        assert.strictEqual(s.events.some((e) => e.event === 'command_accepted'), kind !== 'nosession');
    }

    for (const [response, expected] of [[null, 'no_response'], [[], 'no_response'],
        [[0x6E, 0xDB], 'unexpected_response'], [[0x7F, 0x22, 0x33], 'unexpected_response'],
        [[0x7F, 0x2E, 0x78], 'response_pending']]) {
        s = await mk('on', 'g22', { condition: 7 });
        s.d.link.diag.physical = async () => response;
        assert.strictEqual(await s.x._exchange(0x29, 0x2E, [0xDB, 0xE1, 0], 3000, () => true), response);
        assert.strictEqual(s.events[s.events.length - 1].status, expected);
    }

    s = await mk('on', 'g22', { condition: 7 });
    const err = new Error('test transport unavailable');
    s.d.link.diag.physical = async () => { throw err; };
    await assert.rejects(() => s.x._exchange(0x29, 0x22, [0xDB, 0xE1], 2500, () => true),
        (e) => e === err);
    let event = s.events[s.events.length - 1];
    assert.strictEqual(event.status, 'transport_error');
    assert.strictEqual(event.error, err.message);
    assert.strictEqual(event.snapshot.reads['29:DB E1'].status, 'transport_error');
    assert.strictEqual(event.snapshot.reads['29:DB E1'].response, null);

    // Unknown identities and missing telemetry remain explicit; arbitrary fields are not dumped.
    s = await mk('on', 'g22', { rpm: null, speed: null, stage: undefined, condition: 6,
        vin: 'DO-NOT-LOG', serialNumber: 'DO-NOT-LOG', other: { private: 'DO-NOT-LOG' } },
    (physical) => async (target, sid, data, timeout, accept) =>
        sid === 0x22 && data[0] === 0xF1 ? [0x62, 0xF1, 0x50, 0xAA, 0xBB, 0xCC]
            : physical(target, sid, data, timeout, accept));
    await s.x.requestOff();
    event = s.events[s.events.length - 1];
    assert.strictEqual(event.event, 'blocked');
    assert.strictEqual(event.snapshot.dscIndex, 'AABBCC');
    assert.strictEqual(event.snapshot.dscUnit, null);
    assert.strictEqual(event.snapshot.vehicle.rpm, null);
    assert.strictEqual(event.snapshot.vehicle.selector, null);
    assert.strictEqual(event.snapshot.vehicle.conditionName, 'unknown');
    assert(event.snapshot.checks.some((c) => c.label === 'Parking brake on' && c.status === 'unknown'));
    assert(!JSON.stringify(s.events).includes('DO-NOT-LOG'));

    s = await mk('on', 'g22', { demo: true });
    await s.x.requestOff();
    event = s.events[s.events.length - 1];
    assert.strictEqual(event.snapshot.vehicle.source, 'demo');
    assert.strictEqual(event.snapshot.vehicle.rpm, null);
    assert.strictEqual(event.snapshot.vehicle.condition, null);
    assert.strictEqual(event.event, 'blocked');
    assert.deepStrictEqual(writes(s.d), []);

    s = await mk('on', 'g22');
    s.x.busy = true;
    await s.x.requestOff();
    event = s.events[s.events.length - 1];
    assert.strictEqual(event.reason, 'Busy');
    assert.deepStrictEqual(writes(s.d), []);

    // Successful reads are bounded to the trace window; failed reads are still recorded afterwards.
    s = await mk('on', 'g22', { condition: 7 });
    await s.x.requestOff(); await s.x.requestOff();
    const accepted = s.events.find((e) => e.event === 'command_accepted');
    assert.strictEqual(accepted.physicalEffect, 'verified_by_lmv');   // the DB32 qualifier read right after
    // an LMV that does not answer at the moment of the write: nothing is claimed
    s = await mk('on', 'g22', { condition: 7 }, (physical) => async (target, sid, data, timeout, accept) =>
        target === 0x19 && data[0] === 0xDB ? [0x7F, 0x22, 0x22] : physical(target, sid, data, timeout, accept));
    await s.x.requestOff(); await s.x.requestOff();
    assert.strictEqual(s.events.find((e) => e.event === 'command_accepted').physicalEffect, 'not_verified');
    assert.strictEqual(s.x.view().mode, 'REQUESTED');
    s = await mk('on', 'g22', { condition: 7 });
    await s.x.requestOff(); await s.x.requestOff();
    s.car.v.rpm = 800; s.car.v.condition = 10; clock += 5000;
    await s.x.tick();
    const poll = s.events.find((e) => e.event === 'uds_result' && e.request === '22 DB 32');
    assert(poll && poll.attemptId === accepted.attemptId);
    assert.strictEqual(poll.response, '62 DB 32 00 9E 00 02 00 98 00 E8');   // the stub's qualifier follows the write
    let count = s.events.length;
    clock += 61000;
    await s.x.tick();
    assert.strictEqual(s.events.length, count);
    const snapshot = s.x._snapshot();
    assert.strictEqual(snapshot.reads['19:F1 50'].ageMs, 66000);
    assert.strictEqual(snapshot.reads['29:DB E1'].ageMs, 0);
    s.d.link.diag.physical = async () => [0x7F, 0x22, 0x31];
    clock += 5000;
    await s.x.tick();
    assert(s.events.length > count);
    assert(s.events.slice(count).every((e) => e.attemptId === null));
}

(async () => {
    // Off (the default) - and an unknown value counts as Off: nothing is sent, no tune tab.
    for (const v of ['off', undefined, 'on', 'mgflasher']) {
        const s = await setup('mhd', v);
        assert.deepStrictEqual(s.tune.features(), NONE);
        await s.tune.setMap(2); await s.tune.setCooling(true); await s.tune.applyBurbles(false); await s.tune.setAsd(true);
        assert.deepStrictEqual(s.d.calls, [], 'tuner ' + v + ' sent something');
    }

    // MHD: map + cooling; nothing sent on start; the active map is read for its tab; a press counts on the DME's echo.
    const MAP_READ = '23 24 b0 00 60 fd 00 01';
    let s = await setup('mhd', 'mhd');
    assert.deepStrictEqual(s.d.calls, []);
    await s.tune.readMap();
    assert.deepStrictEqual(s.d.calls.slice(0, 2), ['22 f1 01', MAP_READ]);
    assert.strictEqual(s.tune.map, 1);
    assert.strictEqual(s.tune.mapConfirmed, true);
    assert.deepStrictEqual(s.tune.features(), { map: true, cooling: true, burbles: false, asd: false, valet: false });
    await s.tune.setMap(2);
    assert.strictEqual(s.d.calls[s.d.calls.length - 1], '2f 01 01');               // map N = N - 1
    assert.strictEqual(s.tune.map, 2);
    assert.strictEqual(s.tune.mapConfirmed, false);                 // until it is read again
    await s.tune.setCooling(true);
    assert.strictEqual(s.d.calls[s.d.calls.length - 1], '2f 03 01');
    assert.strictEqual(s.tune.cooling, 'ON');
    let sent = s.d.calls.length;
    await s.tune.applyBurbles(false); await s.tune.setAsd(true);   // not MHD features
    assert.strictEqual(s.d.calls.length, sent);
    assert.strictEqual(s.tune.noteType, 'warn');
    assert(!s.d.calls.some((c) => /^(2c|3d|3e|2e)/.test(c)), 'MHD never gets a BM3 request');

    // The map changed in MHD's own menu shows on the next read; not straight after a command, nor over a newer press.
    s = await setup('mhd', 'mhd');
    s.d.mhd.map = 3;
    assert.strictEqual(await s.tune.readMap(), true);
    assert.strictEqual(s.tune.map, 4);
    const old = s.tune.readMap();
    await s.tune.setMap(2);
    assert.strictEqual(await old, false);
    s.d.mhd.map = 3;
    await s.tune.readMap();
    assert.strictEqual(s.tune.map, 2, 'a read straight after the command replaced the map picked');
    s.tune._mapChange = 0;
    await s.tune.readMap();
    assert.strictEqual(s.tune.map, 4);
    assert.strictEqual(s.tune.note, null, 'the note about map 2 outlived it');
    // another ROM: its memory is not read; a value out of range is not a map
    for (const bad of [(m) => { m.rom = [0x08, 0, 0, 0x30, 0x76, 1, 2, 3]; }, (m) => { m.map = 7; }]) {
        const d = dme('mhd'); bad(d.mhd);
        const tune = new TuneControl(s.ctx, s.engine);
        await tune.start(d.link);
        await tune.readMap();
        assert.strictEqual(tune.map, null);
        if (d.mhd.map !== 7) assert(!d.calls.some((c) => c.startsWith('23')), 'read the memory of another ROM');
    }

    // The tune's name: asked once with the map, again when the app is opened; each map's fuel and power, or the name.
    const NAME = '31 01 02 05 0d 00 00 01 02 03 04 05', named = () => s.d.calls.filter((c) => c === NAME).length;
    s = await setup('mhd', 'mhd');
    s.d.mhd.mute = true;
    await s.tune.readMap();
    assert.strictEqual(s.tune.info, null);
    s.d.mhd.mute = false;
    assert.strictEqual(await s.tune.readMap(), true, 'the name came: painted');
    assert.deepStrictEqual(s.tune.view().info, { maps: [{ fuel: '91 oct / 95 RON', power: 100 }, { fuel: '93 oct / 98 RON', power: 100 },
        { fuel: 'E30', power: 60 }, { fuel: '95 oct / 102 RON', power: 80 }] });
    assert.strictEqual(await s.tune.readMap(), false);
    assert.strictEqual(named(), 2, 'asked again once it was known');
    s.d.mhd.name = 'My_Tune v3.bin';
    s.d.mhd.cal = [0x0D, 0, 0, 1, 2, 3, 4, 6];
    const before = s.d.calls.length;
    s.tune.opened();                                                // flashed since: the app opened again
    assert.strictEqual(s.tune.info, null, 'the old tune still shown');
    assert.strictEqual(s.d.calls.length, before, 'opening sent something');
    await s.tune.readMap();
    assert.strictEqual(s.d.calls[s.d.calls.length - 1], '31 01 02 05 0d 00 00 01 02 03 04 06', 'the new calibration');
    assert.deepStrictEqual(s.tune.info, { name: 'My_Tune v3' });
    // a custom file's name can hold its owner's name or VIN, and logs get posted: never in the log
    const said = [], logged = (m) => said.push(m);
    s.tune.link.log = { info: logged, warn: logged };
    s.tune.opened();
    await s.tune.readMap();
    assert(said.some((m) => /MHD tune: a name/.test(m)) && !/My_Tune/.test(said.join()), 'the name in the log: ' + said.join(' | '));
    const pad = (n) => n.padEnd(64, '\0');
    assert.deepStrictEqual([pad(''), '_'.repeat(64), pad('#DME_86T0#CX'), pad('G20_AWD______')].map(parseTune), [null, null, null, null], 'not a tune name');
    assert.deepStrictEqual(parseTune(pad('G20__stage2 #4.bin')), { name: 'G20__stage2 #4' });
    assert.deepStrictEqual(parseTune(pad('v1 Stage 2 - 93 100')), { name: 'v1 Stage 2 - 93 100' }, 'not four maps');

    // A second press while a command is in flight is not sent (it would share the first one's echo).
    s = await setup('mhd', 'mhd');
    s.d.calls.length = 0;
    await Promise.all([s.tune.setMap(2), s.tune.setMap(3), s.tune.setCooling(true)]);
    assert.deepStrictEqual(s.d.calls, ['2f 01 01'], 'a second MHD press went out during a command');
    assert.strictEqual(s.tune.map, 2);
    assert.strictEqual(s.tune.cooling, null);

    // Max Cooling ON needs the engine running (live rpm over 500); OFF is always allowed.
    for (const r of [null, 0, 450, 500]) {
        s = await setup('mhd', 'mhd', true, r);
        s.d.calls.length = 0;
        await s.tune.setCooling(true);
        assert.deepStrictEqual(s.d.calls, [], 'cooling on sent at rpm ' + r);
        assert.strictEqual(s.tune.cooling, null);
        assert.strictEqual(s.tune.noteType, 'warn');
        assert(/Start the engine/.test(s.tune.note));
        await s.tune.setCooling(false);
        assert.strictEqual(s.d.calls[s.d.calls.length - 1], '2f 03 00', 'cooling off must always be sendable');
    }
    s = await setup('mhd', 'mhd', true, 501);
    await s.tune.setCooling(true);
    assert.strictEqual(s.d.calls[s.d.calls.length - 1], '2f 03 01');
    s.engine.value = 300; s.d.calls.length = 0;                    // engine stopped since
    await s.tune.setCooling(true);
    assert.deepStrictEqual(s.d.calls, []);
    await s.tune.setMap(3);                                         // the map is not rpm-gated
    assert.strictEqual(s.d.calls[s.d.calls.length - 1], '2f 01 02');

    // BM3: map and burbles written to memory and confirmed by read-back; ASD; no cooling.
    s = await setup('bm3', 'bm3');
    assert.deepStrictEqual(s.tune.features(), { map: true, cooling: false, burbles: true, asd: true, valet: false });
    assert.strictEqual(s.tune.map, 2);
    assert.strictEqual(s.tune.mapConfirmed, true);
    await s.tune.setMap(4);
    assert.deepStrictEqual(s.d.memory.D001D006, [3, 1]);
    assert.strictEqual(s.tune.map, 4);
    s.tune.stepAggression(0.5); s.tune.stepAggression(0.5);         // -/+ send nothing
    await s.tune.applyBurbles(false);
    assert.deepStrictEqual(s.d.memory.D001D116, Array(24).fill(0xFB));
    assert.strictEqual(s.tune.burbles, '2.5');
    await s.tune.applyBurbles(true);
    assert.strictEqual(s.tune.burbles, 'off');
    await s.tune.setAsd(false);
    assert.strictEqual(s.d.calls[s.d.calls.length - 1], '2e 5f fd 01');
    assert.strictEqual(s.tune.asd, false);
    sent = s.d.calls.length;
    await s.tune.setCooling(true);                                  // not a BM3 feature
    assert.strictEqual(s.d.calls.length, sent);
    assert(!s.d.calls.some((c) => c.startsWith('2f 01') || c.startsWith('2f 03')), 'a BM3 DME never gets an MHD command');

    // a DME that takes a map but doesn't let it be read: accepted, not confirmed; no answer leaves the map unknown
    {
        const readable = s.tune.bm3.currentMap;
        s.tune.bm3.currentMap = async () => { throw Object.assign(new Error('DME rejected 23: NRC 10'), { nrc: 0x10 }); };
        await s.tune.refresh();
        assert.strictEqual(s.tune.map, null);
        assert.strictEqual(s.tune.note, 'BM3 ROM 011000');
        await s.tune.setMap(2);
        assert.strictEqual(s.tune.map, 2);
        assert.strictEqual(s.tune.mapConfirmed, false);
        assert.strictEqual(s.tune.note, 'Map 2 · accepted by the DME');
        s.tune.bm3.currentMap = readable;
        s.tune.bm3.setMap = async () => { throw Object.assign(new Error('DME did not answer'), { silent: true }); };
        await s.tune.setMap(3);
        assert.strictEqual(s.tune.map, null);
        delete s.tune.bm3.setMap;
        await s.tune.applyBurbles(false);
        assert.strictEqual(s.tune.burbles, '2.5');
        s.tune.bm3.setBurbles = async () => { throw Object.assign(new Error('DME did not answer'), { silent: true }); };
        await s.tune.applyBurbles(true);
        assert.strictEqual(s.tune.burbles, null, 'burbles that may have changed still shown');
        delete s.tune.bm3.setBurbles;
    }

    // BM3 picked, but the DME has no BM3 ROM: identification fails, no memory is written.
    // MG Flasher: five maps, sent as tester F4 with the sum; a map counts only on the DME's 6E
    {
        const sent = [], replies = [];
        const mgf = async () => {
            const m = await setup('stock', 'mgf');
            assert.deepStrictEqual(m.d.calls, [], 'MG Flasher: something sent before a press');
            m.d.link.sendToDme = async (sid, data, ms, opts) => { sent.push([sid].concat(data, opts.source)); return replies.length > 1 ? replies.shift() : replies[0]; };
            return m.tune;
        };
        const took = { ok: true, sid: 0x6E, data: [0x69, 0x45] }, no = (nrc) => ({ ok: false, nrc, reason: 'x' });
        const g = await mgf();
        assert.deepStrictEqual(g.features(), Object.assign({}, NONE, { map: true, burbles: true, cooling: true, valet: true }));
        assert.strictEqual(g.view().maps, 5);
        replies.push(no(0x21), took);
        await g.setMap(3);
        assert.deepStrictEqual(sent, [[0x2E, 0x69, 0x45, 0x02, 0xB0, 0xF4], [0x2E, 0x69, 0x45, 0x02, 0xB0, 0xF4]], 'MG Flasher: busy asked again');
        assert.strictEqual(g.map, 3); assert.strictEqual(g.mapConfirmed, false); assert.strictEqual(g.noteType, 'go');
        for (const [r, re] of [[no(0x69), /may not have changed/], [{ ok: false, reason: 'timeout' }, /no answer/], [no(0x31), /Not available/]]) {
            replies.length = 0; replies.push(took); await g.setMap(1); assert.strictEqual(g.map, 1);
            replies.length = 0; replies.push(r); await g.setMap(5);
            assert.strictEqual(g.map, null, 'MG Flasher: a map shown that was not taken'); assert.strictEqual(g.noteType, 'warn'); assert(re.test(g.note), g.note);
        }
        sent.length = 0;
        await g.setMap(6);
        assert.deepStrictEqual(sent, [], 'MG Flasher: sent out of range');
        // the burble slot, Max Cooling and valet: each its own id with the sum; shown only once the DME took it
        replies.length = 0; replies.push(took);
        await g.setSlot(5); await g.setCooling(false); await g.setValet(true); await g.setValet(false);
        assert.deepStrictEqual(sent, [[0x2E, 0x69, 0x46, 5, 0xB4, 0xF4], [0x2E, 0x69, 0x47, 0, 0xB0, 0xF4], [0x2E, 0x69, 0x4A, 1, 0xB4, 0xF4], [0x2E, 0x69, 0x4A, 0, 0xB3, 0xF4]]);
        assert.deepStrictEqual([g.view().slot, g.view().cooling, g.view().valet], [5, 'OFF', false]);
        replies.length = 0; replies.push(no(0x31));
        await g.setSlot(2); await g.setValet(true);
        assert.deepStrictEqual([g.view().slot, g.view().valet], [null, null], 'MG Flasher: shown though not taken');
        sent.length = 0;
        await g.setSlot(6); await g.setSlot(-1);
        await g.applyBurbles(false);
        assert.deepStrictEqual(sent, []);
    }

    // never one bank only: map and burbles go out only when the engine certainly has one engine unit, on every tune
    {
        const { ONE, TWO } = require('../../apps/live_adjustments/one_unit');
        const table = JSON.parse(fs.readFileSync(path.join(__dirname, '../../apps/live_data/builtin/sgbd_index.json'), 'utf8'));
        const at = (u) => Object.keys(table).filter((k) => k.startsWith(u + ' ')).map((k) => k.slice(3)).sort();
        assert.deepStrictEqual(TWO.slice().sort(), at('13'), 'the engines with a second unit');
        assert.deepStrictEqual(ONE.slice().sort(), at('12').filter((x) => TWO.indexOf(x) < 0), 'the engines with one');
        const idx = (h) => [0x62, 0xF1, 0x50].concat(Array.from(Buffer.from(h, 'hex')));
        const cases = TWO.map((h) => [h, (d) => { d.master = idx(h); }, /two engine units/]).concat([
            ['an index not listed', (d) => { d.master = idx('0FFFFF'); }, /not known/],
            ['0x13 answers', (d) => { d.second = idx('0F26E8'); }, /two engine units/],
            ['0x13 refuses', (d) => { d.second = [0x7F, 0x22, 0x31]; }, /two engine units/],
            ['0x13 answers the second time only', (d) => { let n = 0; d.second = () => (++n === 2 ? idx('0F242C') : null); }, /two engine units/],
            ['0x13 not reached', (d) => { d.second = () => { throw new Error('transport refused'); }; }, /transport/],
            ['the DME silent', (d) => { d.master = null; }, /No answer/],
            ['the DME refuses its index', (d) => { d.master = [0x7F, 0x22, 0x22]; }, /No answer/],
            ['the DME silent after 0x13', (d) => { let n = 0; d.master = () => (++n === 1 ? idx('0F26E8') : null); }, /No answer/],
        ]);
        const WRITES = /^(2f 01|2e|3d|3e)/;
        for (const [kind, tuner] of [['mhd', 'mhd'], ['bm3', 'bm3'], ['stock', 'mgf']]) {
            for (const [name, set, re] of cases) {
                const m = await setup(kind, tuner);
                set(m.d);
                await m.tune.setMap(2);
                assert(re.test(m.tune.note), tuner + ' ' + name + ': ' + m.tune.note); assert.strictEqual(m.tune.noteType, 'warn');
                if (tuner === 'bm3') { await m.tune.applyBurbles(false); assert(re.test(m.tune.note)); await m.tune.applyBurbles(true); }
                if (tuner === 'mgf') {
                    m.tune.rpm = () => 900;
                    for (const go of [() => m.tune.setSlot(2), () => m.tune.setCooling(true), () => m.tune.setValet(true)]) { m.tune.note = ''; await go(); assert(re.test(m.tune.note), name + ': ' + m.tune.note); }
                }
                assert(!m.d.calls.some((c) => WRITES.test(c)), tuner + ' ' + name + ': written all the same');
            }
        }
        const one = await setup('mhd', 'mhd');
        await one.tune.setMap(2); await one.tune.setMap(3);
        assert.strictEqual(one.tune.map, 3);
        assert.deepStrictEqual(one.d.asked, [0x12, 0x13, 0x13, 0x12], 'one unit: asked once, then sent');
    }

    s = await setup('mhd', 'bm3');
    assert.strictEqual(s.tune.noteType, 'warn');
    await s.tune.setMap(3); await s.tune.applyBurbles(false);
    assert(!s.d.calls.some((c) => /^(3d|3e)/.test(c)), 'no memory write without a verified BM3 ROM');
    assert.strictEqual(s.tune.map, null);

    // MHD picked on an untuned DME: it refuses, nothing is recorded as done.
    s = await setup('stock', 'mhd');
    await s.tune.setMap(1);
    assert.strictEqual(s.tune.note, 'Not available on this car');
    assert.strictEqual(s.tune.map, null);
    await s.tune.setCooling(true);
    assert.strictEqual(s.tune.cooling, null);

    // The diagnostic link comes up after the app started: nothing before, BM3 identified after.
    s = await setup('bm3', 'bm3', false);
    assert.deepStrictEqual(s.d.calls, []);
    assert.strictEqual(s.tune.note, 'Waiting for the diagnostic link');
    s.d.link.available = true;
    await s.tune.refresh();
    assert.strictEqual(s.tune.map, 2);

    // One DME conversation at a time (BM3's 0x63 replies carry no address): a refresh waits for the
    // command in flight, two refreshes run as one, and a press during a refresh is not sent.
    s = await setup('bm3', 'bm3');
    s.d.maxInflight = 0;
    const press = s.tune.setMap(4), again = s.tune.refresh();
    await s.tune.setMap(1);
    await Promise.all([press, again]);
    assert.strictEqual(s.d.maxInflight, 1, 'a refresh ran alongside a command');
    assert.deepStrictEqual(s.d.memory.D001D006, [3, 1]);
    assert.strictEqual(s.tune.map, 4);
    assert.strictEqual(s.tune.busy, false);
    s.d.calls.length = 0; s.d.maxInflight = 0;
    await Promise.all([s.tune.refresh(), s.tune.refresh()]);
    assert.strictEqual(s.d.maxInflight, 1, 'two refreshes overlapped');
    assert.strictEqual(s.d.calls.filter((c) => c === '2c 03 f3 01').length, 1);
    assert.strictEqual(s.d.calls.filter((c) => c.startsWith('2c 02')).length, 1);
    const pending = s.tune.refresh();
    assert.strictEqual(s.tune.view().busy, true);
    await s.tune.applyBurbles(false);
    assert.strictEqual(s.tune.view().note, 'Reading the DME - press again in a moment', 'a press during a refresh did nothing on screen');
    await pending;
    assert.notStrictEqual(s.tune.view().note, 'Reading the DME - press again in a moment', 'the busy note outlived the refresh');
    assert(!s.d.calls.some((c) => c.startsWith('3d')), 'a press was sent during a refresh');
    assert.strictEqual(s.tune.verified, true);

    await xdriveChecks();
    await cancelHoldChecks();
    pinChecks();
    console.log('Live Adjustments tune checks passed (off / MHD echo / cooling rpm gate / BM3 read-back + ASD / wrong tune / untuned / late link / one request at a time / xDrive / Engine Map PIN).');
})().catch((e) => { console.error(e); process.exit(1); });

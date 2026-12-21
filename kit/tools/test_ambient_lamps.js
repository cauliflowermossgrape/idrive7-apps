'use strict';
// Ambient config's Sequencer and Stealth (apps/ambient_config/lamps.js, from Exterior Lights, PR #254): a sequence plays
// on the body controller's light functions and gives every used one back (time 0, session left); Stealth darkens both
// FLM01 headlight units and writes their channels back; both stop at once when the gate says no (the car moving),
// Stop stops them, nothing is written while the gate says no; FLM02 headlights can't do Stealth. Against a stubbed
// diagnostic transport that records every request:
//   node kit/tools/test_ambient_lamps.js
const path = require('path');
const APP = path.join(__dirname, '..', '..', 'apps', 'ambient_config');
const { Lamps, stealthWhy, playWhy } = require(path.join(APP, 'lamps'));
const Presets = require(path.join(APP, 'presets'));

let checks = 0, fails = 0;
const ok = (c, m) => { checks++; if (!c) { fails++; console.log('FAIL ' + m); } else console.log('ok   ' + m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = (c, ms) => new Promise((res) => { const end = Date.now() + ms; const poll = () => (c() || Date.now() > end ? res() : setTimeout(poll, 20)); poll(); });

/* The body controller has its light functions (22 D542), the headlight units are FLM01 (22 D667), or FLM02 (22 D6DB). */
let sent = [];
const diag = (head) => ({
    available: true,
    async physical(target, sid, data) {
        sent.push([target, sid].concat(data));
        if (sid === 0x10) return [0x50, data[0]];
        if (sid === 0x3E) return [0x7E, 0x00];
        if (sid === 0x2E) return [0x6E, data[0], data[1]];
        if (sid === 0x31) return [0x71].concat(data.slice(0, 3));
        if (sid === 0x22 && target === 0x40 && data[0] === 0xD5 && data[1] === 0x42) return [0x62, 0xD5, 0x42].concat(new Array(20).fill(0));
        if (sid === 0x22 && (target === 0x43 || target === 0x44) && head === 'flm' && data[0] === 0xD6 && data[1] === 0x67) {
            const r = [0x62, 0xD6, 0x67];
            for (let i = 0; i < 12; i++) r.push(i < 3 ? 50 : 0, i < 3 ? 80 : 0);
            return r;
        }
        if (sid === 0x22 && (target === 0x43 || target === 0x44) && head === 'flm2' && data[0] === 0xD6 && data[1] === 0xDB) {
            const r = [0x62, 0xD6, 0xDB];
            for (let i = 0; i < 15 * 5; i++) r.push(0);
            return r;
        }
        return null;
    },
});
const writes = () => sent.filter((r) => [0x2E, 0x31].indexOf(r[1]) >= 0);
const log = { info() {}, warn() {}, error() {} };

async function routing() {
    const assert = require('assert');
    const yes = [0x62, 0xD5, 0x42].concat(new Array(20).fill(0)), no = [0x7F, 0x22, 0x31];
    let time = 0, sent = [], primary = null, gateway = yes, channels = 14, mask = false;
    let busy = false, fail = null, blocked = null, right = null, fle = 0;
    const diag = {
        async physical(at, sid, data, timeout, accept) {
            sent.push([at, sid].concat(data));
            time += 50;
            if (sid === 0x22) {
                if (data[0] === 0xD5 && data[1] === 0x42) {
                    if (at === 0x40) return primary;
                    if (at === 0x10 && busy) { busy = false; return [0x7F, sid, 0x21]; }
                    if (at === 0x10) return gateway;
                }
                if (at === 0x43 || at === 0x44) {
                    if (data[1] === 0xDB) {
                        const n = at === 0x44 && right !== null ? right : channels;
                        return n ? [0x62, 0xD6, 0xDB].concat(new Array(5 * n).fill(0)) : null;
                    }
                    if (fle && data[1] === 0x31) return [0x62, 0xD6, 0x31].concat(new Array(2 * fle).fill(0));
                    if (mask && data[1] === 0x67) return [0x62, 0xD6, 0x67].concat(new Array(24).fill(0));
                }
                return no;
            }
            if (sid === 0x10) {
                if (data[0] === 3 && fail === 'session') return [0x7F, sid, 0x22];
                if (data[0] === 3 && fail === 'echo' && !accept([0x50, 1])) return null;
                return [0x50, data[0]];
            }
            if (sid === 0x31) return [0x71].concat(data.slice(0, 3));
            if (sid === 0x2E && data[5]) {
                if (fail === 'write') throw new Error('transport lost');
                if (fail === 'refused') return [0x7F, sid, 0x22];
                if (fail === 'stop') { l.stop(); await l.find(); }
                if (fail === 'moving') blocked = 'moving';
            }
            return [0x6E, 0xD5, 0x42];
        },
    };
    const asked = [];
    const l = new Lamps({ diag, log: { info() {} }, allowed: (what) => { asked.push(what); return blocked; }, now: () => time, sleep: async (ms) => { time += ms; } });
    const checkRun = async (at, run) => {
        time += 600000;
        sent = [];
        await run();
        const body = sent.filter((r) => r[0] !== 0x43 && r[0] !== 0x44);
        assert.deepStrictEqual(body[0], [at, 0x10, 3]);
        assert.deepStrictEqual(body[body.length - 1], [at, 0x10, 1]);
        assert.strictEqual(body.length, 4, JSON.stringify(body));
        assert.deepStrictEqual(body[1].slice(0, 7), [at, 0x2E, 0xD5, 0x42, 0, 5, 0]);
        assert(body[1][7] > 0 && body[1][7] <= 15);
        assert.deepStrictEqual(body[2], [at, 0x2E, 0xD5, 0x42, 0, 5, 0, 0]);
        assert.strictEqual(l.running, null);
    };

    // A gateway rejection gives the diagnostic client no ECU reply.
    busy = true;
    assert.deepStrictEqual(await Promise.all([l.find(), l.find()]), ['fn', 'fn']);
    assert.strictEqual(sent.filter((r) => r[0] === 0x10).length, 2);
    assert.strictEqual(l.fnAt, 0x10);
    assert.strictEqual(l.mask, null);
    assert.strictEqual(await l.findHeads(), null);
    assert(stealthWhy(l));
    assert.strictEqual(playWhy(l), null);
    assert(sent.every((r) => r[1] === 0x22));
    await checkRun(0x10, () => l.play([['high']]));
    for (fail of ['write', 'refused', 'stop', 'moving']) {
        await checkRun(0x10, () => l.play([['high', 'fog']]));
        if (fail === 'moving') assert(l.restUntil > time);
        blocked = null;
    }
    fail = 'stop';
    await checkRun(0x10, () => l.start({ pattern: 'both', lights: 'high' }));
    await checkRun(0x10, () => l.show());
    mask = true;
    await l.find();
    await checkRun(0x10, () => l.start({ pattern: 'police' }));
    assert.deepStrictEqual(sent.filter((r) => r[1] === 0x31).map((r) => r.slice(0, 3)), [[0x44, 0x31, 1], [0x44, 0x31, 2]]);
    assert.deepStrictEqual(sent.slice(-3), [[0x43, 0x10, 1], [0x44, 0x10, 1], [0x10, 0x10, 1]]);
    for (fail of ['session', 'echo']) {
        time += 600000;
        sent = [];
        await l.start({ pattern: 'police' });
        assert.deepStrictEqual(sent, [[0x10, 0x10, 3], [0x10, 0x10, 1]]);
    }

    const holds = [];
    l.hold = async (on) => { holds.push(on); if (on) l.stop(); };
    sent = [];
    await l.play([['high']]);
    assert.deepStrictEqual(holds, [true, false]);
    assert.deepStrictEqual(sent, []);
    l.hold = null;
    fail = null;
    mask = false;
    primary = yes;
    sent = [];
    await l.find();
    assert(!sent.some((r) => r[0] === 0x10));
    assert.strictEqual(l.mask, null);
    await checkRun(0x40, () => l.play([['high']]));
    primary = no;
    sent = [];
    assert.strictEqual(await l.find(), null);
    assert(!sent.some((r) => r[0] === 0x10));
    primary = null;
    for (gateway of [no, null, [0x62, 0xD5, 0x42], [0x62, 0xD5, 0x41, 0]]) {
        assert.strictEqual(await l.find(), null);
        assert.strictEqual(l.fnAt, null);
        assert(playWhy(l));
        await l.play([['high']]);
    }
    assert(sent.every((r) => r[1] === 0x22));
    const fn = (n) => [0x62, 0xD5, 0x42].concat(new Array(n - 6).fill(0), [0xFD, 0xFD, 0xFD]);
    for (primary of [fn(22), fn(35)]) assert.strictEqual(await l.find(), 'fn');
    // BCP_SP21: the high beam alone, asked of the gate as a parked run; no headlight unit asked
    mask = true;
    for (const at of [0x10, 0x40]) {
        primary = at === 0x40 ? fn(33) : null;
        gateway = fn(33);
        sent = [];
        assert.strictEqual(await l.find(), 'fn');
        assert.strictEqual(l.fnAt, at);
        assert.deepStrictEqual(l.only, ['high']);
        assert.strictEqual(l.mask, null);
        assert(sent.every((r) => r[1] === 0x22 && r[2] === 0xD5));
        assert(playWhy(l));
        sent = [];
        await l.start({ pattern: 'alternate' });
        await l.show();
        await l.play([['high', 'cornL', 'cornR']]);
        assert.deepStrictEqual(sent, []);
        fail = 'stop';
        for (const o of [{ pattern: 'police' }, { pattern: 'both' }, { pattern: 'both', lights: 'high' }, undefined]) {
            asked.length = 0;
            await checkRun(at, () => l.start(o));
            assert(asked.length >= 2 && asked.every((w) => w === 'parked'), JSON.stringify(asked));
        }
        fail = null;
        blocked = 'the car standing still: no';
        time += 600000;
        sent = [];
        await l.start({ pattern: 'police' });
        assert.deepStrictEqual(sent, []);
        assert(/standing still/.test(l.note));
        blocked = null;
    }
    mask = false;
    for (const n of [32, 34]) {
        primary = null; gateway = fn(n);
        assert.strictEqual(await l.find(), null);
        assert(/unverified/.test(playWhy(l)));
        assert.strictEqual(l.fnAt, null);
    }
    primary = fn(33); primary[32] = 0;
    assert.strictEqual(await l.find(), null);
    assert.strictEqual(l.fnAt, null);
    primary = no;
    channels = 15;
    for (right of [0, 14, 17]) {
        assert.strictEqual(await l.find(), null);
        assert.strictEqual(await l.findHeads(), null);
    }
    right = null;
    channels = 17;
    assert.strictEqual(await l.find(), null);
    assert.strictEqual(await l.findHeads(), null);
    fle = 10;
    assert.strictEqual(await l.find(), null);
    assert.strictEqual(await l.findHeads(), null);
    primary = yes;
    await l.find();
    assert.strictEqual(l.mask, null);
    primary = no;
    fle = 7;
    assert.strictEqual(await l.find(), 'fle');
    assert.strictEqual(await l.findHeads(), 'fle');
    fle = 10;
    sent = [];
    await l.show();
    await l.stealth();
    assert(!sent.some((r) => r[1] === 0x31));
    fle = 0;
    channels = 15;
    assert.strictEqual(await l.find(), 'flm2');
    assert.strictEqual(await l.findHeads(), 'flm2');
    assert(stealthWhy(l) && playWhy(l));
}

(async () => {
    await routing();
    let gateNo = null;
    const allowed = () => gateNo;
    const l = new Lamps({ diag: diag('flm'), log, allowed, sleep: (ms) => sleep(Math.min(ms, 5)) });
    await l.find();
    await l.findHeads();
    ok(l.kind === 'fn' && playWhy(l) === null, 'the body controller\'s light functions found: a sequence can play (' + l.kind + ')');
    ok(l.headKind === 'flm' && stealthWhy(l) === null, 'FLM01 headlight units found: Stealth possible');
    ok(writes().length === 0, 'finding writes nothing');

    // a sequence: flashes, then every used function back at time 0 and the session left
    const p = Presets.DEFAULTS[0];
    sent = [];
    await l.play(p.beats, { beatMs: 200, loops: 1 });
    const flashes = sent.filter((r) => r[1] === 0x2E && r[2] === 0xD5 && r[3] === 0x42 && r[r.length - 1] > 0);
    const back = sent.filter((r) => r[1] === 0x2E && r[2] === 0xD5 && r[3] === 0x42 && r[r.length - 1] === 0);
    ok(flashes.length > 0 && flashes.every((r) => r[r.length - 1] <= 15), 'sequence: flashes of at most 150 ms (' + flashes.length + ')');
    ok(back.length > 0 && sent[sent.length - 1][1] === 0x10 && sent[sent.length - 1][2] === 0x01, 'sequence: the used functions back at 0, the session left');
    ok(l.running === null, 'sequence: done');

    // the gate says no: nothing written
    gateNo = 'the car standing still (sequence): no';
    sent = [];
    await l.play(p.beats, { beatMs: 200 });
    await l.stealth({ ms: 60000 });
    ok(writes().length === 0 && /not started/.test(l.note), 'the gate says no: neither starts, nothing written (' + l.note + ')');
    gateNo = null;

    // Stealth: both headlights every channel at 0, kept, then written back as they were when the car moves
    sent = [];
    const run = l.stealth({ ms: 600000 });
    await until(() => l.running === 'stealth' && sent.filter((r) => r[1] === 0x31).length >= 2, 2000);
    const dark = sent.filter((r) => r[1] === 0x31);
    ok(dark.length === 2 && l.running === 'stealth', 'Stealth: both headlight units dark (' + dark.length + ')');
    gateNo = 'the car standing still (stealth): no';
    await run;
    const restore = sent.filter((r) => r[1] === 0x31).slice(2);
    ok(restore.length === 2 && l.running === null && /Stealth stopped: the car standing still/.test(l.note), 'the car moving: Stealth stops, both written back (' + l.note + ')');
    ok(sent.filter((r) => r[1] === 0x10 && r[2] === 0x01).length >= 2, 'Stealth: the sessions left');
    gateNo = null;

    // Stop stops it too
    sent = [];
    const run2 = l.stealth({ ms: 600000 });
    await until(() => l.running === 'stealth', 2000);
    l.stop();
    await run2;
    ok(l.running === null && sent.filter((r) => r[1] === 0x31).length === 4, 'Stop: Stealth ends, the channels written back');

    // FLM02 headlights (a G20's): no Stealth
    sent = [];
    const g20 = new Lamps({ diag: diag('flm2'), log, allowed: () => null, sleep: (ms) => sleep(Math.min(ms, 5)) });
    await g20.findHeads();
    ok(g20.headKind === 'flm2' && /cannot be held dark/.test(stealthWhy(g20)), 'FLM02: Stealth not possible, says why');
    await g20.stealth({ ms: 60000 });
    ok(writes().length === 0, 'FLM02: Stealth pressed, nothing written');

    // Light Show's effects fill a slot: 16 beats of known lights, named after the effect
    const q = Presets.clean(null, Presets.DEFAULTS[0]);
    Presets.EFFECTS.forEach((e) => {
        ok(Presets.fill(q, e[0]) && q.name === e[1] && q.beats.length === Presets.BEATS && q.beats.some((b) => b.length)
            && q.beats.every((b) => b.every((f) => Presets.LIGHTS.some((l) => l[0] === f))), 'effect ' + e[1] + ': 16 beats of known lights');
    });
    Presets.fill(q, 'wigwag');
    ok(q.beats[0].indexOf('indL') >= 0 && q.beats[1].indexOf('indR') >= 0 && q.beats[0].indexOf('indR') < 0, 'Wig-Wag: left, then right');
    ok(!Presets.fill(q, 'nope') && q.name === 'Wig-Wag', 'an unknown effect changes nothing');

    console.log('ambient lamps: ' + checks + ' checks, ' + fails + ' failed');
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });

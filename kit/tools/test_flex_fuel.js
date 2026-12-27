'use strict';
// SPDX-License-Identifier: MIT
/**
 * Flex Fuel's logic without a car: decoding the DME's replies, picking and polling a source with a fake DME,
 * the fill-up arithmetic and the history's rules. Node 8 compatible.
 *
 *   node kit/tools/test_flex_fuel.js
 */
const path = require('path');
const APP = path.join(__dirname, '..', '..', 'apps', 'flex_fuel');
const { SOURCES, decode, decodeSupport, EthanolReader, byKey, ramSource, candidates } = require(path.join(APP, 'ethanol'));
const RO = require(path.join(__dirname, '..', 'runtime', 'readonly-diag'));
const { Bm3Finder, markerRom } = require(path.join(APP, 'bm3find'));
const BLK = require(path.join(APP, 'bm3_blocks'));
const { plan, unitOf, toUnit, toLitres } = require(path.join(APP, 'blend'));
const { History, MAX_GAP } = require(path.join(APP, 'history'));
const { TankLearner, HOLD_MS } = require(path.join(APP, 'tank'));

let failures = 0;
const tests = [];
function test(name, fn) { tests.push([name, fn]); }
function eq(a, b, msg) { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error((msg || 'expected') + ': ' + JSON.stringify(b) + ', got ' + JSON.stringify(a)); }
function ok(c, msg) { if (!c) throw new Error(msg || 'not ok'); }
function near(a, b, tol, msg) { if (!(Math.abs(a - b) <= tol)) throw new Error((msg || 'expected') + ' ~' + b + ', got ' + a); }

const D550 = byKey('550D'), OBD = byKey('OBD52');

/** A fake DME: answers per source key, counts the requests. A function answer gets the request count. */
function fakeDme(answers) {
    const asked = { '550D': 0, OBD52: 0, OBD40: 0 };
    const read = (s) => {
        asked[s.key]++;
        const a = answers[s.key];
        const v = typeof a === 'function' ? a(asked[s.key]) : a;
        if (v instanceof Error) return Promise.reject(v);
        return Promise.resolve(v === undefined ? null : v);
    };
    return { read, asked };
}
const ok550 = (x) => [0x62, 0x55, 0x0D, x];
const okObd = (x) => [0x41, 0x52, x];

/* ---------- decode ---------- */
test('decode: 550D and OBD 52 scale x * 100 / 255', () => {
    eq(decode(D550, ok550(0x80)).value, 50.2);
    eq(decode(D550, ok550(0xFF)).value, 100);
    eq(decode(D550, ok550(0)).value, 0);
    eq(decode(OBD, okObd(217)).value, 85.1);
    eq(decode(OBD, okObd(0x80)).raw, '41 52 80');
});
test('decode: refusals, no answer, wrong replies', () => {
    eq(decode(D550, [0x7F, 0x22, 0x31]), { state: 'refused', nrc: 0x31, raw: '7F 22 31' });
    eq(decode(D550, null).state, 'none');
    eq(decode(D550, []).state, 'none');
    eq(decode(D550, [0x62, 0x55, 0x0E, 0x10]).state, 'bad', 'another identifier');
    eq(decode(D550, [0x62, 0x55, 0x0D]).state, 'bad', 'no data byte');
    eq(decode(OBD, [0x41, 0x51, 0x01]).state, 'bad', 'another PID');
});

test('decodeSupport: PID 52 is bit 0x40 of the third byte of 01 40\'s list', () => {
    eq(decodeSupport([0x41, 0x40, 0x00, 0x00, 0x40, 0x00]).pid52, true);
    eq(decodeSupport([0x41, 0x40, 0xFF, 0xFF, 0xBF, 0xFF]).pid52, false, 'every PID but 52');
    eq(decodeSupport([0x41, 0x40, 0x00, 0x00, 0x00, 0x00]), { state: 'ok', pid52: false, raw: '41 40 00 00 00 00' });
    eq(decodeSupport([0x7F, 0x01, 0x12]).state, 'refused');
    eq(decodeSupport([0x41, 0x40, 0x00]).state, 'bad', 'too short');
    eq(decodeSupport(null).state, 'none');
});

/* ---------- the reader ---------- */
test('reader: probes both, auto uses the first that answers', async () => {
    const dme = fakeDme({ '550D': ok550(120), OBD52: okObd(120) });
    const r = new EthanolReader(dme.read, { prefer: () => 'auto' });
    eq(await r.poll(), '550D');
    eq(dme.asked, { '550D': 1, OBD52: 1, OBD40: 1 }, 'probe asks each once, and the PID list');
    near(r.current().value, 47.1, 0.05);
    await r.poll(); await r.poll();
    eq(dme.asked, { '550D': 3, OBD52: 1, OBD40: 1 }, 'then only the one in use');
});
test('reader: auto prefers a source above 0 % (a DME without a sensor reading may answer 0)', async () => {
    const dme = fakeDme({ '550D': ok550(0), OBD52: okObd(110) });
    const r = new EthanolReader(dme.read, { prefer: () => 'auto' });
    eq(await r.poll(), 'OBD52');
    near(r.current().value, 43.1, 0.05);
});
test('reader: only 0 % anywhere is still shown (it may be true)', async () => {
    const r = new EthanolReader(fakeDme({ '550D': [0x7F, 0x22, 0x31], OBD52: okObd(0) }).read, { prefer: () => 'auto' });
    eq(await r.poll(), 'OBD52');
    eq(r.current().value, 0);
    eq(r.results['550D'].state, 'refused');
});
test('reader: a source that missed the first probe (0 % from the other) is found within 30 s', async () => {
    let t = 0;
    // 550D: no answer at first (the DME just woken), then E9.8; OBD 52: 0 % (the tune doesn't fill it)
    const dme = fakeDme({ '550D': (n) => (n <= 2 ? null : ok550(25)), OBD52: okObd(0) });
    const r = new EthanolReader(dme.read, { prefer: () => 'auto', now: () => t });
    eq(await r.poll(), 'OBD52');
    eq(dme.asked['550D'], 2, 'no answer: asked once more in the same probe');
    eq(r.current().value, 0);
    t = 10000; await r.poll();
    eq(dme.asked['550D'], 2, 'not before 30 s');
    t = 31000;
    eq(await r.poll(), '550D', 'probed again while it reads 0 %');
    near(r.current().value, 9.8, 0.05);
    const obd = dme.asked.OBD52;
    t = 120000; await r.poll(); t = 200000; await r.poll();
    eq(dme.asked.OBD52, obd, 'a reading above 0: no more probes, only 550D read');
    eq(dme.asked['550D'], 5);
});
test('reader: nothing answers -> no source, no reading, results say why', async () => {
    const r = new EthanolReader(fakeDme({ '550D': [0x7F, 0x22, 0x31], OBD52: new Error('link down') }).read, { prefer: () => 'auto' });
    eq(await r.poll(), null);
    eq(r.current(), null);
    eq(r.results.OBD52.state, 'none', 'a throwing link counts as no answer');
});
test('reader: a source asked for in the settings is used, or none', async () => {
    let pref = 'OBD52';
    const dme = fakeDme({ '550D': ok550(100), OBD52: [0x7F, 0x01, 0x12] });
    const r = new EthanolReader(dme.read, { prefer: () => pref });
    eq(await r.poll(), null, 'OBD 52 refuses: not silently swapped for 550D');
    pref = '550D';
    eq(await r.poll(), '550D', 'a changed setting probes again');
});
test('reader: 3 failures in a row -> probes again, and finds the other source', async () => {
    const dme = fakeDme({ '550D': (n) => (n <= 1 ? ok550(100) : null), OBD52: okObd(90) });
    const r = new EthanolReader(dme.read, { prefer: () => 'auto' });
    eq(await r.poll(), '550D');
    for (let i = 0; i < 3; i++) await r.poll();
    eq(r.fails, 3);
    near(r.current().value, 39.2, 0.05, 'the last good value stays');
    await r.poll();
    eq(r.using, 'OBD52');
});
test('reader: a request not sent (cancelled) is no news', async () => {
    const r = new EthanolReader(() => Promise.resolve(undefined), { prefer: () => 'auto' });
    await r.poll();
    eq(r.results, {});
});
test('reader: reprobe() asks every source again', async () => {
    const dme = fakeDme({ '550D': ok550(100), OBD52: okObd(100) });
    const r = new EthanolReader(dme.read, { prefer: () => 'auto' });
    await r.poll(); r.reprobe(); await r.poll();
    eq(dme.asked, { '550D': 2, OBD52: 2, OBD40: 2 });
});

test('reader: the probe also asks whether the DME lists PID 52; polls don\'t', async () => {
    const dme = fakeDme({ '550D': [0x7F, 0x22, 0x31], OBD52: okObd(130), OBD40: [0x41, 0x40, 0x00, 0x00, 0x40, 0x00] });
    const r = new EthanolReader(dme.read, { prefer: () => 'auto' });
    await r.poll();
    eq([r.support.state, r.support.pid52], ['ok', true]);
    await r.poll(); await r.poll();
    eq(dme.asked.OBD40, 1);
    const quiet = new EthanolReader(fakeDme({ OBD40: new Error('x') }).read, { prefer: () => 'auto' });
    await quiet.poll();
    eq(quiet.support.state, 'none', 'a throwing link: no answer');
});

/* ---------- fill-up ---------- */
test('read-only link: 23 only for the exact memory reads listed when it was made', () => {
    const mem = RO.memoryRequests([{ target: 0x12, address: 0x50001234, size: 4 }]);
    const throws = (f, msg) => { let ok = false; try { f(); } catch (e) { ok = /read-only/.test(e.message); } if (!ok) throw new Error(msg); };
    RO.check(0x12, 0x23, [0x14, 0x50, 0x00, 0x12, 0x34, 4], false, mem);                       // the listed one
    throws(() => RO.check(0x12, 0x23, [0x14, 0x50, 0x00, 0x12, 0x35, 4], false, mem), 'another address');
    throws(() => RO.check(0x12, 0x23, [0x14, 0x50, 0x00, 0x12, 0x34, 8], false, mem), 'more bytes');
    throws(() => RO.check(0x40, 0x23, [0x14, 0x50, 0x00, 0x12, 0x34, 4], false, mem), 'another unit');
    throws(() => RO.check(0x12, 0x23, [0x14, 0x50, 0x00, 0x12, 0x34, 4], false), 'no list: no 23 at all');
    throws(() => RO.check(0xDF, 0x23, [0x14, 0x50, 0x00, 0x12, 0x34, 4], true, mem), 'never functional');
    throws(() => RO.check(0x12, 0x3D, [0x14, 0x50, 0x00, 0x12, 0x34, 4, 0], false, mem), 'writing memory (3D) stays refused');
    throws(() => RO.memoryRequests([{ target: 0x12, address: 0x50001234, size: 64 }]), 'at most 8 bytes');
    throws(() => RO.memoryRequests([{ target: 0xDF, address: 1, size: 1 }]), 'one unit');
    RO.check(0x12, 0x22, [0x55, 0x0D], false, mem);                                              // reads stay as they were
    eq(Object.isFrozen(mem) && Object.isFrozen(mem[0]), true, 'fixed once made');
});
test('read-only link: a listed range, read in pieces no bigger than its own', () => {
    const mem = RO.memoryRequests([{ target: 0x12, from: 0x50038000, length: 0x400, piece: 0x40 }]);
    const req = (a, n) => [0x14, (a >>> 24) & 0xFF, (a >>> 16) & 0xFF, (a >>> 8) & 0xFF, a & 0xFF, n];
    const throws = (f, msg) => { let ok = false; try { f(); } catch (e) { ok = /read-only/.test(e.message); } if (!ok) throw new Error(msg); };
    RO.check(0x12, 0x23, req(0x50038000, 0x40), false, mem);
    RO.check(0x12, 0x23, req(0x500383C0, 0x40), false, mem);
    throws(() => RO.check(0x12, 0x23, req(0x500383C1, 0x40), false, mem), 'past its end');
    throws(() => RO.check(0x12, 0x23, req(0x50037FFF, 1), false, mem), 'before it');
    throws(() => RO.check(0x12, 0x23, req(0x50038000, 0x41), false, mem), 'a bigger piece');
    throws(() => RO.check(0x12, 0x23, [0x24, 0x50, 0x03, 0x80, 0x00, 0, 4], false, mem), 'another address format');
    throws(() => RO.memoryRequests([{ target: 0x12, from: 0, length: 0x2000, piece: 0x40 }]), 'at most 4 KB');
    throws(() => RO.memoryRequests([{ target: 0x12, from: 0, length: 0x100, piece: 0x80 }]), 'pieces of at most 64');
});
test('RAM channel: the source from bm3_ram.js; 23 14 <address> <size> -> 63 <bytes>, decoded as its type', () => {
    eq(ramSource({ address: null }), null, 'no address: no source');
    eq(ramSource({ address: 'nonsense' }), null);
    const raw = ramSource({ address: '0x50001234', type: null });
    eq([raw.key, raw.sid, raw.data, raw.size], ['RAM', 0x23, [0x14, 0x50, 0x00, 0x12, 0x34, 4], 4]);
    const r1 = decode(raw, [0x63, 25, 0, 0, 0]);
    eq(r1.state, 'raw', 'type not set: shown, not used');
    ok(r1.candidates.some((c) => c.type === 'u8_255' && c.value === 9.8), JSON.stringify(r1.candidates));
    const f = Buffer.alloc(4); f.writeFloatBE(9.6, 0);
    const typed = ramSource({ address: '0x50001234', type: 'f32' });
    eq(decode(typed, [0x63].concat(Array.from(f))).value, 9.6);
    eq(decode(typed, [0x7F, 0x23, 0x31]).state, 'refused');
    eq(decode(typed, [0x63, 1]).state, 'bad', 'too short');
    ok(candidates([0x03, 0xD4, 0, 0]).some((c) => c.type === 'u16_100' && c.value === 9.8), '980 / 100');
});
test('reader: with a RAM channel, Auto uses it first when it reads above 0 %', async () => {
    const ram = ramSource({ address: '0x50001234', type: 'u8_255' });
    const asked = {};
    const read = (s) => { asked[s.key] = (asked[s.key] || 0) + 1; return Promise.resolve(s.key === 'RAM' ? [0x63, 25, 0, 0, 0] : s.key === '550D' ? ok550(0) : s.key === 'OBD52' ? okObd(0) : null); };
    const r = new EthanolReader(read, { prefer: () => 'auto', sources: [ram].concat(SOURCES) });
    eq(await r.poll(), 'RAM');
    eq(r.current().value, 9.8);
    await r.poll();
    eq(asked.RAM, 2, 'then read alone');
});
/** The owner's channel and its second copy, over a fake DME: ram / copy are the replies (or functions of the ask's number). */
function twoCopies(ram, copy, std) {
    const src = ramSource({ address: '0x60038096', type: 'u8', exact: true, copy: '0x60038140' });
    const asked = { RAM: 0, COPY: 0 };
    const val = (a, n) => (typeof a === 'function' ? a(n) : a);
    const read = (s) => {
        if (s.address === 0x60038140) return Promise.resolve(val(copy, ++asked.COPY));
        if (s.address === 0x60038096) return Promise.resolve(val(ram, ++asked.RAM));
        return Promise.resolve(s.key === '550D' ? ok550(std || 0) : s.key === 'OBD52' ? okObd(0) : null);
    };
    return { r: new EthanolReader(read, { prefer: () => 'auto', sources: [src].concat(SOURCES) }), src, asked };
}
test('RAM channel: a second copy has its own one-byte read; a bad copy address: none', () => {
    const { src } = twoCopies();
    eq(src.data, [0x14, 0x60, 0x03, 0x80, 0x96, 1]);
    eq([src.copy.data, src.copy.ram], [[0x14, 0x60, 0x03, 0x81, 0x40, 1], true]);
    eq(ramSource({ address: '0x60038096', type: 'u8', exact: true }).copy, null);
    eq(ramSource({ address: '0x60038096', type: 'u8', exact: true, copy: 'nonsense' }).copy, null);
});
test('bm3_ram.js: shipped without an address (it belongs to one bootmod3 build)', () => {
    eq(ramSource(require(path.join(APP, 'bm3_ram'))), null);
});
test('reader: both copies agree: the first one\'s value is the reading', async () => {
    const { r } = twoCopies([0x63, 31], [0x63, 32]);
    eq(await r.poll(), 'RAM');
    eq([r.current().value, r.results.RAM.copy], [31, 32]);
});
test('reader: the copies disagree (the address moved): not believed, and the DME\'s 0 % isn\'t shown instead', async () => {
    const { r } = twoCopies([0x63, 77], [0x63, 3]);
    eq(await r.poll(), null);
    eq(r.current(), null, 'no reading rather than a wrong one');
    eq([r.results.RAM.state, r.results.RAM.first, r.results.RAM.copy], ['mismatch', 77, 3]);
});
test('reader: a second copy that is no percentage counts as disagreeing', async () => {
    const { r } = twoCopies([0x63, 12], [0x63, 0xFF]);
    eq(await r.poll(), null);
    eq(r.results.RAM.state, 'mismatch');
});
test('reader: the copies disagree, another source reads above 0 %: that one is used', async () => {
    const { r } = twoCopies([0x63, 77], [0x63, 3], 80);
    eq(await r.poll(), '550D');
});
test('reader: a disagreement once (the value changing between the two reads) is asked again, or passes', async () => {
    const a = twoCopies([0x63, 40], (n) => [0x63, n === 1 ? 10 : 40]);
    eq(await a.r.poll(), 'RAM', 'in a probe: asked once more');
    const b = twoCopies([0x63, 40], (n) => [0x63, n === 2 ? 10 : 40]);
    await b.r.poll(); await b.r.poll();
    eq([b.r.using, b.r.fails, b.r.current().value], ['RAM', 1, 40]);
    await b.r.poll();
    eq([b.r.using, b.r.fails], ['RAM', 0]);
});
test('reader: the second copy gives no answer: the first still counts; cancelled: no news', async () => {
    const a = twoCopies([0x63, 31], null);
    eq(await a.r.poll(), 'RAM');
    eq([a.r.current().value, a.r.results.RAM.copy], [31, null]);
    const b = twoCopies([0x63, 31], undefined);
    await b.r.poll();
    eq(b.r.results.RAM, undefined);
});
test('reader: bootmod3\'s channel gives no answer: the DME\'s own 0 % isn\'t taken for the fuel; it comes back by itself', async () => {
    const { r } = twoCopies((n) => (n <= 2 ? null : [0x63, 31]), [0x63, 31]);
    eq(await r.poll(), null);
    eq(r.current(), null);
    eq(await r.poll(), 'RAM');
    eq(r.current().value, 31);
});
test('reader: other sources set: a reading of one that is gone goes too, also one still on its way', async () => {
    const { r } = twoCopies([0x63, 31], [0x63, 31], 80);
    await r.poll();
    eq(r.current().source, 'RAM');
    r.setSources(SOURCES);
    eq([r.current(), r.using, r.results.RAM], [null, null, undefined]);
    eq(await r.poll(), '550D');
    // the channel's reply arrives after the change
    let answer = null;
    const b = twoCopies(() => null, [0x63, 31], 80);
    const std = b.r.read;
    b.r.read = (s) => (s.ram && !s.copy ? std(s) : s.ram ? new Promise((res) => { answer = () => res([0x63, 31]); }) : std(s));
    const going = b.r.poll();
    b.r.setSources(SOURCES);
    answer();
    await going;
    eq([b.r.results.RAM, b.r.using === 'RAM', b.r.current() && b.r.current().source === 'RAM'], [undefined, false, false]);
});
test('reader: a channel just found: the 0 % read before it isn\'t the reading any more', async () => {
    const r = new EthanolReader(fakeDme({ '550D': ok550(0), OBD52: okObd(0) }).read, { prefer: () => 'auto' });
    await r.poll();
    eq(r.current().value, 0);
    r.setSources([twoCopies().src].concat(SOURCES));
    eq(r.current(), null);
});
test('reader: looking for the tune\'s channel: the DME\'s 0 % isn\'t a reading, more than 0 is', async () => {
    let looking = true;
    const opts = { prefer: () => 'auto', looking: () => looking };
    const r = new EthanolReader(fakeDme({ '550D': ok550(0), OBD52: okObd(0) }).read, opts);
    eq([await r.poll(), r.current()], [null, null]);
    looking = false;
    eq([await r.poll(), r.current().value], ['550D', 0]);
    looking = true;
    eq(await new EthanolReader(fakeDme({ '550D': ok550(80), OBD52: okObd(0) }).read, opts).poll(), '550D');
});
test('bm3find: which place is read: the one set in bm3_ram.js, until looked for again; then the one found', async () => {
    const SET = 0x60038096, fs = memFs(), m = fakeMemory({ e: 9.8 });
    // a place found before the address was set doesn't replace it
    fs.files['/w'] = JSON.stringify({ rom: 'R4C9L8S02KTYZ1', base: 0x4005E000, candidates: ['150:u8'], lo: 10, hi: 10, scans: 1, found: { address: 0x4005E096, type: 'u8' }, at: 0, e: 10 });
    let f = new Bm3Finder(m.read, { fs, file: '/w' }).load();
    eq(f.place(SET), 'set');
    eq(f.place(null), { address: 0x4005E096, type: 'u8' }, 'nothing set: the one found');
    // looked for again: from nothing, the build read anew (a bootmod3 update moves the block)
    f.lookAgain(SET);
    eq([f.place(SET), f.status().count, f.status().rom], [null, null, null]);
    await f.scan(10);
    eq(f.status().base, 0x60038000);
    f = new Bm3Finder(m.read, { fs, file: '/w' }).load();
    eq(f.place(SET), null, 'still looking after a restart');
    f.pick('418:u8_255');
    f = new Bm3Finder(m.read, { fs, file: '/w' }).load();
    eq(f.place(SET).address, 0x600381A2, 'the one found is read, also after a restart');
    eq(f.place(0x60038200), 'set', 'a new address set in bm3_ram.js: that one');
    f.forget();
    eq(f.place(SET), 'set', 'forgotten: back to the one set');
});
/** A fake DME memory: the marker and a bootmod3 block (at 0x60038000) with the ethanol value at +0x1A2 (u8 x 100/255),
 * answering 23 reads; maxPiece: longer reads are refused (NRC 0x10). */
function fakeMemory(opts) {
    const o = opts || {}, mem = new Map();
    const marker = Buffer.alloc(255, 0);
    Buffer.from('BM3_').copy(marker, 0); Buffer.from('~|~').copy(marker, 68); Buffer.from('______#R4C9H5V02OKLX0\0', 'latin1').copy(marker, 71);
    for (let i = 0; i < 255; i++) mem.set(BLK.MARKER + i, marker[i]);
    const base = 0x60038000;
    for (let i = 0; i < BLK.BLOCK_SIZE; i++) mem.set(base + i, (i * 37 + 11) % 7 === 0 ? 10 : 0);   // some bytes that read "10" anyway
    const setE = (e) => mem.set(base + 0x1A2, Math.round(e * 255 / 100));
    setE(o.e || 9.8);
    const reads = [];
    const read = (s) => {
        const d = s.data, a = ((d[1] << 24) | (d[2] << 16) | (d[3] << 8) | d[4]) >>> 0, n = d[5];
        reads.push(n);
        if (o.maxPiece && n > o.maxPiece) return Promise.resolve([0x7F, 0x23, 0x10]);
        const out = [0x63];
        for (let i = 0; i < n; i++) out.push(mem.has(a + i) ? mem.get(a + i) : 0);
        return Promise.resolve(out);
    };
    return { read, setE, reads, base };
}
test('bm3find: the build from the marker; the block scanned; a fill-up later narrows it to one place, then it is used', async () => {
    eq(markerRom(Buffer.concat([Buffer.from('BM3_'), Buffer.alloc(64), Buffer.from('~|~___#R4C9H5V02OKLX0\0', 'latin1')])), 'R4C9H5V02OKLX0');
    const fs = memFs(), m = fakeMemory({ e: 9.8 });
    const f = new Bm3Finder(m.read, { fs, file: '/d/f.json', now: () => 0 });
    let st = await f.scan(10);
    eq([st.state, st.rom, st.base], ['many', 'R4C9H5V02OKLX0', 0x60038000]);
    ok(st.count > 5, st.count + ' places read like E10 at first');
    st = await f.scan(10);
    eq(st.state, 'many', 'the same gauge value again narrows nothing');
    m.setE(31);                                      // a fill-up: the driver sets the new value from the gauge
    st = await f.scan(31);
    eq([st.state, st.found], ['found', { address: 0x600381A2, type: 'u8_255' }]);
    eq(new Bm3Finder(m.read, { fs, file: '/d/f.json' }).load().status().found.address, 0x600381A2, 'kept');
});
test('bm3find: one candidate without a change in the gauge value isn\'t taken yet; long reads refused: shorter pieces', async () => {
    const m = fakeMemory({ e: 9.8, maxPiece: 0x10 });
    const f = new Bm3Finder(m.read, { fs: memFs(), file: '/x' });
    f.s.candidates = ['418:u8_255']; f.s.lo = 10; f.s.hi = 10; f.s.base = m.base; f.s.rom = 'R4C9H5V02';
    const st = await f.scan(10);
    eq([st.state, st.found], ['one', null], 'confirmed only across a fill-up');
    ok(m.reads.every((n) => n <= 0x40) && m.reads.some((n) => n === 0x10), 'fell back to 16-byte reads');
});
test('bm3find: watched between looks: a live value shows itself, one straying from the gauge goes; picked by the driver', async () => {
    let t = 0;
    const m = fakeMemory({ e: 9.8 }), fs = memFs();
    const f = new Bm3Finder(m.read, { fs, file: '/f', now: () => t });
    await f.scan(10);
    const n0 = f.status().count;
    for (let k = 0; k < 4; k++) { m.setE(k % 2 ? 9.4 : 9.8); t += 5000; await f.watch(); }     // the sensor wobbles
    const top = f.ranked()[0];
    eq([top.address, top.moves > 0], [0x600381A2, true], 'the live one first');
    m.setE(31); t += 5000; await f.watch();                                                    // far from E10 (a wrong value)
    ok(!f.s.candidates.some((c) => c.indexOf('418:') === 0), 'strayed from the gauge: dropped');
    ok(f.status().count <= n0);
    const g = new Bm3Finder(fakeMemory({ e: 9.8 }).read, { fs: memFs(), file: '/g', now: () => 0 });
    await g.scan(10);
    eq(g.pick('418:u8_255'), { address: 0x600381A2, type: 'u8_255', picked: true });
    eq(g.status().state, 'found');
    eq(g.pick('9999:u8'), null, 'only a candidate');
});
test('bm3find: by itself: after a minute of reads, the one live value near the gauge is taken; two live: it waits', async () => {
    let t = 0;
    const m = fakeMemory({ e: 9.8 });
    const f = new Bm3Finder(m.read, { fs: memFs(), file: '/a', now: () => t });
    await f.scan(10);
    for (let k = 0; k < 11; k++) { m.setE(k % 3 ? 9.4 : 9.8); t += 5000; await f.watch(); }
    eq(f.status().found, null, 'not before 12 reads');
    m.setE(9.0); t += 5000; await f.watch();
    eq(f.status().found, { address: 0x600381A2, type: 'u8_255', auto: true });
    // a second live place (another value wobbling near 10 at +0x2F0): no pick
    const m2 = fakeMemory({ e: 9.8 });
    const g = new Bm3Finder((s) => m2.read(s), { fs: memFs(), file: '/b', now: () => t });
    await g.scan(10);
    g.s.candidates.push('752:u8'); g.s.candidates = g.s.candidates.filter((c, i, a) => a.indexOf(c) === i);
    let flip = 0;
    const read2 = m2.read;
    g.read = (s) => read2(s).then((r) => { const a = ((s.data[1] << 24) | (s.data[2] << 16) | (s.data[3] << 8) | s.data[4]) >>> 0, at = 0x600382F0 - a;
        if (r && r[0] === 0x63 && at >= 0 && at < s.data[5]) r[1 + at] = (flip++ % 2) ? 9 : 11; return r; });
    for (let k = 0; k < 14; k++) { m2.setE(k % 2 ? 9.4 : 9.8); t += 5000; await g.watch(); }
    eq(g.status().found, null, 'two live: waits for a fill-up');
});
test('bm3find: peek: once found, the other candidates still show their values; nothing dropped or picked', async () => {
    let t = 0;
    const m = fakeMemory({ e: 9.8 });
    const f = new Bm3Finder(m.read, { fs: memFs(), file: '/p', now: () => t });
    await f.scan(10);
    f.pick('418:u8_255');
    const n = f.s.candidates.length;
    eq((await f.watch()).found.address, 0x600381A2, 'a plain watch does nothing once found');
    m.setE(31); t += 5000;
    await f.watch({ peek: true });
    eq(f.s.candidates.length, n, 'nothing dropped');
    eq(f.ranked().filter((c) => c.key === '418:u8_255')[0].now, 30.98, 'values now');
    eq(f.status().found.picked, true, 'the pick kept');
});
test('bm3find: kept by 0.8.0 without the gauge value: taken from its one value; after the drive, watched without dropping', async () => {
    let t = 0;
    const fs = memFs();
    fs.files['/o'] = JSON.stringify({ rom: 'R4C9L8S02KTYZ1', base: 0x60038000, candidates: ['418:u8_255', '5:u8'], lo: 10, hi: 10, scans: 1, found: null, at: 0 });
    const m = fakeMemory({ e: 31 });
    const f = new Bm3Finder(m.read, { fs, file: '/o', now: () => t }).load();
    eq(f.s.e, 10);
    t = 2 * 3600 * 1000; await f.watch();
    eq(f.s.candidates.length, 2, 'hours later (maybe a fill-up since): nothing dropped');
    eq(f.ranked().filter((c) => c.key === '418:u8_255')[0].now, 30.98, 'its value shown');
});
test('bm3find: no marker, an unknown build, a DME that refuses: said, nothing found', async () => {
    let st = await new Bm3Finder((s) => Promise.resolve([0x63].concat(new Array(s.data[5]).fill(0))), { fs: memFs(), file: '/x' }).scan(10);
    eq(st.state, 'error'); ok(/no bootmod3 marker/.test(st.why), st.why);
    const unknown = (s) => { const n = s.data[5]; const b = Buffer.alloc(255); Buffer.from('BM3_').copy(b); Buffer.from('~|~_#Z9Z9Z9Z9Z_\0', 'latin1').copy(b, 68);
        const a = ((s.data[1] << 24) | (s.data[2] << 16) | (s.data[3] << 8) | s.data[4]) >>> 0, at = a - BLK.MARKER; return Promise.resolve([0x63].concat(Array.from(b.slice(at, at + n)))); };
    st = await new Bm3Finder(unknown, { fs: memFs(), file: '/x' }).scan(10);
    ok(/isn't known yet/.test(st.why), st.why);
    st = await new Bm3Finder(() => Promise.resolve([0x7F, 0x23, 0x31]), { fs: memFs(), file: '/x' }).scan(10);
    ok(/refuses memory reads/.test(st.why), st.why);
});
test('plan: reaches the target (60 l tank, 24 l at E49 -> E30 with E85 and E10)', () => {
    const p = plan({ tank: 60, nowL: 24, nowE: 49, target: 30, e85: 85, pump: 10 });
    eq([p.room, p.e85L, p.pumpL, p.result, p.reachable], [36, 3.5, 32.5, 30, true]);
    near((24 * 49 + p.e85L * 85 + p.pumpL * 10) / 60, 30, 0.1, 'the mix');
    eq([p.e85Only, p.pumpOnly], [70.6, 25.6]);
});
test('plan: filling to an amount, not the full tank (4 gal of E10 in it, to 10 gal at E30)', () => {
    const r = plan({ tank: 10, nowL: 4, nowE: 10, target: 30, e85: 85, pump: 10 });
    eq([r.room, r.e85L, r.pumpL, r.result, r.reachable], [6, 2.7, 3.3, 30, true]);
    const add = plan({ tank: 4 + 8, nowL: 4, nowE: 10, target: 30, e85: 85, pump: 10 });       // adding 8 gal
    eq([add.room, add.reachable], [8, true]);
    near(add.e85L, 3.2, 0.05);
});
test('plan: too much ethanol already / not enough room', () => {
    const hi = plan({ tank: 60, nowL: 40, nowE: 80, target: 30, e85: 85, pump: 10 });
    eq([hi.reachable, hi.e85L, hi.pumpL, hi.result], [false, 0, 20, 56.7]);
    if (!/too much ethanol/.test(hi.why)) throw new Error(hi.why);
    const lo = plan({ tank: 60, nowL: 50, nowE: 10, target: 85, e85: 85, pump: 10 });
    eq([lo.reachable, lo.e85L, lo.pumpL], [false, 10, 0]);
    if (!/not enough room/.test(lo.why)) throw new Error(lo.why);
});
test('plan: full tank, bad settings', () => {
    eq(plan({ tank: 60, nowL: 60, nowE: 30, target: 30, e85: 85, pump: 10 }).why, 'the tank is full');
    eq(plan({ tank: 60, nowL: 80, nowE: 30, target: 30, e85: 85, pump: 10 }).room, 0, 'more than the tank: full');
    eq(plan({ tank: 0, nowL: 0, nowE: 0, target: 30, e85: 85, pump: 10 }).reachable, false);
    eq(plan({ tank: 60, nowL: 10, nowE: 0, target: 30, e85: 10, pump: 10 }).reachable, false, 'E85 not above pump fuel');
});

test('units: litres and US gallons; unknown -> litres', () => {
    const gal = unitOf('gal');
    near(toUnit(3.785411784, gal), 1, 1e-9);
    near(toLitres(15.9, gal), 60.19, 0.01);
    near(toUnit(toLitres(21.9, gal), gal), 21.9, 1e-9, 'round trip');
    eq(unitOf('nope').key, 'l');
    eq([unitOf('l').step, gal.step, gal.dec], [5, 1, 1]);
});
test('plan in US gallons: the same blend as in litres, rounded to 0.1 gal', () => {
    const gal = unitOf('gal'), g = (l) => toUnit(l, gal);
    const L = plan({ tank: 60, nowL: 24, nowE: 49, target: 30, e85: 85, pump: 10 });
    const G = plan({ tank: g(60), nowL: g(24), nowE: 49, target: 30, e85: 85, pump: 10 });
    eq([G.room, G.e85L, G.pumpL], [9.5, 0.9, 8.6]);
    eq([G.result, G.reachable, G.e85Only, G.pumpOnly], [L.result, L.reachable, L.e85Only, L.pumpOnly]);
    near(toLitres(G.e85L, gal), L.e85L, 0.2, 'E85 within the rounding');
    // a 15.6 gal tank (G20) a quarter full of E10, to E50 with 93 (E10) and E85
    const q = plan({ tank: 15.6, nowL: 3.9, nowE: 10, target: 50, e85: 85, pump: 10 });
    near((3.9 * 10 + q.e85L * 85 + q.pumpL * 10) / 15.6, 50, 0.3);
    near(q.e85L + q.pumpL, 11.7, 1e-9, 'the room filled');
});
test('plan: names the pump fuel in why; a nearly full tank (under 1 %) is full in any unit', () => {
    const hi = plan({ tank: 15.6, nowL: 10, nowE: 80, target: 30, e85: 85, pump: 10, pumpName: '93 octane' });
    if (!/93 octane alone/.test(hi.why)) throw new Error(hi.why);
    eq(plan({ tank: 15.6, nowL: 15.5, nowE: 30, target: 30, e85: 85, pump: 10 }).why, 'the tank is full');
    eq(plan({ tank: 15.6, nowL: 15, nowE: 30, target: 30, e85: 85, pump: 10 }).room, 0.6, '0.6 gal still fits');
});

/* ---------- history ---------- */
function memFs() {
    const files = {};
    return { files, readFileSync: (f) => { if (!(f in files)) throw new Error('ENOENT'); return files[f]; }, writeFileSync: (f, d) => { files[f] = d; } };
}
test('history: keeps a change of 1 % or more, else one every 10 minutes', () => {
    const fs = memFs(), h = new History('h.json', { fs, now: () => 0 }).load();
    const T = 1e12;
    eq(h.add(40, T), true, 'first');
    eq(h.add(40.6, T + 5000), false, 'under 1 %');
    eq(h.add(41.2, T + 10000), true, '1 % or more');
    eq(h.add(41.2, T + 10000 + MAX_GAP), true, 'after 10 minutes');
    eq(h.add(50, T), false, 'the clock went back');
    eq(h.add(NaN, T + 2 * MAX_GAP), false, 'not a number');
    eq(h.since(T + 5000).length, 2);
});
test('history: saved and loaded again; a broken file starts afresh', () => {
    const fs = memFs(), h = new History('h.json', { fs }).load();
    h.add(30, 1e12); h.add(45, 1e12 + 1000); h.flush();
    eq(new History('h.json', { fs }).load().points, [[1e12, 30], [1e12 + 1000, 45]]);
    fs.files['h.json'] = '{nope';
    eq(new History('h.json', { fs }).load().points, []);
});

/* ---------- tank size ---------- */
/** feed a level held for a while (readings every 10 s, as the app polls), from time at; returns the time after */
function hold(t, l, at, ms) { for (let x = 0; x <= (ms || HOLD_MS + 10000); x += 10000) t.feed(l, at + x); return at + (ms || HOLD_MS + 10000) + 10000; }
test('tank: a fill-up held 20 s is learned as the size', () => {
    const t = new TankLearner('t.json', { fs: memFs() }).load();
    let at = 1e12;
    at = hold(t, 14, at);
    eq(t.size(), null, 'a part-full tank alone: not learned (the setting is used)');
    at = hold(t, 59, at);
    eq(t.size(), 59, 'after 14 -> 59 l');
});
test('tank: opening the app with a part-full tank never sets the size', () => {
    const t = new TankLearner('t.json', { fs: memFs() }).load();
    let at = 1e12;
    at = hold(t, 40, at); at = hold(t, 38, at); at = hold(t, 35, at);
    eq([t.size(), t.state().maxL], [null, 40], 'only a lower bound');
});
test('tank: sloshing and single readings don\'t count', () => {
    const t = new TankLearner('t.json', { fs: memFs() }).load();
    let at = 1e12;
    at = hold(t, 20, at);
    t.feed(60, at); t.feed(20, at + 5000); t.feed(61, at + 10000);      // jumps, never held
    eq(t.size(), null);
    at = hold(t, 50, at + 20000, 10000);                                   // held only 10 s
    eq(t.size(), null);
    at = hold(t, 50.5, at); t.feed(51.4, at); t.feed(50.2, at + 10000);   // within 1.5 l: one held level
    eq(t.size(), 50);
});
test('tank: a partial fill-up first, a full one later raises it; never lowers', () => {
    const t = new TankLearner('t.json', { fs: memFs() }).load();
    let at = 1e12;
    at = hold(t, 15, at); at = hold(t, 40, at);
    eq(t.size(), 40, 'partial: too small, the best known');
    at = hold(t, 30, at); at = hold(t, 59, at);
    eq(t.size(), 59);
    at = hold(t, 20, at); at = hold(t, 45, at);
    eq(t.size(), 59, 'a later partial fill-up keeps it');
});
test('tank: kept across restarts, also a fill-up while the app wasn\'t running', () => {
    const fs = memFs();
    let t = new TankLearner('t.json', { fs }).load(), at = 1e12;
    at = hold(t, 12, at);
    t = new TankLearner('t.json', { fs }).load();          // restart: filled up meanwhile
    at = hold(t, 58, at + 3600e3);
    eq(t.size(), 58);
    eq(new TankLearner('t.json', { fs }).load().size(), 58, 'loaded again');
});
test('tank: forget() learns again; nonsense levels ignored', () => {
    const t = new TankLearner('t.json', { fs: memFs() }).load();
    let at = 1e12;
    at = hold(t, 10, at); at = hold(t, 59, at);
    t.forget();
    eq(t.size(), null);
    at = hold(t, 20, at); at = hold(t, 68, at);
    eq(t.size(), 68, 'the next fill-up');
    [0, -3, 255, NaN, 'x'].forEach((v) => eq(t.feed(v, at), false));
    const small = new TankLearner('t.json', { fs: memFs() }).load();
    at = hold(small, 2, at); at = hold(small, 12, at);
    eq(small.size(), null, 'a 12 l tank isn\'t believed');
});


/* ---------- Pull Guard (pullguard.js) ---------- */
const PG = require(path.join(APP, 'pullguard'));
/** a reply to 22 <dids> from values { name: value } (the engine unit's own scalings); names not given go unanswered */
function pgReply(dids, vals) {
    const out = [0x62];
    dids.forEach((did) => {
        const d = PG.DIDS[did];
        if (!(d.n in vals)) return;
        let raw = Math.round((vals[d.n] - (d.o || 0)) / d.k);
        const two = d.t === 'u16' || d.t === 's16';
        if (raw < 0) raw += two ? 65536 : 256;
        out.push(did >> 8, did & 0xFF);
        if (two) out.push((raw >> 8) & 0xFF, raw & 0xFF); else out.push(raw & 0xFF);
    });
    return out.length > 1 ? out : [0x7F, 0x22, 0x31];
}
/** a clean pull's readings at an rpm, with any of them changed */
function pgClean(rpm, over) {
    return Object.assign({ boost: 2400, boostT: 2400, lam: 0.82, lamT: 0.82, rail: 30, railT: 30, knock: 0, pedalD: 100,
        ign1: 12, ign2: 12, ign3: 12, ign4: 12, ign5: 12, ign6: 12, knockFlag: 0, lp: 550, iat: 35, cat: 40, amb: 1013 }, typeof over === 'function' ? over(rpm) : over || {});
}
/** frames as the guard keeps them: every value at each rpm from 2000 to 6500 */
function pgFrames(over) {
    const fs_ = [];
    for (let rpm = 2000; rpm <= 6500; rpm += 250) fs_.push(Object.assign({ t: rpm, rpm }, PG.decode(pgReply(Object.keys(PG.DIDS).map(Number), pgClean(rpm, over)))));
    return fs_;
}
test('pull guard: decode: each identifier\'s scaling, signed ones, an unanswered one absent, FFFF no value', () => {
    const v = PG.decode(pgReply([0x4205, 0x554C, 0x4A4D, 0x580F, 0x5889], { boost: 2500, knock: -1.5, ign4: -3.2, iat: 41.25, lam: 0.85 }));
    near(v.boost, 2500, 0.05); near(v.knock, -1.5, 1e-9); near(v.ign4, -3.2, 1e-9); near(v.iat, 41.25, 1e-9); near(v.lam, 0.85, 0.0002);
    eq(PG.decode([0x62, 0x58, 0xEF, 0xFF, 0xFF, 0x58, 0x37, 0x00, 0x10]), { railT: 0.008 }, 'FFFF: no value; the next one still read');
    eq(PG.decode([0x7F, 0x22, 0x31]), {});
    eq(PG.GROUP_A.length <= 8 && PG.GROUP_B.length <= 8 && PG.GROUP_C.length <= 8, true, 'each request within the link\'s 8 identifiers');
});
test('pull guard: a clean pull is OK; each check finds its fault, worst first', () => {
    eq(PG.evaluate(pgFrames()).level, 'ok');
    const v = (over) => PG.evaluate(pgFrames(over));
    eq(v({ knock: 4 }).level, 'watch'); ok(/knock retard 4\.1°/.test(v({ knock: 4 }).reasons[0].text), 'in the unit\'s 0.375° steps');
    eq(v({ knock: 7 }).level, 'stop');
    const c = v({ ign4: 8.8 });
    eq(c.level, 'watch'); ok(/cylinder 4 pulled 3\.2°/.test(c.reasons[0].text), c.reasons[0].text);
    eq(v({ ign2: 6 }).level, 'stop', 'a cylinder 6° behind');
    eq(v({ lam: 0.87 }).level, 'watch'); eq(v({ lam: 0.90 }).level, 'stop');
    const r = v({ rail: 25.5 });
    eq(r.level, 'watch'); ok(/rail pressure 15 % under/.test(r.reasons[0].text), r.reasons[0].text);
    eq(v({ rail: 22 }).level, 'stop');
    // the in-tank pump giving up as the revs climb
    eq(v((rpm) => ({ lp: rpm > 4500 ? 270 : 550 })).level, 'stop');
    eq(v({ boost: 2600 }).level, 'watch', 'overboost 200 hPa');
    eq(v({ boost: 2700 }).level, 'stop', 'overboost 300 hPa');
    eq(v({ boost: 2200 }).level, 'ok', 'under target: not a safety matter');
    eq(v({ iat: 64 }).level, 'watch');
    const both = v({ iat: 64, rail: 22 });
    eq(both.reasons.map((x) => x.level), ['stop', 'watch'], 'worst first');
    // below 2500 rpm the spool-up doesn't count
    eq(v((rpm) => (rpm < 2500 ? { knock: 7, lam: 0.95 } : {})).level, 'ok');
    eq(PG.evaluate(pgFrames().slice(0, 2)).level, 'unknown', 'too few readings');
    // no OK when the engine unit leaves out what matters; a WATCH or STOP stands
    const without = (k, over) => PG.evaluate(pgFrames(over).map((f) => { const g = Object.assign({}, f); k.forEach((x) => delete g[x]); return g; }));
    ['knock', 'lam', 'rail'].forEach((k) => eq(without([k]).level, 'unknown', 'no OK without ' + k));
    eq(without(['knock', 'lam', 'rail']).reasons[0].text, 'not enough readings: knock retard, lambda, rail pressure');
    eq(without(['lam'], { knock: 8 }).level, 'stop', 'a STOP stands');
});
test('pull guard: full-load torque above 2000 rpm reads the engine unit in turns (queued reads dropped first); torque down: the verdict, kept with E%', async () => {
    let t = 0, rpm = 3000;
    const asked = [], f = memFs(), order = [];
    const read = (dids) => { order.push('read'); asked.push(dids); return new Promise((res) => setImmediate(() => res(pgReply(dids, pgClean(rpm, { rail: 24 }))))); };
    const g = new PG.PullGuard({ read, now: () => t, file: '/pulls.json', fs: f, onBegin: () => order.push('begin') });
    g.e = { value: 31.4, source: 'RAM' };
    g.signal({ torque: 480, rpm: 1500 }); t += 300; g.signal({ torque: 480, rpm: 1500 });
    eq(g.active, false, 'under 2000 rpm: no pull');
    g.signal({ torque: 480, rpm: 3000 });
    eq(g.active, false, 'not yet: held ' + PG.START_MS + ' ms first');
    t += PG.START_MS; g.signal({ torque: 490, rpm: 3000 });
    eq(g.active, true);
    eq(order.slice(0, 2), ['begin', 'read'], 'the app\'s queued reads go before the first');
    for (let k = 0; k < 40; k++) {
        t += 60; rpm += 75;
        // an upshift halfway: torque cut to 150 Nm for 400 ms does not end the pull
        g.signal({ rpm, torque: k >= 20 && k < 27 ? 150 : 500 });
        await new Promise((res) => setImmediate(res)); await new Promise((res) => setImmediate(res));
    }
    eq(g.active, true, 'a shift\'s torque cut is ridden through');
    g.signal({ torque: 60 }); t += PG.END_MS; g.signal({ torque: 60 });
    eq(g.active, false, 'lifted: ended');
    ok(asked[0] === PG.GROUP_A && asked[1] === PG.GROUP_B && asked.indexOf(PG.GROUP_C) === 7, 'A, B, A ... C every 4th round');
    const p = g.last;
    eq([p.level, p.e, p.eSource, p.nm], ['stop', 31, 'RAM', 500]);
    ok(/rail pressure 20 % under/.test(p.reasons[0].text), p.reasons[0].text);
    ok(p.n >= 20 && p.rpm1 > 5500 && p.trace.length && p.trace.length <= 60, p.n + ' readings, to ' + p.rpm1);
    // kept, with the full load it learned: read again by a new guard
    const g2 = new PG.PullGuard({ read, now: () => t, file: '/pulls.json', fs: f });
    eq(g2.history.length, 1); eq(g2.last.level, 'stop');
    ok(g2.full[6] >= 490, 'full load at 3000-3499 rpm learned: ' + g2.full[6]);
    // a short stab (under 1.5 s) isn't a pull
    g2.signal({ torque: 480, rpm: 3000 }); t += 300; g2.signal({ torque: 480, rpm: 3000 }); t += 300; g2.signal({ torque: 50 }); t += PG.END_MS; g2.signal({ torque: 50 });
    await new Promise((res) => setTimeout(res, 20));
    eq(g2.history.length, 1, 'a short one not kept');
});

test('pull guard: part throttle never starts a pull, also once the full load is known (the pedal broadcast misled it)', () => {
    let t = 0;
    const g = new PG.PullGuard({ read: () => Promise.resolve(null), now: () => t, file: null });
    // cruising and brisk part throttle under 250 Nm: nothing
    for (let k = 0; k < 50; k++) { t += 100; g.signal({ rpm: 2200 + k * 20, torque: 120 + (k % 10) * 12 }); }
    eq(g.active, false, 'part throttle');
    // full load learned at 3000-3499 rpm: 520 Nm; then 300 Nm there is part throttle (under 85 %), not a pull
    g.full[6] = 520;
    for (let k = 0; k < 10; k++) { t += 100; g.signal({ rpm: 3200, torque: 300 }); }
    eq(g.active, false, '300 of 520 Nm');
    eq(Math.round(g.startAt()), 442);
    for (let k = 0; k < 5; k++) { t += 100; g.signal({ rpm: 3200, torque: 450 }); }
    eq(g.active, true, '450 of 520 Nm, held');
    // a spike of the signal isn't learned as full load
    const h = new PG.PullGuard({ read: () => Promise.resolve(null), now: () => t, file: null });
    h.signal({ rpm: 4000, torque: 100 }); h.signal({ rpm: 4000, torque: 900 });
    ok(!(h.full[8] > 100), 'spike not learned: ' + h.full[8]);
});

/* ---------- Station Truth (stations.js) ---------- */
const ST = require(path.join(APP, 'stations'));

test('stations: the sums backwards give the added fuel\'s ethanol, with a range that shrinks for bigger fills', () => {
    // 14 l at E12, filled to 58 l with E72: after = (12*14 + 72*44) / 58
    const after = (12 * 14 + 72 * 44) / 58;
    const r = ST.solve(14, 12, 58, after);
    near(r.e, 72, 0.1, 'E85 really');
    ok(r.err > 1 && r.err < 6, 'range ' + r.err);
    const small = ST.solve(40, 30, 56, (30 * 40 + 72 * 16) / 56);
    ok(small.err > r.err * 2, 'a 16 l fill is far less sure: ' + small.err + ' vs ' + r.err);
    eq(ST.solve(30, 30, 30, 30), null, 'nothing added');
});

test('stations: a fill-up is measured after driving, once the readings settle; the station and fuel picked are kept', () => {
    const f = memFs(); let t = 1e12;
    const s = new ST.StationLog('/st.json', { fs: f, now: () => t, log: null }).load();
    s.reading(12.2, t - 3600e3);                         // the last reading before (an hour earlier)
    const fill = s.fill({ at: t, from: 14, to: 58 });
    eq([fill.state, fill.before.e, fill.kind], ['waiting', 12.2, 'e85']);
    s.set(fill.id, { brand: 'Circle K', n: 1, kind: 'e85' });
    const after = (12.2 * 14 + 66 * 44) / 58;
    // parked at the pump: still the old fuel in the line -> not taken
    s.reading(12.2, t + 60e3); s.reading(12.4, t + 120e3);
    eq(s.pending().state, 'waiting', 'before driving');
    s.drive(ST.DRIVE_MS);
    // the sensor still moving: not settled
    s.reading(30, t + 400e3); s.reading(45, t + 450e3); s.reading(after, t + 500e3);
    eq(s.pending().state, 'waiting', 'moving');
    s.reading(after + 0.5, t + 560e3); s.reading(after, t + 600e3);
    eq(s.pending().state, 'done', 'settled over 90 s');
    near(s.pending().e, 66, 0.6, 'Circle K E85');
    // kept, and the pick offered at the next fill
    const s2 = new ST.StationLog('/st.json', { fs: f, now: () => t }).load();
    eq([s2.fills.length, s2.pick.brand, s2.pending().state], [1, 'Circle K', 'done']);
    const list = s2.stations([]);
    eq([list.length, list[0].name, list[0].measured, Math.round(list[0].e)], [1, 'Circle K', 1, 66]);
});

test('stations: no reading before, a small top-up, a mixed fill and impossible numbers say why; a second fill needs its own reading before', () => {
    let t = 1e12;
    const s = new ST.StationLog('/x', { fs: memFs(), now: () => t });
    eq(s.fill({ at: t, from: 20, to: 50 }).state, 'nobefore');
    s.reading(40, t + 1000);                             // a reading after that fill isn't "before" the next one... unless it is
    t += 86400e3;
    const small = s.fill({ at: t, from: 40, to: 50 });   // 10 l
    s.drive(ST.DRIVE_MS); [0, 60, 120].forEach((d) => s.reading(46, t + 300e3 + d * 1000));
    eq(small.state, 'small', small.why);
    t += 86400e3;
    s.reading(46, t - 1000);
    const mixed = s.fill({ at: t, from: 15, to: 55 });
    s.set(mixed.id, { brand: 'Shell', kind: 'mixed' });
    s.drive(ST.DRIVE_MS); [0, 60, 120].forEach((d) => s.reading(30, t + 300e3 + d * 1000));
    eq(mixed.state, 'mixed');
    s.set(mixed.id, { kind: 'pump' });                   // the driver corrects it: measured now
    eq(mixed.state, 'done'); near(mixed.e, (30 * 55 - 46 * 15) / 40, 0.2);
    t += 86400e3;
    s.reading(30, t - 1000);
    const odd = s.fill({ at: t, from: 20, to: 60 });
    s.drive(ST.DRIVE_MS); [0, 60, 120].forEach((d) => s.reading(95, t + 300e3 + d * 1000));
    eq(odd.state, 'odd', 'E95 after E30 + 40 l is past E100');
});

test('stations: timing per station from Pull Guard\'s pulls on its fuel, against pulls at a similar E%', () => {
    let t = 0;
    const s = new ST.StationLog('/x', { fs: memFs(), now: () => t });
    const D = 86400e3;
    const fills = [[1, 'Shell'], [2, 'Circle K'], [3, 'Shell']].map(([d, brand]) => {
        t = d * D; s.reading(50, t - 1000);
        const f = s.fill({ at: t, from: 15, to: 55 }); s.set(f.id, { brand, kind: 'e85' }); return f;
    });
    const pulls = [];
    fills.forEach((f) => { for (let k = 0; k < 3; k++) pulls.push({ at: f.at + (k + 1) * 3600e3, e: 60, ign: f.brand === 'Circle K' ? 9 : 11, peaks: { knock: f.brand === 'Circle K' ? 3 : 0 } }); });
    pulls.push({ at: 3 * D + 7200e3, e: 15, ign: 4, peaks: { knock: 0 } });   // E15: not compared with E60 pulls
    const list = s.stations(pulls), ck = list.find((x) => x.brand === 'Circle K'), sh = list.find((x) => x.brand === 'Shell');
    near(ck.timing.d, -2, 0.01, 'Circle K pulls 2 degrees less');
    eq([ck.timing.pulls, ck.timing.knock], [3, 3]);
    ok(sh.timing.d > 0, 'Shell above the others');
    // the mean ignition a pull keeps
    near(PG.loadIgnition([{ rpm: 3000, ign1: 10, ign2: 10, ign3: 12, ign4: 12, ign5: 11, ign6: 11 }, { rpm: 4000, ign1: 12, ign2: 12, ign3: 12, ign4: 12, ign5: 12, ign6: 12 }, { rpm: 1500, ign1: 0 }]), 11.5, 0.001);
});

const POS = require(path.join(APP, 'position'));

test('position: the fix in any of the nestings, no fix / invalid / 0,0 dropped, raw fix when the map-matched one is stale', () => {
    eq(POS.decode({ latitude: 48.1371, longitude: 11.5754, heading: 370, coordinatesValid: true }).heading, 10);
    const nested = POS.decode({ value: { guidableLocation: { geoLocation: { baseLocation: { latitude: 52.52, longitude: 13.405 } } }, coordinatesValid: 1 } });
    eq([nested.lat, nested.lon], [52.52, 13.405]);
    eq(POS.decode({ latitude: 48.1, longitude: 11.5, coordinatesValid: false }), null, 'invalid');
    eq(POS.decode({ fixType: 'NO_FIX', position: { latitude: 48.1, longitude: 11.5 } }), null, 'no fix');
    eq(POS.decode({ latitude: 0, longitude: 0 }), null, '0,0');
    eq(POS.decode(null), null);
    const scaled = POS.decode({ latitude: 481371000, longitude: 115754000 });
    near(scaled.lat, 48.1371, 1e-6); near(scaled.lon, 11.5754, 1e-6);
    near(POS.distance({ lat: 48.1371, lon: 11.5754 }, { lat: 48.1380, lon: 11.5754 }), 100, 1, '0.0009 deg of latitude');
    let t = 1000;
    const p = new POS.Position({ now: () => t });
    p.feed('currentLocation', { latitude: 48.1, longitude: 11.5 });
    t += 1000; p.feed('rawPositionData', { fixType: 3, position: { wgs84Coordinate3D: { latitude: 48.2, longitude: 11.6 } } });
    eq(p.fix().from, 'currentLocation', 'map-matched while fresh');
    t += 5000; p.feed('rawPositionData', { fixType: 3, position: { latitude: 48.3, longitude: 11.7 } });
    eq([p.fix().from, p.fix().lat], ['rawPositionData', 48.3], 'raw once the other is stale');
    t += 20 * 60000; eq(p.fix(), null, 'too old');
});

test('stations: with GPS, a fill-up at a known place picks its station by itself; a new place of a known brand gets the next number', () => {
    let t = 1e12;
    const s = new ST.StationLog('/x', { fs: memFs(), now: () => t });
    const A = { lat: 48.1371, lon: 11.5754 }, A2 = { lat: 48.1375, lon: 11.5757 }, B = { lat: 48.1702, lon: 11.6189 };
    s.reading(20, t - 1000);
    const f1 = s.fill({ at: t, from: 15, to: 55, pos: A });
    eq(f1.auto, false, 'first time: picked by hand');
    s.set(f1.id, { brand: 'Circle K', kind: 'e85' });
    eq(f1.n, 1);
    t += 86400e3; s.reading(40, t - 1000);
    const f2 = s.fill({ at: t, from: 18, to: 56, pos: A2 });   // ~45 m away: the same station
    eq([f2.auto, f2.brand, f2.n, f2.kind], [true, 'Circle K', 1, 'e85']);
    t += 86400e3; s.reading(40, t - 1000);
    const f3 = s.fill({ at: t, from: 18, to: 56, pos: B });    // another place
    eq(f3.auto, false);
    s.set(f3.id, { brand: 'Circle K' });
    eq(f3.n, 2, 'another Circle K');
    t += 86400e3; s.reading(40, t - 1000);
    const f4 = s.fill({ at: t, from: 18, to: 56 });            // no fix: the last pick offered
    eq([f4.auto, f4.brand, f4.n], [false, 'Circle K', 2]);
    const list = s.stations([], A);
    const ck1 = list.find((x) => x.n === 1), ck2 = list.find((x) => x.n === 2);
    ok(ck1.m < 60 && ck2.m > 3000, ck1.m + ' / ' + ck2.m);
    eq([ck1.name, ck2.name], ['Circle K', 'Circle K 2']);
});

const SC = require(path.join(APP, 'sendcheck'));

test('send check: WAIT until the oil has been hot 5 min, then READY; the first failing check is the reason', () => {
    let t = 0;
    const s = new SC.SendCheck({ now: () => t });
    eq(s.state().level, 'unknown', 'no oil temperature');
    const warm = { coolant: 90, outside: 15, iat: 25, e: 40, target: 40, blendSettling: false, tyres: { FL: 1, FR: 1, RL: 1, RR: 1 } };
    s.update(Object.assign({ oil: 70 }, warm));
    eq([s.state().level, s.state().head], ['wait', 'oil 70 °C, 90 °C wanted']);
    s.update({ oil: 92 }); t += 60000; s.update({ oil: 93 });
    eq(s.state().head, 'oil hot 4 more min');
    t += 4 * 60000; s.update({ oil: 95 });
    eq([s.state().level, s.state().head], ['ready', '']);
    s.update({ oil: 85 }); s.update({ oil: 95 });                  // dipped: the 5 min start again
    eq(s.state().level, 'wait');
    t += SC.HOT_MS;
    s.update({ blendSettling: true, blendLeftMin: 3 });
    eq(s.state().head, 'blend settling, ~3 min driving');
    s.update({ blendSettling: false, iat: 45 });                     // 30 over outside: heat-soaked
    eq(s.state().head, 'intake air 45 °C, heat-soaked');
    s.update({ iat: 32 });                                           // 17 over: warm, still ready
    eq([s.state().level, s.state().head], ['ready', 'intake air warm']);
    s.update({ iat: 25, lastPull: { at: t - 60000, level: 'stop', reasons: [{ text: 'knock retard 6.4°' }] } });
    eq(s.state().head, 'last pull STOP: knock retard 6.4°');
    s.update({ lastPull: { at: t - 25 * 3600000, level: 'stop', reasons: [] } });   // yesterday's: not held against today
    eq(s.state().level, 'ready');
    s.update({ tyres: { FL: 1, FR: 0.88, RL: 1, RR: 1 } });
    eq(s.state().head, 'FR tyre at 88 % of its target');
    s.update({ tyres: {}, e: 30 });                                  // E30 against target E40: watch only
    eq([s.state().level, s.state().head], ['ready', 'E30, target E40']);
});

test('send check: lessons from the pulls that kept the checks, the most telling first; Pull Guard keeps the checks with each pull', async () => {
    eq(SC.lessons([{ level: 'ok', ctx: { oil: 'ok' } }]).rows.length, 0, 'too few');
    const ps = [];
    for (let i = 0; i < 10; i++) ps.push({ level: i < 3 ? 'stop' : 'ok', ctx: { oil: i < 4 ? 'wait' : 'ok', blend: i === 9 ? 'wait' : 'ok', coolant: 'ok', intake: 'ok', tyres: 'ok', target: 'ok' } });
    const L = SC.lessons(ps);
    eq(L.n, 10);
    eq([L.rows[0].key, L.rows[0].off, L.rows[0].on], ['oil', { n: 4, bad: 3 }, { n: 6, bad: 0 }]);
    // Pull Guard: the context as the pull began, kept in its record
    const f = memFs(); let t = 0;
    const g = new PG.PullGuard({ read: () => new Promise((res) => setImmediate(() => res(null))), now: () => t, file: '/p.json', fs: f, context: () => ({ oil: 'wait' }) });
    g.signal({ torque: 480, rpm: 3000 }); t += 300; g.signal({ torque: 480, rpm: 3000 }); t += 2000; g.signal({ torque: 40, rpm: 5000 }); t += 900; g.signal({ torque: 40 });
    await new Promise((res) => setTimeout(res, 20));
    eq(g.last.ctx, { oil: 'wait' });
});

test('tank: a fill-up seen is handed on with the levels before and after it', () => {
    let seen = null, t = 0;
    const l = new TankLearner('/t', { fs: memFs(), now: () => t, onFill: (f) => { seen = f; } });
    const hold = (lv) => { l.feed(lv, t); t += HOLD_MS + 1000; l.feed(lv, t); t += 1000; };
    hold(25); hold(18); hold(52);              // (driven down to 18 l, then filled)
    eq([seen.from, seen.to], [18, 52]);
});

(async () => {
    for (const [name, fn] of tests) {
        try { await fn(); console.log('ok   ' + name); } catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + (e && e.message || e)); }
    }
    console.log(failures ? '\n' + failures + ' failed' : '\nall passed');
    process.exit(failures ? 1 : 0);
})();

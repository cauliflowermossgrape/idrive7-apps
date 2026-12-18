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

(async () => {
    for (const [name, fn] of tests) {
        try { await fn(); console.log('ok   ' + name); } catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + (e && e.message || e)); }
    }
    console.log(failures ? '\n' + failures + ' failed' : '\nall passed');
    process.exit(failures ? 1 : 0);
})();

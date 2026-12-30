'use strict';
// Live Data: the read-only link really only reads, replies decode as the catalog says, the catalog
// tool keeps only what can be read, the built-in engine values are all there, and a new install's
// defaults (screens, currency, fuel price). Runs without the local catalog (catalog/, not in git).
//   node kit/tools/test_live_data.js
const assert = require('assert'), fs = require('fs'), path = require('path'), os = require('os');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..', '..');
const kit = path.join(ROOT, 'kit', 'runtime');
const { ReadOnlyDiag, check, READ, MAX_DIDS } = require(path.join(kit, 'readonly-diag'));
const { decode, field, format, split, masked } = require(path.join(kit, 'sgbd'));
const STD = require(path.join(ROOT, 'apps', 'live_data', 'std'));

const quiet = { info() {}, warn() {}, error() {} };

/** a head unit diagnostic transport that records what is sent and answers like a unit would */
function fakeTransport(answer) {
    const sent = [];
    let onResponse = null;
    const signals = {
        proxy: async () => ({}),
        on: async (p, ev, fn) => { onResponse = fn; },
        onAvailable: async (p, fn) => fn(true),
        call: async (p, method, a) => {
            const req = { at: Date.now(), target: a.targetAddress, sid: a.serviceID, data: Array.from(a.udsData) };
            sent.push(req);
            const replies = answer(req) || [];
            replies.forEach(([addr, uds], i) => setTimeout(() => onResponse({ errorCode: 'NO_ERROR', udsResponse: [0, 0, 0, 0, 0, 0, addr, 0, 0].concat(uds) }), 2 + i));
            return 'NO_ERROR';
        },
    };
    return { signals, sent };
}

async function main() {
    /* ---------- check(): only reading gets through ---------- */
    // (06: the OBD monitors' test results, a read too: the engine unit's own misfire counts, #344)
    assert.deepStrictEqual(Object.keys(READ).map(Number).sort((a, b) => a - b), [0x01, 0x06, 0x09, 0x22]);
    assert.throws(() => check(0x12, 0x06, [0xA2, 0xA3], false), /exactly one PID/, 'service 06: one monitor id');
    for (let sid = 0; sid < 256; sid++) {
        const data = sid === 0x22 ? [0xF1, 0x90] : [0x0C];
        if (READ[sid]) assert.doesNotThrow(() => check(0x12, sid, data, false), 'service ' + sid);
        else assert.throws(() => check(0x12, sid, data, false), /not allowed/, 'service ' + sid.toString(16) + ' must be refused');
    }
    assert.throws(() => check(0xDF, 0x22, [0xF1, 0x90], false), /functional/, 'a physical request to all units');
    assert.throws(() => check(0xDF, 0x22, [0xF1, 0x90], true), /22 F1 50/, 'any functional request but 22 F1 50');
    assert.throws(() => check(0xDF, 0x01, [0x00], true), /22 F1 50/);
    assert.doesNotThrow(() => check(0xDF, 0x22, [0xF1, 0x50], true));
    assert.throws(() => check(0x12, 0x22, [0xF1], false), /1 to 8 identifiers/);
    assert.throws(() => check(0x12, 0x22, [], false), /1 to 8 identifiers/);
    assert.throws(() => check(0x12, 0x22, [0xF1, 0x90, 0xF1], false), /1 to 8 identifiers/);
    assert.strictEqual(MAX_DIDS, 8);
    assert.doesNotThrow(() => check(0x12, 0x22, [0xF1, 0x90, 0xF1, 0x50], false), 'two identifiers in one read');
    assert.doesNotThrow(() => check(0x12, 0x22, new Array(16).fill(0x40), false), 'eight identifiers in one read');
    assert.throws(() => check(0x12, 0x22, new Array(18).fill(0x40), false), /1 to 8 identifiers/);
    assert.throws(() => check(0x12, 0x01, [0x0C, 0x0D], false), /exactly one PID/);
    assert.throws(() => check(0x12, 0x22, [0x1F0, 0x00], false), /bad request bytes/);
    assert.throws(() => check(0x12, 0x22, 'F190', false), /bad request bytes/);
    assert.throws(() => check(0x100, 0x22, [0xF1, 0x90], false), /bad address/);

    /* ---------- the link: what reaches the transport ---------- */
    const t = fakeTransport((r) => {
        if (r.target === 0xDF) return [[0x12, [0x62, 0xF1, 0x50, 0x0F, 0x26, 0xE8]], [0x40, [0x7F, 0x22, 0x31]]];
        if (r.target === 0x12 && r.sid === 0x22) {
            const out = [0x62];
            for (let i = 0; i < r.data.length; i += 2) out.push(r.data[i], r.data[i + 1], 0x01);     // every identifier: one byte
            return [[0x12, out]];
        }
        if (r.target === 0x12 && r.sid === 0x01) return [[0x12, [0x41].concat(r.data, [0x20])]];
        return null;                                // 0x55: never answers
    });
    const link = await new ReadOnlyDiag(t.signals, quiet, { gapMs: 40, silentAfter: 3 }).init();
    assert.ok(link.ready && link.available);
    assert.strictEqual(link.diag, undefined, 'the full link is not reachable from outside');
    assert.deepStrictEqual(await link.read(0x12, 0x4A36), [0x62, 0x4A, 0x36, 0x01]);
    assert.deepStrictEqual(await link.readMany(0x12, [0x4402, 0x586F]), [0x62, 0x44, 0x02, 0x01, 0x58, 0x6F, 0x01]);
    assert.deepStrictEqual(t.sent[t.sent.length - 1].data, [0x44, 0x02, 0x58, 0x6F], 'both identifiers in one request');
    await assert.rejects(link.readMany(0x12, [1, 2, 3, 4, 5, 6, 7, 8, 9]), /1 to 8 identifiers/);
    assert.deepStrictEqual(await link.physical(0x12, 0x01, [0x0C], 500, (u) => u[0] === 0x41), [0x41, 0x0C, 0x20]);
    const units = await link.discover();
    assert.deepStrictEqual(Array.from(units.entries()), [[0x12, '0F26E8'], [0x40, '']]);
    // every service but reading is refused before it is sent
    const before = t.sent.length;
    for (const sid of [0x10, 0x11, 0x14, 0x19, 0x27, 0x28, 0x2C, 0x2E, 0x2F, 0x31, 0x34, 0x36, 0x37, 0x3D, 0x3E, 0x85]) {
        await assert.rejects(link.physical(0x12, sid, [0x01, 0x02], 100), /not allowed/);
    }
    await assert.rejects(link.physical(0xDF, 0x22, [0xF1, 0x90], 100), /functional/);
    assert.strictEqual(t.sent.length, before, 'nothing refused reached the transport');
    assert.strictEqual(link.stats.blocked, 18);
    // the bytes checked are the bytes sent, even if the caller changes its array afterwards
    const req = [0x4A, 0x36];
    const p = link.physical(0x12, 0x22, req, 500);
    req[0] = 0x2E;
    await p;
    assert.deepStrictEqual(t.sent[t.sent.length - 1].data, [0x4A, 0x36]);
    // pacing: one at a time, at least gapMs apart
    const n0 = t.sent.length;
    await Promise.all([link.read(0x12, 0x1000), link.read(0x12, 0x1001), link.read(0x12, 0x1002)]);
    const gaps = t.sent.slice(n0).map((r, i, a) => (i ? r.at - a[i - 1].at : null)).slice(1);
    gaps.forEach((g) => assert.ok(g >= 38, 'requests ' + g + ' ms apart'));
    assert.ok(t.sent.every((r) => READ[r.sid]), 'only reading services were sent');
    // a unit that doesn't answer: skipped after silentAfter misses, until wake()
    for (let i = 0; i < 3; i++) assert.strictEqual(await link.read(0x55, 0xF190, 30), null);
    assert.ok(link.silent(0x55));
    const n1 = t.sent.length;
    assert.strictEqual(await link.read(0x55, 0xF190, 30), null);
    assert.strictEqual(t.sent.length, n1, 'a silent unit is not asked');
    link.wake(0x55);
    assert.ok(!link.silent(0x55));
    // cancel(): what is still waiting is dropped (undefined), not counted as no answer
    const q = [link.read(0x12, 0x2000), link.read(0x12, 0x2001), link.read(0x12, 0x2002)];
    link.cancel();
    const got = await Promise.all(q);
    assert.ok(got.filter((g) => g === undefined).length >= 2, 'cancelled requests resolve undefined');

    // a busy transport: tried again within a fraction of a second, counted, not logged one by one
    let refuse = 2;
    const tb = fakeTransport((r) => [[0x12, [0x62].concat(r.data, [0x05])]]);
    const call = tb.signals.call;
    tb.signals.call = async (p, m, a) => (refuse-- > 0 ? 'APP_REQUEST_TEMPORARILY_NOT_ACCEPTED' : call(p, m, a));
    const lines = [];
    const busyLink = await new ReadOnlyDiag(tb.signals, { info: (s) => lines.push(s), warn() {}, error() {} }).init();
    const t0 = Date.now();
    assert.deepStrictEqual(await busyLink.read(0x12, 0x4402), [0x62, 0x44, 0x02, 0x05]);
    assert.ok(Date.now() - t0 < 900, 'busy retries within a second (took ' + (Date.now() - t0) + ' ms)');
    assert.strictEqual(busyLink.busy, 2);
    assert.ok(!lines.some((l) => /transport busy/.test(l)), 'busy verdicts counted, not logged');

    /* ---------- decoding ---------- */
    assert.strictEqual(field([0x00, 0xA0], { t: 'u16', at: 0, k: 0.75, o: -48 }).value, 72);
    assert.strictEqual(field([0xFF, 0xFE], { t: 's16', at: 0 }).value, -2);
    assert.strictEqual(field([0x80], { t: 's8', at: 0 }).value, -128);
    assert.strictEqual(field([0x12, 0x34, 0x56, 0x78], { t: 'u32', at: 0 }).value, 0x12345678);
    assert.strictEqual(field([0xFF, 0xFF, 0xFF, 0xFF], { t: 's32', at: 0 }).value, -1);
    assert.strictEqual(field([0xA5], { t: 'u8', at: 0, m: 0xF0 }).value, 0x0A);
    assert.strictEqual(field([0xA5], { t: 'u8', at: 0, m: 0x80 }).value, 1);
    assert.strictEqual(field([0x5A], { t: 'u8', at: 0, m: 0x30 }).value, 1);
    assert.strictEqual(masked(0x80000005, 0x80000000), 1);
    assert.strictEqual(masked(0xFFFFFFFF, 0x0000FF00), 0xFF);
    assert.strictEqual(field([0x34, 0x12], { t: 'u16', at: 0, le: 1 }).value, 0x1234);
    assert.strictEqual(field([0x3F, 0x80, 0, 0], { t: 'f32', at: 0 }).value, 1);
    assert.strictEqual(field([1, 2], { t: 'u16', at: 1 }).why, 'reply too short');
    assert.strictEqual(field([0x41, 0x42, 0x00, 0xFF], { t: 'txt', at: 0, len: 4 }).value, 'AB');
    assert.strictEqual(field([0x01, 0x42], { t: 'txt', at: 0, len: 4 }).value, '01 42');
    assert.strictEqual(field([0x0F, 0x26, 0xE8], { t: 'hex', at: 0, len: 3 }).value, '0F 26 E8');
    const e = { f: [{ n: 'A', t: 'u8', at: 0, e: 'onoff' }, { n: 'B', t: 's16', at: 1, k: 0.1, u: 'bar' }] };
    const v = decode(e, [0x62, 0x12, 0x34, 0x01, 0x00, 0x19], { onoff: { 0: 'OFF', 1: 'ON' } });
    assert.strictEqual(format(v[0], e.f[0]), 'ON');
    assert.strictEqual(format(v[1], e.f[1]), '2.50 bar');
    assert.strictEqual(decode(e, [0x7F, 0x22, 0x31]), null, 'a refusal is no values');
    // several identifiers in one reply, taken apart by the lengths single replies showed
    assert.deepStrictEqual(split([0x62, 0x44, 0x02, 0x00, 0xA0, 0x58, 0x6F, 0x08], { 0x4402: 2, 0x586F: 1 }),
        { 0x4402: [0x62, 0x44, 0x02, 0x00, 0xA0], 0x586F: [0x62, 0x58, 0x6F, 0x08] });
    assert.deepStrictEqual(split([0x62, 0x58, 0x6F, 0x08], { 0x4402: 2, 0x586F: 1 }), { 0x586F: [0x62, 0x58, 0x6F, 0x08] }, 'one left out');
    assert.strictEqual(split([0x62, 0x44, 0x02, 0x00, 0xA0, 0x58, 0x6F], { 0x4402: 2, 0x586F: 1 }), null, 'too short');
    assert.strictEqual(split([0x62, 0x44, 0x02, 0x00, 0x58, 0x6F, 0x08], { 0x4402: 2, 0x586F: 1 }), null, 'a length that does not match');
    assert.strictEqual(split([0x62, 0x12, 0x34, 0x00], { 0x4402: 2 }), null, 'an identifier not asked for');
    assert.strictEqual(split([0x7F, 0x22, 0x13], { 0x4402: 2 }), null, 'refused');
    assert.strictEqual(format(field([0xCB, 0x50], { t: 's16', at: 0, x: 1 }), { t: 's16', x: 1 }), '0xCB50');
    assert.strictEqual(format(field([0x0A], { t: 'u8', at: 0, x: 1 }), { t: 'u8', x: 1 }), '0x0A');
    assert.strictEqual(format(decode(STD.OBD['OBD 0C'], [0x41, 0x0C, 0x0B, 0xB8])[0], STD.OBD['OBD 0C'].f[0]), '750 rpm');
    assert.strictEqual(decode(STD.INFO['OBD 09 02'], [0x49, 0x02, 0x01].concat('WBA5U000000000000'.split('').map((c) => c.charCodeAt(0))))[0].value, 'WBA5U000000000000');

    /* ---------- standard catalog: shapes, read-only services ---------- */
    [STD.IDENT, STD.OBD, STD.INFO].forEach((tab) => Object.keys(tab).forEach((k) => {
        const x = tab[k];
        assert.ok(READ[x.sid], k + ': service');
        assert.ok(x.d && x.f.length, k + ': name, fields');
        x.f.forEach((f) => assert.ok(f.t && f.at >= 0, k + ': field'));
    }));

    /* ---------- Useful list: every candidate is in the built-in catalog, units convert ---------- */
    const USEFUL = require(path.join(ROOT, 'apps', 'live_data', 'useful'));
    const BUILTIN = path.join(ROOT, 'apps', 'live_data', 'builtin');
    const dme = JSON.parse(fs.readFileSync(path.join(BUILTIN, 'DME8FF_R.json'), 'utf8'));
    const dmeMeta = JSON.parse(fs.readFileSync(path.join(BUILTIN, 'DME8FF_R.meta.json'), 'utf8'));
    assert.ok(dmeMeta.builtin && dmeMeta.order.length === Object.keys(dme).length && dmeMeta.order.every((d) => dme[d]), 'built-in catalog: its order lists every identifier');
    const sgbdIndex = JSON.parse(fs.readFileSync(path.join(BUILTIN, 'sgbd_index.json'), 'utf8'));
    assert.ok(Object.keys(sgbdIndex).some((k) => /^12 /.test(k) && sgbdIndex[k] === 'DME8FF_R'), 'built-in SGBD index names the B58 engine unit');
    const catFile = path.join(ROOT, 'apps', 'live_data', 'catalog', 'DME8FF_R.json');
    const full = fs.existsSync(catFile) ? JSON.parse(fs.readFileSync(catFile, 'utf8')) : null;
    if (full) Object.keys(dme).forEach((d) => assert.deepStrictEqual(dme[d], full[d], 'built-in ' + d + ' as the full catalog has it (sgbd_catalog.py --builtin)'));
    const names = new Set();
    USEFUL[0x12].forEach((g) => g.items.forEach((it) => {
        assert.ok(!names.has(it.name), 'Useful: ' + it.name + ' listed twice');
        names.add(it.name);
        // an "all" entry reads the entries before it in its group (every cylinder's misfires)
        if (it.all) {
            const before = g.items.slice(0, g.items.indexOf(it)).filter((m) => m.name.indexOf(it.all) === 0);
            assert.ok(!it.c && !it.minus && before.length >= 6 && before.every((m) => m.cyl), it.name + ': the cylinders\' entries before it (' + before.length + ')');
            // this drive's misfires on one gauge: totals only, never mixed with the counters themselves
            assert.ok(before.every((m) => !!m.count === /this drive/.test(it.name)), it.name + ': its cylinders are ' + (/this drive/.test(it.name) ? '' : 'not ') + 'totals');
            return;
        }
        const cands = it.minus || it.c;
        assert.ok(cands && cands.length, it.name + ': candidates');
        cands.forEach((c) => {
            const [key, fi] = c.split('/');
            const std = STD.IDENT[key] || STD.OBD[key] || STD.INFO[key] || STD.MON[key];
            const e = std || dme[key];
            assert.ok(e, it.name + ': ' + c + ' is not in the built-in catalog');
            const f = e.f[Number(fi || 0)];
            assert.ok(f, it.name + ': ' + c + ' has no such value');
            if (it.u && f.u && f.u !== it.u) assert.ok(USEFUL.CONVERT[f.u] && USEFUL.CONVERT[f.u][it.u], it.name + ': no conversion ' + f.u + ' -> ' + it.u);
        });
    }));

    // per-cylinder entries carry their cylinder (main.js leaves out those past the engine's count): the name's number
    {
        const all = [];
        USEFUL[0x12].concat(USEFUL.BANK2(4)).forEach((g) => g.items.forEach((it) => all.push(it)));
        all.forEach((it) => {
            const m = /, cylinder (\d+)$/.exec(it.name);
            assert.strictEqual(it.cyl, m ? Number(m[1]) : undefined, it.name + ': cyl as in its name');
        });
        const over4 = USEFUL[0x12].reduce((n, g) => n + g.items.filter((it) => it.cyl > 4 && it.only !== 'twin').length, 0);
        assert.strictEqual(over4, 2 * 2 + 2 * 2 + 2 + 2 * 2, 'a 4-cylinder engine leaves out cylinders 5 and 6 of ignition, injectors, misfires (and this drive\'s), rough running, knock signal and reference (#344)');
    }
    // the engine's cylinder count asked through the read-only link (22 F6 A0), never service 06
    assert.ok(/link\.physical\(0x12, 0x22, \[0xF6, 0xA0\]/.test(fs.readFileSync(path.join(ROOT, 'apps', 'live_data', 'main.js'), 'utf8')), 'cylinder count: 22 F6 A0 on the read-only link');

    // fuel quality (KQE 4035, issue #166): 3 counts, then 5 refuellings of mileage (x 8 km) and quality range
    {
        const reply = [0x62, 0x40, 0x35, 0x00, 0x02, 0x00, 0x05, 0x00, 0x1B, 0x07, 0xD0, 0x03, 0x07, 0x9E, 0x02];
        while (reply.length < 3 + 21) reply.push(0);
        const v = decode(dme['4035'], reply);
        assert.deepStrictEqual([v[0].value, v[1].value, v[2].value], [2, 5, 27], 'fuel quality: refuellings by range');
        assert.deepStrictEqual([v[3].value, v[4].value, v[5].value, v[6].value], [16000, 3, 15600, 2], 'fuel quality: the last refuellings, km x 8 and range');
        const items = USEFUL[0x12].find((g) => g.group === 'Fuel quality').items;
        assert.strictEqual(items.length, 15, 'fuel quality: adapted, time, 3 counts, 5 x (mileage, range)');
        assert.strictEqual(items.find((it) => it.name === 'Refuelling 1, fuel quality').map[v[4].raw], 'High');
    }

    // this drive's totals (#327): each the same identifier as its live value, misfires as counters, knock as a flag
    {
        const all = [];
        USEFUL[0x12].forEach((g) => g.items.forEach((it) => all.push(it)));
        const counted = all.filter((it) => it.count);
        assert.strictEqual(counted.length, 1 + 8, 'knocks and every cylinder\'s misfires this drive');
        counted.forEach((it) => {
            // (the misfires: the engine unit's monitor first, service 06 then 22 F6xx, #344; its live counter last)
            const own = it.c[it.c.length - 1], mid = it.cyl ? (0xA1 + it.cyl).toString(16).toUpperCase() : null;
            const live = all.find((x) => !x.count && x.c && x.c[0] === own && x.name !== it.name);
            assert.ok(live && it.cyl === live.cyl && it.only === live.only, it.name + ': as its live value ' + (live && live.name));
            assert.deepStrictEqual(it.c, /^Knock/.test(it.name) ? [own] : ['MON ' + mid, 'F6' + mid, own], it.name + ': its candidates');
            if (mid) assert.ok(STD.MON['MON ' + mid] && STD.MON['F6' + mid], it.name + ': its monitor in std.js');
            assert.strictEqual(it.count, /^Knock/.test(it.name) ? 'onset' : 'rise', it.name);
        });
        const b2 = [];
        USEFUL.BANK2(4).forEach((g) => g.items.forEach((it) => { if (it.count) b2.push(it.name); }));
        assert.deepStrictEqual(b2, ['Knocks this drive'], 'bank 2 counts its own knocks');
    }

    /* ---------- Energy: mapped units, field offsets, scaling and converter directions ---------- */
    const energyCatalogs = {};
    for (const sgbd of ['BATT48', 'PCU48']) {
        const cat = JSON.parse(fs.readFileSync(path.join(BUILTIN, sgbd + '.json'), 'utf8'));
        const meta = JSON.parse(fs.readFileSync(path.join(BUILTIN, sgbd + '.meta.json'), 'utf8'));
        energyCatalogs[sgbd] = cat;
        assert.ok(meta.builtin && meta.sgbd === sgbd);
        assert.deepStrictEqual(meta.order.slice().sort(), Object.keys(cat).sort());
        assert.ok(Object.values(sgbdIndex).includes(sgbd), sgbd + ': discoverable');
        const names = new Set();
        USEFUL.bySgbd[sgbd].forEach((g) => g.items.forEach((it) => {
            assert.ok(!names.has(it.name), sgbd + ': duplicate ' + it.name);
            names.add(it.name);
            it.c.forEach((c) => {
                const [did, fi] = c.split('/'), e = cat[did];
                assert.ok(e && (e.sid === undefined || e.sid === 0x22), c + ': read-only identifier');
                const f = e.f[Number(fi || 0)];
                assert.ok(f, c + ': field exists');
                if (it.u && f.u && f.u !== it.u) assert.ok(USEFUL.CONVERT[f.u] && USEFUL.CONVERT[f.u][it.u]);
            });
        }));
    }
    assert.strictEqual(USEFUL.bySgbd.PCU48_2, undefined, 'do not reuse PCU48 offsets for PCU48_2');
    assert.strictEqual(fs.existsSync(path.join(BUILTIN, 'PCU48_2.json')), false);
    const battData = Buffer.alloc(28);
    battData.writeUInt16BE(4850, 0);
    battData.writeInt16BE(-125, 2);
    battData.writeInt16BE(50, 4);
    battData[14] = 76; battData[15] = 95;
    battData.writeUInt16BE(4860, 16);
    battData[18] = 100; battData[23] = 90; battData[26] = 92;
    const batt = decode(energyCatalogs.BATT48.AA56, [0x62, 0xAA, 0x56].concat(Array.from(battData)));
    assert.deepStrictEqual([batt[0].value, batt[1].value, batt[2].value], [48.5, -12.5, 25]);
    assert.deepStrictEqual([batt[7].value, batt[8].value, batt[9].value, batt[10].value, batt[15].value, batt[18].value],
        [76, 95, 48.6, 10, 9, 92]);
    assert.strictEqual(decode(energyCatalogs.BATT48['50AC'], [0x62, 0x50, 0xAC, 88])[0].value, 88);
    const pcuData = Buffer.alloc(13);
    pcuData.writeUInt16BE(14200, 0); pcuData.writeUInt16BE(48500, 2);
    pcuData.writeInt16BE(-123, 4); pcuData.writeInt16BE(45, 6);
    pcuData.writeInt16BE(-175, 8); pcuData.writeInt16BE(218, 10);
    const flowItem = USEFUL.bySgbd.PCU48[0].items.find((it) => it.c.includes('DA90/6'));
    for (const [mode, text] of [[9, '48 V -> 12 V (buck)'], [10, '12 V -> 48 V (boost)'],
        [3, 'Passive standby'], [5, 'Error'], [255, 'Invalid']]) {
        pcuData[12] = mode;
        const pcu = decode(energyCatalogs.PCU48.DA90, [0x62, 0xDA, 0x90].concat(Array.from(pcuData)));
        assert.deepStrictEqual(pcu.map((v) => v.value), [14200, 48500, -12.3, 4.5, -175, 218, mode]);
        assert.strictEqual(flowItem.map[pcu[6].raw], text);
        assert.strictEqual((pcu[0].value * USEFUL.CONVERT.mV.V).toFixed(2), '14.20');
    }
    assert.strictEqual(flowItem.map[99], undefined, 'unknown modes are not assigned a direction');
    assert.strictEqual(decode(energyCatalogs.PCU48.DA90, [0x62, 0xDA, 0x90, 0])[6].why, 'reply too short');

    /* ---------- the catalog tool keeps only readable rows ---------- */
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'live-data-'));
    try {
        const row = (arg, id, svc, extra) => Object.assign({ ARG: arg, ID: id, RESULTNAME: 'STAT_' + arg, INFO: 'Text ' + arg, EINHEIT: 'bar', LABEL: '-', 'L/H': '-',
            DATENTYP: 'unsigned int', NAME: '-', MUL: '0.1', DIV: '1.0', ADD: '0.0', SG_ADR: '-', SERVICE: svc, ARG_TABELLE: '-', RES_TABELLE: '-' }, extra || {});
        const rows = [row('READ', '0x1000', '22'), row('READ_DYN', '0x1001', '22;2C'), row('WRITE_READ', '0x1002', '2E;22'),
            row('ROUTINE', '0x1003', '31'), row('IO', '0x1004', '2F'), row('WRITE', '0x1005', '2E'),
            row('WITH_ARG', '0x1006', '22', { ARG_TABELLE: 'ARG_0x1006_D' }), row('MULTI', '0x1007', '22', { DATENTYP: '-', RES_TABELLE: 'RES_0x1007_D' })];
        const cols = Object.keys(rows[0]);
        const tableHtml = (name, cs, rs) => '<h3>' + name + '</h3><table><thead><tr>' + cs.map((c) => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>'
            + rs.map((r) => '<tr>' + cs.map((c) => '<td>' + r[c] + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
        const resCols = ['RESULTNAME', 'EINHEIT', 'L/H', 'DATENTYP', 'MASKE', 'NAME', 'MUL', 'DIV', 'ADD', 'INFO'];
        const res = [{ RESULTNAME: 'STAT_A', EINHEIT: '-', 'L/H': '-', DATENTYP: 'unsigned char', MASKE: '-', NAME: '-', MUL: '-', DIV: '-', ADD: '-', INFO: 'a' },
            { RESULTNAME: 'STAT_B', EINHEIT: 'V', 'L/H': '-', DATENTYP: 'signed int', MASKE: '-', NAME: '-', MUL: '0.01', DIV: '1.0', ADD: '0.0', INFO: 'b' }];
        const page = '<h2>INFO</h2><table><thead><tr><th>Field</th><th>Value</th></tr></thead><tbody><tr><td>ECU</td><td>Test unit</td></tr></tbody></table>'
            + tableHtml('SG_FUNKTIONEN', cols, rows) + tableHtml('RES_0x1007_D', resCols, res) + '<h3>END</h3>';
        fs.writeFileSync(path.join(tmp, 'test_sgbd.html'), page);
        execFileSync('python3', [path.join(ROOT, 'kit', 'tools', 'sgbd_catalog.py'), path.join(tmp, 'test_sgbd.html'), tmp], { stdio: 'pipe' });
        const cat = JSON.parse(fs.readFileSync(path.join(tmp, 'TEST_SGBD.json'), 'utf8'));
        assert.deepStrictEqual(Object.keys(cat).sort(), ['1000', '1001', '1002', '1007'], 'only service 22 rows without an argument');
        assert.deepStrictEqual(cat['1000'].f, [{ n: 'STAT_READ', t: 'u16', at: 0, k: 0.1, u: 'bar' }]);
        assert.deepStrictEqual(cat['1007'].f.map((f) => [f.n, f.t, f.at, f.k]), [['STAT_A', 'u8', 0, undefined], ['STAT_B', 's16', 1, 0.01]]);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }

    /* ---------- car signals: what they need, how they read, the fuel signal's scaling ---------- */
    const SIG = require(path.join(ROOT, 'apps', 'live_data', 'signals'));
    const ids = new Set();
    SIG.GROUPS.forEach((g) => g.items.forEach((it) => {
        assert.ok(!ids.has(it.id), 'signal ' + it.id + ' listed twice'); ids.add(it.id);
        assert.ok(it.name && (it.i || it.calc || it.flow || it.tc), it.id + ': name and source');
        SIG.sourcesOf(it).forEach((s) => assert.ok(s.f && (s.m || s.fn), it.id + ': field and member'));
    }));
    const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'live_data', 'app.json'), 'utf8'));
    const need = SIG.fields();
    Object.keys(need).forEach((i) => need[i].forEach((f) => assert.ok(spec.signals[i] && spec.signals[i][f], 'app.json lists ' + i + '.' + f)));
    Object.keys(spec.signals).forEach((i) => Object.keys(spec.signals[i]).forEach((f) => {
        if (f.charAt(0) !== '_') assert.ok(/^r?s?$/.test(spec.signals[i][f]), i + '.' + f + ': only reading (r) and notifications (s)');
    }));
    const refFile = path.join(ROOT, 'reference', 'someip-interfaces.json');
    if (fs.existsSync(refFile)) {
        // against the head unit's own catalog: the fields, their flags, every member a value reads
        const db = JSON.parse(fs.readFileSync(refFile, 'utf8'));
        const members = (ref) => { let d = db.datatypes[ref], out = []; while (d) { out = (d.members || []).concat(out); d = d.extends ? db.datatypes[d.extends] : null; } return out.map((m) => m.name); };
        Object.keys(need).forEach((i) => need[i].forEach((f) => {
            const fd = db.interfaces[i] && db.interfaces[i].fields[f];
            assert.ok(fd, i + '.' + f + ' is in the catalog');
            assert.strictEqual(spec.signals[i][f], ((fd.getter && fd.getter.id) ? 'r' : '') + (fd.notifier ? 's' : ''), i + '.' + f + ': flags as the catalog has them');
        }));
        Object.keys(SIG.ITEMS).forEach((id) => SIG.sourcesOf(SIG.ITEMS[id]).forEach((s) => {
            if (s.m) assert.ok(members(db.interfaces[s.i].fields[s.f].dataRef).indexOf(s.m) >= 0, id + ': ' + s.f + ' has no member ' + s.m);
        }));
    } else console.log('(no reference/someip-interfaces.json: signals not checked against the catalog)');
    const val = (id, struct, alt) => { const it = SIG.ITEMS[id]; return SIG.value(it, SIG.sourcesOf(it)[alt || 0], struct); };
    assert.strictEqual(val('rpm', { actualValueRPMEngineCrankshaft: 3200 }).n, 800);
    assert.ok(val('rpm', { actualValueRPMEngineCrankshaft: 65535 }).bad, 'rpm 65535 = no data');
    assert.strictEqual(val('torque', { actualValueTorqueCrankshaft: 2247 }).n, 100);
    assert.ok(val('torque', { actualValueTorqueCrankshaft: 4095 }).bad, 'torque 4095 = no data');
    assert.strictEqual(val('coolant', { temperatureEngineDrive: 138 }).n, 90);
    assert.strictEqual(val('outside', { temperatureExterior: 103 }).n, 11.5);
    assert.ok(val('tank', { fluidLevelFuelTank: 255 }).bad, 'tank 255 = no data');
    assert.strictEqual(val('tank', { fluidLevelFuelTank: '41' }).n, 41, 'numbers as strings');
    assert.ok(Math.abs(val('gLong', { longitudinalAccelerationCentreOfGravity: 32500 + 4903 }).n - 1) < 0.001, '1 g forward');
    assert.ok(Math.abs(val('steer', { actualValueSteeringAngleDriver: 32767 - 1000 }).n + 43.95) < 0.01, 'steering: left');
    assert.ok(Math.abs(val('steer', { actualValueSteeringAngleDriver: 32767 }).n) < 0.01, 'steering: straight ahead in the middle');
    // the same moments from both fields of a car's log: the one with a CRC has its bytes swapped
    [[7296, 32796], [54143, 32723], [26239, 32614], [2944, 32779]].forEach(([crc, plain]) => assert.strictEqual(val('steer', { actualValueSteeringAngleDriver: crc }, 1).n, val('steer', { actualValueSteeringAngleDriver: plain }).n, 'steering: ' + crc));
    assert.ok(val('steer', { actualValueSteeringAngleDriver: 65535 }, 1).bad && val('steer', { actualValueSteeringAngleDriver: 7296 }).bad, 'steering: no angle a wheel cannot have');
    assert.strictEqual(val('running', { statusEngineRunDrive: 'MOTOR_LAEUFT' }).text, 'running');
    assert.strictEqual(val('running', { statusEngineRunDrive: 2 }).text, 'running', 'enums as numbers');
    assert.ok(val('handbrake', { statusContactHandBrake: 'SIGNAL_UNGUELTIG' }).bad, 'invalid enum = no data');
    assert.strictEqual(val('mode', { actualValueModeDrivingExperience: 'COMFORT_PLUS' }).text, 'Comfort plus', 'other enum names in words');
    assert.ok(val('mode', { actualValueModeDrivingExperience: 'SIGNAL_UNBEFUELLT' }).bad);
    assert.strictEqual(val('gear', { statusGearSelectionDrive: '_3' }).text, 'D3');
    assert.strictEqual(val('gear', { statusGearSelectionDrive: 7 }).text, 'D3');
    assert.strictEqual(val('gear', { statusGearSelectionDrive: 'P' }).text, 'P');
    assert.strictEqual(val('gear', { statusActualStageDrive: 'D', statusActualGearDrive: 'G4' }, 1).text, 'D4', 'gear from the gearbox status');
    // the gear the cluster shows (issue #301, a G82 manual): the gear alone, or with the position on an automatic
    assert.strictEqual(val('gear', { dummy1: '_4_P_GANG', dummy4: 'DUNKELSCHALTUNG__AUS' }, 2).text, '4', 'a manual: the cluster gear');
    assert.strictEqual(val('gear', { dummy1: 3, dummy4: 4 }, 2).text, 'D3', 'an automatic: D3 as the others give it');
    assert.strictEqual(val('gear', { dummy1: 15, dummy4: 'R' }, 2).text, 'R');
    assert.ok(val('gear', { dummy1: 'DUNKELSCHALTUNG', dummy4: 0 }, 2).bad, 'blank: no data');
    // the gear in the cluster's display data (issue #301, a G82 manual): 3 neutral, 100 first gear ..., a fallback only
    assert.strictEqual(val('gear', { currentGear: 100 }, 3).text, '1', 'display data 100 = first gear');
    assert.strictEqual(val('gear', { currentGear: 103 }, 3).text, '4');
    assert.strictEqual(val('gear', { currentGear: 3 }, 3).text, 'N');
    assert.ok(val('gear', { currentGear: 0 }, 3).bad && val('gear', { speed: {} }, 3).bad, 'unknown numbers: no data');
    {
        const it = SIG.ITEMS.gear, VI = 'de.bmw.infrastructure.VehicleInformation', DDSI = 'de.bmw.infotainment.displaydataserver.DisplayDataServer';
        const shown = (store) => { const b = SIG.pick(it, store); return b ? SIG.value(it, b.s, b.x.v) : null; };
        const manual = { [VI + ' DataPowerTrain2']: { v: { statusGearSelectionDrive: 'INITIALISIERUNG' }, t: 1 }, [DDSI + ' functionalLibraryData']: { v: { currentGear: 101 }, t: 2 } };
        assert.strictEqual(shown(manual).text, '2', 'a manual: the display data gear');
        manual[VI + ' DataPowerTrain2'] = { v: { statusGearSelectionDrive: 'R' }, t: 3 };
        assert.strictEqual(shown(manual).text, 'R', 'a manual in reverse: R from the gear selection');
        manual[VI + ' DataPowerTrain2'].t = 1;
        assert.strictEqual(shown(manual).text, 'R', 'a readable gear selection wins over the newer display data');
        const auto = { [VI + ' statusGearboxDrive']: { v: { statusActualStageDrive: 'D', statusActualGearDrive: 'G5' }, t: 1 }, [DDSI + ' functionalLibraryData']: { v: { currentGear: 4 }, t: 9 } };
        assert.strictEqual(shown(auto).text, 'D5', 'an automatic: its own gear, not the newer display data');
        assert.strictEqual(shown({ [DDSI + ' functionalLibraryData']: { v: { currentGear: 7 }, t: 9 } }), null, 'only an unknown display number: nothing');
    }
    assert.strictEqual(val('avgCons1', { consumptionAverage1BC1: 98, statusUnitOfMeasurementConsumptionBC: 'VERBRAUCH_IN_L_S_100KM' }).u, 'l/100km');
    assert.strictEqual(val('tripTime', { rideDurationHours: 1, rideDurationMinutes: 5 }).text, '1:05 h');
    assert.ok(val('abs', { qualifierFunctionABS: 0x1234 }).raw, 'unknown scaling: raw');
    assert.ok(val('rpm', undefined).bad && val('rpm', {}).bad, 'nothing = no data');
    // fuel: a 16 bit counter, 500 counts every 100 ms (5000 a second), wrapping
    const fl = new SIG.Flow(null);
    let cnt = 65000, tt = 1000;
    for (let n = 0; n < 40; n++) { fl.feed(cnt, tt); cnt = (cnt + 500) % 65536; tt += 100; }
    assert.ok(Math.abs(fl.rateAt(tt) - 5000) < 1, 'counter rate across the wrap: ' + fl.rateAt(tt));
    assert.strictEqual(fl.lph(tt), null, 'no l/h before the scaling is learned');
    let learned = false;
    for (let n = 0; n < 12; n++) { fl.feed(cnt, tt); cnt = (cnt + 500) % 65536; learned = fl.learn(18 * (1 + (n % 3 - 1) * 0.02), tt) || learned; tt += 100; }
    assert.ok(learned && Math.abs(fl.k - 0.0036) < 0.0001, 'k learned from the engine unit: ' + fl.k);
    assert.ok(Math.abs(fl.lph(tt) - 18) < 0.5, 'l/h from the counter');
    assert.strictEqual(fl.rateAt(tt + 4000), 0, 'nothing for 3 s: 0 (engine off)');
    const fl2 = new SIG.Flow(null);
    for (let n = 0; n < 30; n++) { fl2.feed(n * 300, n * 100); fl2.learn(n % 2 ? 4 : 30, n * 100); }
    assert.strictEqual(fl2.k, null, 'ratios that disagree teach nothing');
    // the demo sends only what the app subscribes to, with the members it reads
    const st = {};
    SIG.demo({ rpm: 3000, speed: 80, gear: 4, gLong: 0.2, gLat: 0.1, coolant: 90, oil: 100, torque: 300, throttle: 0.5 }, 5000, st).forEach(([i, f]) => {
        assert.ok(need[i] && need[i].indexOf(f) >= 0, 'demo ' + i + '.' + f + ' is subscribed');
    });

    /* ---------- screens of your own (screens.js) and the home-screen widget ---------- */
    // (the app's drawing uses the kit as the built app has it: ./kit = kit/runtime)
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'live-data-app-'));
    fs.symlinkSync(kit, path.join(stage, 'kit'), 'dir');
    ['picker.js', 'screens.js', 'units.js'].forEach((f) => fs.copyFileSync(path.join(ROOT, 'apps', 'live_data', f), path.join(stage, f)));
    process.on('exit', () => fs.rmSync(stage, { recursive: true, force: true }));
    const SCR = require(path.join(stage, 'screens'));
    const lids = SCR.LAYOUTS.map((l) => l.id);
    assert.strictEqual(new Set(lids).size, lids.length, 'layout ids unique');
    SCR.LAYOUTS.forEach((l) => {
        assert.ok(l.slots.length >= 1 && l.slots.length <= SCR.MAX_SLOTS, l.id + ': 1..' + SCR.MAX_SLOTS + ' gauges');
        l.slots.forEach((k) => assert.ok(SCR.KINDS[k], l.id + ': known gauge ' + k));
        // a box per gauge, inside the area: full screen and the widget's
        [[24, 52, 1552, 460, false], [35, 26, 314, 204, true]].forEach(([x, y, w, h, small]) => {
            const bs = SCR.boxes(l, x, y, w, h, small);
            assert.strictEqual(bs.length, l.slots.length, l.id + ': a box per gauge');
            bs.forEach((b) => assert.ok(b.x >= x - 0.01 && b.y >= y - 0.01 && b.x + b.w <= x + w + 0.01 && b.y + b.h <= y + h + 0.01 && b.w > 40 && b.h > 40,
                l.id + (small ? ' widget' : '') + ': box inside ' + JSON.stringify(b)));
        });
    });
    assert.strictEqual(SCR.layout('nope').id, SCR.LAYOUTS[0].id, 'an unknown layout: the first');
// 6-gauge screens (Danijel's idea: a dashboard of 4 or 6 values of your own)
assert.strictEqual(SCR.MAX_SLOTS, 6, 'a screen holds up to 6 gauges');
['nums6', 'dial5'].forEach((id) => [false, true].forEach((small) => {
    const L = SCR.layout(id), bs = SCR.boxes(L, 24, 44, 1552, 468, small);
    assert.strictEqual(L.id, id, id + ': a layout');
    assert.strictEqual(bs.length, L.slots.length, id + (small ? ' (widget)' : '') + ': a box for every gauge');
    bs.forEach((b, i) => {
        assert.ok(b.w > 100 && b.h > 100 && b.x >= 24 && b.y >= 44 && b.x + b.w <= 1576.5 && b.y + b.h <= 512.5, id + ' box ' + i + ' inside the page');
        bs.forEach((c, k) => { if (k > i) assert.ok(b.x + b.w <= c.x + 0.5 || c.x + c.w <= b.x + 0.5 || b.y + b.h <= c.y + 0.5 || c.y + c.h <= b.y + 0.5, id + ': boxes ' + i + ' and ' + k + ' apart'); });
    });
}));
    assert.strictEqual(SCR.nextLayout(SCR.LAYOUTS[SCR.LAYOUTS.length - 1].id), SCR.LAYOUTS[0].id, 'Layout goes round');
    let sc = SCR.scale('sig:rpm', null, 'rpm', null);
    assert.ok(sc.min === 0 && sc.max === 7000 && sc.red === 6500 && sc.zones.some((z) => z.color === 'crit' && z.from === 6500), 'rpm: 0-7000, red from 6500');
    sc = SCR.scale('18:useful:Engine oil (after filter)', 'Engine oil (after filter)', '°C', null);
    assert.ok(sc.min === 40 && sc.max === 150 && sc.zones.length === 2, 'oil: 40-150, warning and red');
    sc = SCR.scale('18:useful:Engine oil (after filter)', 'Engine oil (after filter)', '°F', null);
    assert.ok(sc.min === 100 && sc.max === 310 && sc.zones.length === 2 && sc.zones[1].from === 284 && sc.zones[1].to === 310, 'oil in °F: the °C scale converted, ends in tens ' + JSON.stringify(sc));
    sc = SCR.scale('sig:coolant', null, '°F', { lo: 190, hi: 200 });
    assert.ok(sc.min === 100 && sc.max === 270 && sc.red === 248, 'coolant in °F: red from 120 °C = 248 °F');
    assert.strictEqual(SCR.scale('sig:flow', null, 'l/h', { lo: 0, hi: 12 }).max, 40, 'l/h: 40 while below');
    assert.strictEqual(SCR.scale('sig:flow', null, 'l/h', { lo: 0, hi: 50.7 }).max, 60, 'l/h: grows to the next round number');
    assert.strictEqual(SCR.scale('x', null, 'bar', null).max, 3, 'by unit');
    sc = SCR.scale('x', null, 'mg', { lo: -3, hi: 41 });
    assert.ok(sc.min < -3 && sc.max >= 41 * 1.2 - 1e-9, 'nothing known: from the values seen ' + JSON.stringify(sc));
    assert.deepStrictEqual([50.7, 1.2, 7300, 13].map(SCR.niceUp), [60, 1.25, 8000, 15], 'round steps');
    assert.strictEqual(SCR.short('Fuel consumption (car signal)'), 'Fuel consumption', 'widget labels without brackets');
    // the other units Settings names: the scale in the car's unit, its ends round; mpg its own (issue #293)
    sc = SCR.scale('sig:boost', null, 'psi', null);
    assert.ok(sc.min === 0 && sc.max === 30, 'boost in psi: 0-2 bar -> 0-30 psi ' + JSON.stringify(sc));
    sc = SCR.scale('sig:boost', null, 'psi', { lo: 0, hi: 35 });
    assert.ok(sc.max >= 35 && sc.max % 5 === 0, 'psi: grows as the bar scale does (35 psi seen) ' + JSON.stringify(sc));
    assert.strictEqual(SCR.scale('sig:pFL', null, 'psi', null).min, 20, 'tyres in psi: from 1.5 bar = 21.8 psi, rounded down');
    assert.ok(SCR.scale('sig:torque', null, 'lb-ft', null).max === 450 && SCR.scale('sig:power', null, 'hp', null).max === 450, 'lb-ft and hp from the Nm / kW scales');
    // the top torque and power kept over a restart (#361)
    {
        const { Tops } = require(path.join(ROOT, 'apps', 'live_data', 'tops')), f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tops-')), 'tops.json'), quietLog = { warn: (m) => { throw new Error(m); } };
        const a = new Tops(f, quietLog);
        [500, 1900, 1900, 510].forEach((n) => a.feed('sig:torque', 'Nm', n));
        assert.strictEqual(a.get('sig:torque', 'Nm'), 510, 'a single high reading is not kept');
        [812, 830].forEach((n) => a.feed('sig:torque', 'Nm', n));
        [600, 615].forEach((n) => a.feed('sig:power', 'hp', n));
        [9000, 9001, 700].forEach((n) => a.feed('sig:torque', 'Nm', n));
        [250, 250].forEach((n) => a.feed('sig:speed', 'km/h', n));
        const b = new Tops(f, quietLog), hi = b.get('sig:torque', 'Nm');
        assert.ok(hi === 830 && b.get('sig:speed', 'km/h') === null && Math.abs(b.get('sig:power', 'hp') - 600) < 0.01 && Math.abs(b.get('sig:power', 'kW') - 447.4) < 0.1, 'kept over a restart, in any unit');
        assert.ok(SCR.scale('sig:torque', null, 'Nm', { lo: 0, hi }).max >= 830, 'the scale starts grown');
        b.forget('sig:torque');
        assert.strictEqual(new Tops(f, quietLog).get('sig:torque', 'Nm'), null, 'chosen again: forgotten');
    }
    assert.strictEqual(SCR.scale('sig:speed', null, 'mph', null).max, 180, 'mph: 260 km/h = 162 mph, rounded up');
    assert.strictEqual(SCR.scale('sig:tcAvg', null, 'mpg', { lo: 20, hi: 31 }).max, 60, 'mpg: its own scale, not the l/100 km one turned over');
    {
        const UNITS = require(path.join(ROOT, 'apps', 'live_data', 'units'));
        const set = (o) => UNITS.units((k) => o[k], () => !!o.diesel);
        const metric = set({});
        assert.deepStrictEqual(metric.shown({ n: 1.23, u: 'bar', d: 2 }), { n: 1.23, u: 'bar', d: 2 }, 'nothing set: the car\'s units');
        const us = set({ pressureUnit: 'psi', torqueUnit: 'lbft', powerUnit: 'hp', distUnit: 'mi', volumeUnit: 'gal', tempUnit: 'f', lambdaAs: 'afr' });
        const near = (v, n, u, d, what) => assert.ok(Math.abs(v.n - n) < 0.01 && v.u === u && v.d === d, what + ': ' + JSON.stringify(v));
        near(us.shown({ n: 1, u: 'bar', d: 2 }), 14.50, 'psi', 1, 'boost 1 bar');
        near(us.shown({ n: 1013, u: 'hPa', d: 0 }), 14.69, 'psi', 2, 'ambient 1013 hPa');
        near(us.shown({ n: 500, u: 'Nm', d: 0 }), 368.78, 'lb-ft', 0, 'torque 500 Nm');
        near(us.shown({ n: 285, u: 'kW', d: 0 }), 382.19, 'hp', 0, 'power 285 kW');
        near(us.shown({ n: 100, u: 'km/h', d: 0 }), 62.14, 'mph', 0, 'speed 100 km/h');
        near(us.shown({ n: 100, u: 'km', d: 1 }), 62.14, 'mi', 1, 'distance 100 km');
        near(us.shown({ n: 60, u: 'l', d: 0 }), 15.85, 'gal', 1, 'tank 60 l');
        near(us.shown({ n: 10, u: 'l/100 km', d: 1 }), 23.52, 'mpg', 1, '10 l/100 km');
        near(us.shown({ n: 0, u: 'l/100 km', d: 1 }), 99.9, 'mpg', 1, 'no fuel: 99.9 mpg, as the car shows');
        near(us.shown({ n: 90, u: '°C', d: 0 }), 194, '°F', 0, 'coolant 90 °C');
        near(us.shown({ n: 1, u: '', d: 3 }, { lambda: true }), 14.7, 'AFR', 2, 'lambda 1 on a petrol engine');
        near(set({ lambdaAs: 'afr', diesel: true }).shown({ n: 1, u: '', d: 3 }, { lambda: true }), 14.5, 'AFR', 2, 'lambda 1 on a diesel');
        assert.strictEqual(us.shown({ n: 0.5, u: '', d: 3 }).u, '', 'a value without a unit that isn\'t lambda stays');
        assert.strictEqual(set({ distUnit: 'mi' }).shown({ n: 10, u: 'l/100 km', d: 1 }).u, 'l/100 km', 'miles with litres: still l/100 km');
        near(set({ distUnit: 'mi', volumeUnit: 'galuk' }).shown({ n: 10, u: 'l/100 km', d: 1 }), 28.25, 'mpg', 1, 'UK gallons: UK mpg');
        near(set({ pressureUnit: 'kpa' }).shown({ n: 1.23, u: 'bar', d: 2 }), 123, 'kPa', 0, 'kPa');
        near(set({ powerUnit: 'ps' }).shown({ n: 285, u: 'kW', d: 0 }), 387.49, 'PS', 0, 'PS');
        assert.ok(us.shown({ n: 3, u: 'mph', d: 0 }).u === 'mph' && us.shown({ n: 30, u: 'mpg US', d: 1 }).u === 'mpg US', 'the car\'s own display units stay');
        assert.ok(us.unit('bar') === 'psi' && us.unit('l/100 km') === 'mpg' && us.unit('rpm') === 'rpm', 'unit names');
        const keys = aspecU().settings.map((x) => x.key);
        UNITS.KEYS.forEach((k) => assert.ok(keys.indexOf(k) >= 0, 'a setting for ' + k));
        UNITS.KEYS.filter((k) => k !== 'tempUnit').forEach((k) => {
            const st = aspecU().settings.find((x) => x.key === k);
            assert.ok(st.default === st.options[0][0] && st.options.slice(1).every((o) => UNITS.RULES[k] ? UNITS.RULES[k][o[0]] : k === 'lambdaAs'), k + ': the car\'s unit by default, each other one converted');
        });
    }
    // every cylinder's misfires on one gauge: the total and a cell per cylinder, in every layout and the widget
    const cylSlot = { name: 'Misfires, all cylinders', text: '7', n: 7, u: '', d: 0, cyls: [0, 1, 0, 6, 0, null], names: [1, 2, 3, 4, 5, 6], sc: SCR.scale('x', null, '', { lo: 0, hi: 7 }) };
    SCR.LAYOUTS.forEach((l) => [false, true].forEach((small) => {
        const rec = new (require(path.join(kit, 'record')).Recorder)(small ? 384 : 1600, small ? 256 : 520), texts = [], text = rec.text.bind(rec);
        rec.text = (str, ...a) => { texts.push(String(str)); return text(str, ...a); };
        SCR.draw(rec, require(path.join(kit, 'themes')).theme('m_tricolour'), require(path.join(kit, 'gauges')), l, [cylSlot, cylSlot, cylSlot, cylSlot, cylSlot, cylSlot],
            small ? { x: 35, y: 26, w: 314, h: 204 } : { x: 24, y: 52, w: 1552, h: 460 }, small, -1, require(path.join(kit, 'text-layout')).fitText);
        const w = texts.join(' ');
        assert.ok(/\b6\b/.test(w) && /-/.test(w) && (small || /\b7\b/.test(w)), l.id + (small ? ' widget' : '') + ': the cylinders\' counts' + (small ? '' : ' and the total') + ' (' + w.slice(0, 120) + ')');
    }));
    // every layout draws, full screen and as the widget, with a number, a text, no data and an empty gauge
    const { Recorder } = require(path.join(kit, 'record'));
    const G = require(path.join(kit, 'gauges')), { theme } = require(path.join(kit, 'themes')), { fitText } = require(path.join(kit, 'text-layout'));
    const sample = [
        { name: 'Engine speed', text: '3000 rpm', n: 3000, u: 'rpm', d: 0, peak: 3500, hist: [1, 2, 3], sc: SCR.scale('sig:rpm', null, 'rpm', null) },
        { name: 'Gear', text: 'D4', n: null, sc: SCR.scale('sig:gear', null, '', null) },
        { name: 'Boost', text: 'no data', dim: true, n: null, u: 'bar', sc: SCR.scale('x', 'Boost', 'bar', null) },
        { empty: true },
    ];
    SCR.LAYOUTS.forEach((l) => [false, true].forEach((small) => {
        const rec = new Recorder(small ? 384 : 1600, small ? 256 : 520);
        SCR.draw(rec, theme('m_tricolour'), G, l, sample, small ? { x: 35, y: 26, w: 314, h: 204 } : { x: 24, y: 52, w: 1552, h: 460 }, small, 0, fitText);
        assert.ok(rec.words().length > 0, l.id + (small ? ' widget' : '') + ' draws');
    }));
    // the widget's picture: each size inside the picture, the smaller ones further in (the HMI fades the edges)
    const inside = (a, b) => a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h;
    const wb = {}; ['small', 'medium', 'large'].forEach((f) => { wb[f] = SCR.widgetBox(384, 256, [0.09, 0.1], f); });
    assert.ok(inside(wb.large, { x: 0, y: 0, w: 384, h: 256 }) && inside(wb.medium, wb.large) && inside(wb.small, wb.medium), 'widget sizes nest ' + JSON.stringify(wb));
    assert.deepStrictEqual(SCR.widgetBox(384, 256, [0.1, 0.1, 0.1, 0.1], 'nope'), SCR.widgetBox(384, 256, [0.1, 0.1], 'medium'), 'safe: 2 or 4 shares, medium by default');
    const aspec = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'live_data', 'app.json'), 'utf8'));
    assert.ok(aspec.startWidget && aspec.startWidget.image && aspec.startWidget.size, 'a home-screen widget');
    const wset = aspec.settings.find((s) => s.key === 'widget');
    assert.ok(wset && wset.options.length === SCR.MAX_SCREENS, 'the widget can show each screen');
    assert.ok(aspec.settings.some((s) => s.key === 'widgetFps'), 'widget: redraws a second');
    const wfit = aspec.settings.find((s) => s.key === 'widgetFit');
    assert.ok(wfit && wfit.options.every((o) => SCR.FIT[o[0]]) && SCR.FIT[wfit.default], 'widget: picture size setting');

    function aspecU() { return JSON.parse(fs.readFileSync(path.join(ROOT, 'apps', 'live_data', 'app.json'), 'utf8')); }
    /* ---------- a new install: its screens and settings ---------- */
    // (SIG: signals.js, from the car signals' checks above)
    assert.ok(SCR.DEFAULTS.length >= 1 && SCR.DEFAULTS.length <= SCR.MAX_SCREENS, 'default screens');
    SCR.DEFAULTS.forEach(([lid, ids]) => {
        assert.strictEqual(SCR.layout(lid).id, lid, 'default screen: layout ' + lid);
        assert.strictEqual(ids.length, SCR.layout(lid).slots.length, lid + ': a value for each gauge');
        ids.forEach((id) => assert.ok(SIG.ITEMS[id] && !SIG.ITEMS[id].raw, lid + ': ' + id + ' is a car signal with a known scale'));
    });
    const setting = (k) => aspec.settings.find((x) => x.key === k);
    assert.ok(setting('currency').default === 'EUR' && setting('currency').options.some((o) => o[0] === 'EUR'), 'currency: EUR');
    assert.strictEqual(setting('details').default, false, 'sources and unverified values: off');
    assert.ok(setting('tempUnit').default === 'c' && setting('tempUnit').options.map((o) => o[0]).join() === 'c,f', 'temperature unit: Celsius by default, or Fahrenheit');
    assert.ok(setting('show').options.some((o) => o[0] === setting('show').default) && setting('show').reset >= 2, 'unit pages: a known default, reset from the old one');
    assert.ok(/^1\.\d+\.\d+$/.test(aspec.version), 'version 1.x');
    assert.ok(!aspec.settings.some((x) => /UAH/.test(String(x.default))), 'no local currency as a default');

    /* ---------- the value picker (picker.js) ---------- */
    const PICK = require(path.join(stage, 'picker'));
    const picked = [];
    let lay = 'dial2', removed = 0;
    const groups = () => [
        { name: 'Car signals: Engine', items: [{ key: 'sig:rpm', fav: { sig: 'rpm', name: 'Engine speed' }, name: 'Engine speed', text: () => ({ text: '800 rpm' }) },
            { key: 'sig:oil', fav: { sig: 'oil', name: 'Engine oil' }, name: 'Engine oil', text: () => ({ text: '90 °C' }) }] },
        { name: 'Engine unit: Oil', items: [{ key: '18:useful:Oil pressure', fav: { addr: 18, useful: 'Oil pressure' }, name: 'Oil pressure', text: () => ({ text: '...', dim: true }) }] },
    ];
    const pick = (cur) => PICK.valueSheet({ title: 'Gauge 1', groups, current: cur, choose: (c) => picked.push(c) });
    let ps = pick('sig:oil');
    assert.ok(ps.group === 0 && ps.sub === 1 && ps.listed().length === 2, 'opens on the value the gauge has, its group\'s values listed (to be read)');
    ps.move(-1); assert.strictEqual(ps.sub, 1, 'the first click of the knob shows where it is');
    ps.move(-1);
    assert.strictEqual(ps.press(), 'close', 'press: taken');
    assert.deepStrictEqual(picked.pop(), ['sig:rpm', { sig: 'rpm', name: 'Engine speed' }], 'the key and what is kept with it');
    ps = pick(null); ps.move(1); ps.move(1);
    assert.ok(ps.press() === 'close' && picked.pop()[0] === 'sig:oil', 'an empty gauge: the first group\'s values, a few turns and a press');
    ps = pick('sig:rpm'); ps.move(1); ps.move(-1);
    assert.ok(ps.press() === 'close' && picked.length === 0, 'above the values: Close');
    ps.move(-1);
    assert.ok(ps.press() === 'close' && picked.pop() === null, 'and Empty gauge');
    ps = pick('sig:rpm'); ps.move(1);
    assert.strictEqual(ps.back(), null, 'back: from the values to the groups');
    ps.move(1); ps.press();
    assert.ok(ps.press() === 'close' && picked.pop()[0] === '18:useful:Oil pressure', 'the next group\'s first value');
    ps = pick('sig:rpm'); ps.press(); ps.back(); assert.strictEqual(ps.back(), 'close', 'back again: closed');
    const layoutSheet = (opts) => PICK.layoutSheet(Object.assign({ title: 'Screen layout', layouts: SCR.LAYOUTS, boxes: SCR.boxes, layout: lay, setLayout: (id) => { lay = id; }, remove: () => { removed++; } }, opts || {}));
    let ls = layoutSheet();
    ls.move(1);
    assert.ok(ls.press() === 'close' && lay === SCR.LAYOUTS[1].id, 'the layout: chosen from its picture');
    ls = layoutSheet({ layout: SCR.LAYOUTS[0].id }); ls.move(-2);
    assert.ok(ls.press() === null && !removed, 'remove: once marks it');
    assert.ok(ls.press() === 'close' && removed === 1, 'again: removed');
    ls = layoutSheet({ remove: null }); ls.move(-9);
    assert.strictEqual(ls.focus, -1, 'a new screen: no removal');
    const price = { p: 1.8 }, prs = PICK.priceSheet({ price: () => price.p, nudge: (d) => { price.p = Math.round((price.p + d) * 100) / 100; }, keep() {}, currency: () => 'EUR' });
    prs.move(2);
    assert.ok(Math.abs(price.p - 2.0) < 1e-9 && prs.press() === 'close', 'fuel price: the knob 0.10 a step, press keeps it');

    /* ---------- the demo engine unit answers with values that make sense ---------- */
    const DEMO = require(path.join(ROOT, 'apps', 'live_data', 'demo'));
    let answered = 0;
    Object.keys(dme).forEach((d) => {
        const e = dme[d], r = DEMO.reply(0x12, 0x22, parseInt(d, 16), 1, e);
        if (!r || r[0] !== 0x62) return;
        answered++;
        const v = decode(e, r);
        e.f.forEach((f, i) => { if (f.u === '°C' && !f.m) assert.ok(v[i].value > -40 && v[i].value < 150, d + ': a believable temperature ' + v[i].value); });
    });
    assert.ok(answered > Object.keys(dme).length / 2, 'demo: most built-in engine values answer (' + answered + ')');

    /* ---------- the trip computer (trips.js) ---------- */
    const TR = require(path.join(ROOT, 'apps', 'live_data', 'trips'));
    let tq = new TR.Trips({ price: 0 }), tt0 = new Date(2026, 9, 28, 8, 0, 0).getTime(), tnow = tt0;
    const drive = (secs, o) => { let r = { started: false, ended: null }; for (let k = 0; k < secs * 2; k++) { tnow += 500; const x = tq.feed(tnow, o); if (x.started) r.started = true; if (x.ended) r.ended = x.ended; } return r; };
    assert.ok(!drive(60, { running: 'off', speed: 0 }).started, 'no trip with the engine off');
    assert.ok(drive(1, { running: 'running', speed: 0 }).started, 'a trip starts with the engine');
    drive(60, { running: 'running', speed: 0, lph: 1.2, src: 'signal', odo: 1000, tank: 40 });
    drive(1800, { running: 'running', speed: 60, lph: 6, src: 'signal', odo: 1030, tank: 37 });
    drive(120, { running: 'off', speed: 0 });                                 // start-stop at the lights: the same trip
    drive(1800, { running: 'running', speed: 60, lph: 6, src: 'engine unit', odo: 1060, tank: 35 });
    assert.ok(tq.cur && Math.abs(tq.cur.km - 60) < 0.1 && Math.abs(tq.cur.l - 6.02) < 0.01, 'one trip over a short stop: ' + tq.cur.km + ' km ' + tq.cur.l + ' l');
    // the head unit sleeps 5 min (the app restarted from its file): the same trip, nothing counted over the gap
    tq = new TR.Trips(JSON.parse(JSON.stringify(tq))); tnow += 5 * 60000;
    drive(60, { running: 'running', speed: 60, lph: 6, odo: 1061 });
    assert.ok(Math.abs(tq.cur.km - 61) < 0.1, 'after 5 min asleep: the same trip goes on ' + tq.cur.km);
    let ended = drive(TR.END_MS / 1000 + 2, { running: 'off', speed: 0 }).ended;
    assert.ok(ended && !tq.cur && Math.abs(ended.km - 61) < 0.1 && ended.src === 'signal+engine unit' && ended.odo0 === 1000 && ended.odo1 === 1061 && ended.tank0 === 40,
        'engine off 10 min: the trip is kept ' + JSON.stringify(ended));
    assert.ok(Math.abs(TR.per100(ended) - 10) < 0.05 && ended.lIdle > 0.015 && TR.per100({ km: 0.5, l: 1 }) === null, 'l/100 km from 1 km, the minute standing not in it: ' + TR.per100(ended));
    {
        const st = new TR.Trips(null); let at = tnow;
        const go = (secs, speed, lph) => { for (let k = 0; k < secs * 2; k++) st.feed(at += 500, { running: 'running', speed, lph }); };
        go(600, 60, 6); const was = TR.per100(st.cur);
        go(600, 0, 1.5); go(60, 4, 2);
        assert.ok(Math.abs(TR.per100(st.cur) - was) < 0.1 && Math.abs(TR.per100(st.total('all', at)) - was) < 0.1, 'ten minutes standing and creeping: the average stays');
        assert.ok(st.cur.l > 1.25, 'the fuel used counts it');
        // the tank loses 10 % more than counted: the fuel used follows it, kept in the file
        let tk = new TR.Trips(null), level = 60; const said = [];
        const burn = (secs) => { for (let k = 0; k < secs * 2; k++) { level -= 11 / 7200; tk.feed(at += 500, { running: 'running', speed: 100, lph: 10, tank: Math.round(level) }); if (tk.said) { said.push(tk.said); tk.said = null; } } };
        burn(3600); assert.strictEqual(tk.tank.k, 1, 'under 15 litres: as counted');
        tk = new TR.Trips(JSON.parse(JSON.stringify(tk))); burn(3600);
        assert.ok(Math.abs(tk.tank.k - 1.1) < 0.03 && said.length > 18, 'fitted to the tank: ' + tk.tank.k);
        const l0 = tk.cur.l; burn(360); assert.ok(Math.abs(tk.cur.l - l0 - 1.1) < 0.04, 'the fuel used follows the tank: ' + (tk.cur.l - l0));
    }
    // the head unit asleep longer: the next start ends the old trip at its last sign of life
    drive(1, { running: 'running', speed: 0 }); drive(600, { running: 'running', speed: 30, lph: 3 });
    const saved = JSON.parse(JSON.stringify(tq)); tq = new TR.Trips(saved); tnow += 3 * 3600000;
    const r2 = drive(1, { running: 'off', speed: 0 });
    assert.ok(r2.ended && Math.abs(r2.ended.km - 5) < 0.05 && r2.ended.end < tnow - 3 * 3600000 + 1000 && !tq.cur, 'asleep 3 h: the trip ended when the car stopped');
    assert.strictEqual(drive(30, { running: 'running', speed: 0, lph: 0.5 }).ended, null);
    tq.finish();
    assert.strictEqual(tq.trips.length, 2, 'started, warmed up, stopped: not a trip');
    // the fuel price: a new install starts with the default, a saved one is kept (also none)
    assert.ok(TR.PRICE === 1.8 && new TR.Trips(null).price === TR.PRICE, 'a new install: 1.80 a litre');
    assert.ok(new TR.Trips({ price: 2.05 }).price === 2.05 && new TR.Trips({ price: 0 }).price === 0, 'a saved price is kept');
    // costs (no price from the start): a trip without a price takes the one set; one with a price keeps it
    assert.strictEqual(tq.total('today', tnow).cost, null, 'no price: no cost');
    tq.setPrice(60);
    assert.ok(Math.abs(tq.cost(tq.trips[0]) - tq.trips[0].l * 60) < 1e-9, 'priced when the price is set');
    drive(1, { running: 'running', speed: 0 }); drive(600, { running: 'running', speed: 60, lph: 6 }); drive(TR.END_MS / 1000 + 2, { running: 'off', speed: 0 });
    tq.setPrice(70);
    const lastTrip = tq.trips[tq.trips.length - 1];
    assert.ok(lastTrip.price === 60 && Math.abs(tq.cost(lastTrip) - lastTrip.l * 60) < 1e-9, 'a finished trip keeps its price');
    const tday = tq.total('today', tnow), tall = tq.total('all', tnow);
    assert.ok(tday.n === 3 && Math.abs(tday.km - tall.km) < 1e-9 && Math.abs(tday.cost - (tq.trips[0].l + tq.trips[1].l) * 70 - lastTrip.l * 60) < 1e-6, 'today: every trip, each at its price');
    // kept: the last 5 trips, 31 days; the file stays small
    for (let k = 0; k < 120; k++) { tnow += 86400000 / 3; drive(1, { running: 'running', speed: 0 }); drive(120, { running: 'running', speed: 50, lph: 5 }); tnow += TR.END_MS + 1000; drive(1, { running: 'off', speed: 0 }); }
    assert.strictEqual(tq.trips.length, TR.KEEP, 'the last ' + TR.KEEP + ' trips');
    assert.ok(Object.keys(tq.days).length <= TR.DAYS, 'a total a day for ' + TR.DAYS + ' days');
    assert.ok(tq.total('all', tnow).n === 123 && tq.total('week', tnow).n <= 22 && tq.total('last', tnow).n === 5, 'totals');
    assert.ok(JSON.stringify(tq).length < 8000, 'data/trips.json stays small: ' + JSON.stringify(tq).length + ' bytes');
    assert.strictEqual(new TR.Trips({ trips: [{ start: 'x' }], days: { bad: 1 }, price: -3 }).trips.length, 0, 'a damaged file is ignored');

    /* ---------- this drive's misfires and knocks (trips.js Counts, #327) ---------- */
    {
        const dc = new TR.Counts();
        // a misfire counter over a moving window: rises added, a fall (the window moved on) adds nothing
        [0, 0, 2, 3, 3, 1, 0, 4, 4, 2].forEach((v) => dc.feed('12:4B30', 'rise', v));
        assert.strictEqual(dc.get('12:4B30'), 3 + 4, 'misfires: every rise between readings');
        assert.strictEqual(new TR.Counts().feed('x', 'rise', 5), 0, 'the first reading is where it starts, not a rise');
        // knock: each change from 0 to set, however long it stays set
        [0, 1, 1, 1, 0, 0, 1, 0, 1, 1].forEach((v) => dc.feed('12:4A36', 'onset', v));
        assert.strictEqual(dc.get('12:4A36'), 3, 'knocks: each time the flag is set');
        dc.feed('12:4A36', 'onset', null); dc.feed('12:4A36', 'onset', 0); dc.feed('12:4A36', 'onset', 1);
        assert.strictEqual(dc.get('12:4A36'), 4, 'no reading in between: the flag still counts once');
        assert.strictEqual(dc.get('13:4A36'), 0, 'a unit not read yet: 0');
        // reset: totals and the last readings go (a counter higher than before the reset adds nothing at once)
        const v0 = dc.ver;
        dc.reset();
        assert.ok(dc.ver > v0 && dc.get('12:4B30') === 0 && !dc.has('12:4B30'), 'reset: 0');
        dc.feed('12:4B30', 'rise', 9);
        assert.strictEqual(dc.get('12:4B30'), 0, 'after a reset the next reading starts it again');
        dc.feed('12:4B30', 'rise', 11);
        assert.strictEqual(dc.get('12:4B30'), 2);
        // the demo's drive so far, then counted on from there
        dc.reset(); dc.set('demo:12:4B30', 9); dc.feed('demo:12:4B30', 'rise', 1); dc.feed('demo:12:4B30', 'rise', 2);
        assert.strictEqual(dc.get('demo:12:4B30'), 10, 'a total to start from');
    }
    // #344: the engine unit's own count of the driving cycle (its misfire monitor, test id 0C), service 06 and 22 F6xx
    {
        const rec = (tid, v) => [tid, 0x24, v >> 8, v & 0xFF, 0, 0, 0xFF, 0xFF];
        const s06 = [0x46, 0xA4].concat(rec(0x0B, 7), [0xA4], rec(0x0C, 3));            // cylinder 3: average 7, this cycle 3
        const v06 = decode(STD.MON['MON A4'], s06, {})[0];
        assert.strictEqual(v06.value, 3, 'service 06: test id 0C, the second record (' + JSON.stringify(v06) + ')');
        const f6 = [0x62, 0xF6, 0xA4].concat(rec(0x0C, 12), rec(0x0B, 5));
        assert.strictEqual(decode(STD.MON['F6A4'], f6, {})[0].value, 12, '22 F6xx: test id 0C, the first record');
        assert.ok(/no test result 0C/.test(decode(STD.MON['F6A4'], [0x62, 0xF6, 0xA4].concat(rec(0x0B, 5)), {})[0].why), 'no 0C record: said');
        // 'cycle': the first reading of a drive is that drive's so far (the engine unit counts from the engine start),
        // rises after it added, a new driving cycle (back to 0) adds nothing; after Reset by hand: from the next reading
        const dc = new TR.Counts();
        [4, 4, 6, 0, 2].forEach((v) => dc.feed('12:MON A2', 'cycle', v));
        assert.strictEqual(dc.get('12:MON A2'), 4 + 2 + 2, 'cycle: the drive so far, then each rise, a new engine start too');
        dc.reset(undefined, true);
        [6, 7].forEach((v) => dc.feed('12:MON A2', 'cycle', v));
        assert.strictEqual(dc.get('12:MON A2'), 1, 'cycle after Reset by hand: from the next reading');
        dc.reset();
        dc.feed('12:MON A2', 'cycle', 5);
        assert.strictEqual(dc.get('12:MON A2'), 5, 'cycle after a new trip: the engine unit\'s count again');
        // the counter an entry is on stays, whatever the others have
        assert.strictEqual(dc.held(['12:MON A2', '12:F6A2', '12:4B23']), '12:MON A2', 'held: the one that counted');
        assert.strictEqual(dc.held(['12:MON A3', '12:F6A3']), null, 'held: none yet');
        dc.feed('12:4B24', 'rise', 0);
        assert.strictEqual(dc.held(['12:MON A3', '12:F6A3', '12:4B24']), '12:4B24', 'held: a counter still at 0 too');
        // the demo car has no monitors: its misfires this drive are the live counters added up, as before
        assert.deepStrictEqual([DEMO.reply(0x12, 0x06, 0xA2, 2, null), DEMO.reply(0x12, 0x22, 0xF6A2, 2, STD.MON.F6A2)], [[0x7F, 0x06, 0x11], [0x7F, 0x22, 0x31]], 'demo: no monitors');
    }
    // the demo: a misfire counter that rises and falls back, a knock now and then, totals that look like a drive
    {
        const realNow = Date.now, at = (ms, id) => { Date.now = () => ms; try { return DEMO.reply(0x12, 0x22, id, 2, dme[id.toString(16).toUpperCase()]); } finally { Date.now = realNow; } };
        const mis = [0, 12000, 24000, 36000, 48000].map((ms) => { const r = at(ms, 0x4B30); return r[3] * 256 + r[4]; });
        const dc = new TR.Counts();
        mis.forEach((v) => dc.feed('k', 'rise', v));
        assert.ok(mis.some((v, i) => i && v < mis[i - 1]) && dc.get('k') > 0, 'demo: cylinder 4 counts up and falls back ' + mis.join(' '));
        const knocks = [];
        for (let ms = 0; ms < 60000; ms += 300) knocks.push(at(ms, 0x4A36)[3]);
        const dk = new TR.Counts();
        knocks.forEach((v) => dk.feed('k', 'onset', v));
        assert.ok(dk.get('k') >= 3 && dk.get('k') <= 5, 'demo: a knock now and then (' + dk.get('k') + ' a minute)');
        assert.ok(Object.keys(DEMO.DRIVE).every((d) => dme[d]) && DEMO.DRIVE['4A36'] > 0, 'demo: a drive so far');
    }

    /* ---------- the app talks to the car only through the read-only link ---------- */
    const appSrc = fs.readFileSync(path.join(ROOT, 'apps', 'live_data', 'main.js'), 'utf8');
    assert.ok(!/signals\.(set|call|proxy)\(|setValue\(/.test(appSrc + fs.readFileSync(path.join(ROOT, 'apps', 'live_data', 'signals.js'), 'utf8')),
        'car signals: only watched, never set or called');
    assert.ok(!/new\s+Diag\s*\(/.test(appSrc), 'no full Diag in the app');
    assert.ok(!/\{[^}]*\bDiag\b[^}]*\}\s*=\s*require\('\.\/kit\/diag'\)/.test(appSrc), 'the app does not import Diag');
    assert.ok(!/require\('\.\/kit\/dids'\)/.test(appSrc), 'nor the DID reader on a full link');
    assert.ok(/new ReadOnlyDiag\(/.test(appSrc), 'the app uses the read-only link');
    // #293: a unit given up on (asleep before the engine started) is asked again every 30 s and when the engine starts,
    // the engine unit included (it used to stay "not answering" until a scan)
    assert.ok(/if \(running\) units\.concat\(\[soloDme, soloSlave\]\)\.forEach\(\(u\) => \{\s*if \(!u \|\| u\.demo \|\| !u\.silent \|\| \(!started && Date\.now\(\) - \(wokenT\[u\.addr\] \|\| 0\) < 30000\)\) return;/.test(appSrc)
        && /u\.silent = false; link\.wake\(u\.addr\);/.test(appSrc) && /started = running && !wasRunning/.test(appSrc), 'silent units asked again: when the engine starts, then every 30 s while it runs (never with it off)');
    // #327: this drive's totals come from the readings taken anyway (record), never a read of their own; a new drive
    // (the trip computer's next trip, else the car switched on) and the Engine page reset them
    assert.ok(/u\.res\[row\.key\] = r;\s*if \(r\.ok\) countFeed\(u, row\);/.test(appSrc), 'totals fed from each reading');
    assert.strictEqual((appSrc.match(/countFeed\(/g) || []).length, 2, 'countFeed: defined and called from record only');
    assert.ok(/if \(r\.started\) driveReset\(/.test(appSrc) && /if \(started && !tripsOn\(\)\) driveReset\(/.test(appSrc), 'a new drive resets the totals');
    assert.ok(/name: 'Reset drive totals', run: \(\) => driveReset\('by hand', true\)/.test(appSrc), 'the Engine page resets them by hand');

    // the pages beyond Gauges, Trips and Engine are switched on in Settings: off, and nothing of them runs
    ['allValues', 'energyPage', 'logPage', 'signalsPage', 'unitsPage', 'details'].forEach((k) => {
        const s = aspec.settings.find((x) => x.key === k);
        assert.ok(s && s.default === false && s.group === 'More pages and data', k + ': an option, off');
    });

    console.log('live data tests passed');
}

main().catch((e) => { console.error(e); process.exit(1); });

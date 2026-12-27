'use strict';
// Ambient config's any colour (apps/ambient_config: lin.js, scenes.js, lights.js, control.js): the body controller's
// status read and writes, the animations, one write at a time with the lights renewed and given back, the
// driving modes' looks, favourites and the flash file.
//   node kit/tools/test_ambient_rgb.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ambient-rgb-'));
process.env.MGU_AMBIENT_FLASH = path.join(TMP, 'flash.json');
const A = path.join(__dirname, '..', '..', 'apps', 'ambient_config');
const L = require(path.join(A, 'lin'));
const S = require(path.join(A, 'scenes'));
const { Lights } = require(path.join(A, 'lights'));
const { Control, DEFAULT_LOOK } = require(path.join(A, 'control'));

let fails = 0, checks = 0;
const ok = (c, msg) => { checks++; if (!c) { fails++; console.log('FAIL ' + msg); } };
const log = { info() {}, warn() {}, error() {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// until cond() holds, at most max ms (a busy machine runs the lights' timers late: a fixed wait then saw nothing)
const until = async (cond, max) => { const t0 = Date.now(); while (!cond() && Date.now() - t0 < (max || 3000)) await sleep(20); };

// status reply: 62 DA5F, records of 10 (location, blue, green, red, brightness, white, 4 faults), empty FF
const reply = (did, locs, fault) => {
    const b = [0x62].concat(did);
    for (let i = 0; i < 26; i++) b.push.apply(b, locs[i] ? [locs[i], 254, 60, 120, 100, 0, fault === i ? 1 : 0, 0, 0, 0] : [0xff, 0xff, 0xff, 0xff, 0x7f, 3, 7, 7, 7, 7]);
    return b.concat([2]);
};
// the ring: a tap near red / green / blue gives exactly that colour; the < / > steps land on them (#135)
const same = (a, b) => a.join() === b.join();
ok(same(S.hsv(S.snapHue(3), 1, 1), [255, 0, 0]) && same(S.hsv(S.snapHue(357.5), 1, 1), [255, 0, 0]), 'a tap 3 degrees off red is red');
ok(same(S.hsv(S.snapHue(118), 1, 1), [0, 255, 0]) && same(S.hsv(S.snapHue(244), 1, 1), [0, 0, 255]), 'near green / blue: exactly green / blue');
ok(S.snapHue(20) === 20 && S.snapHue(90) === 90, 'a hue between them stays as tapped');
let h = S.hueOf([120, 60, 255]), seen = [];      // the default violet, 258.5 degrees
for (let i = 0; i < 24; i++) { h = S.stepHue(h, 15); seen.push(h); }
ok(seen.indexOf(0) >= 0 && seen.indexOf(120) >= 0 && seen.indexOf(240) >= 0 && seen.every((x) => x % 15 === 0 && x >= 0 && x < 360), '> from violet comes to 0, 120, 240 exactly');
ok(S.stepHue(0, -15) === 345 && S.stepHue(345, 15) === 0, '< from red wraps to 345, > back to red');
const bus1 = L.parseStatus(0, reply([0xda, 0x5f], [0x0f, 0x0e, 0x0c], 1));
ok(bus1.length === 3 && bus1[2].nad === 3 && bus1[2].name === 'Passenger front door line' && bus1[2].part === 'upper' && bus1[1].part === 'lower', 'status: lights, places, upper / lower');
ok(bus1[0].rgb.join() === '120,60,254' && bus1[0].bright === 100 && bus1[1].fault && !bus1[0].fault, 'status: colour read red, green, blue; a fault');
// #182: BDC_G11 (G30) names doors and dash by height: 0x0A / 0x11 / 0x14 / 0x16 / 0x18 its lower strips
const g11 = L.parseStatus(0, reply([0xda, 0x5f], [0x0a, 0x11, 0x14, 0x16, 0x18, 0x13, 0x05]), L.BDC_G11);
ok(g11.slice(0, 5).every((l) => l.part === 'lower') && g11[5].part === 'upper' && g11[6].part === 'upper' && g11[4].name === 'Dash bottom passenger', 'BDC_G11: rear door / dash bottom strips are lower lights');
const g05 = L.parseStatus(0, reply([0xda, 0x5f], [0x0a, 0x18]));
ok(g05.every((l) => l.part === 'upper') && /decor/i.test(g05[1].name), 'BDC_G05 (no index): the same codes stay decor lines');
ok(L.parseStatus(0, [0x7f, 0x22, 0x31]) === null && L.parseStatus(1, reply([0xda, 0x5f], [1])) === null, 'status: a refusal or another bus\'s reply is none');
// a G20 M340i's body module (0F2680): records of 11 (one byte more after the faults, 03), empty ones
// FF FF FF FF 7F 03 07 07 07 07 03. Read as 10 they gave the car's log: 40 "lights", "Light 0", "Light 7F" ...
const reply11 = (did, locs) => {
    let b = [0x62].concat(did);
    for (let i = 0; i < 26; i++) b = b.concat(locs[i] !== undefined ? [locs[i], 0x78, 0, 0xfe, 0x64, 0, 0, 0, 0, 0, 3] : [0xff, 0xff, 0xff, 0xff, 0x7f, 3, 7, 7, 7, 7, 3]);
    return b.concat([2]);
};
const m1 = reply11([0xda, 0x5f], [0x0f, 0x0e, 0x0c, 0x12, 0x22, 0x10, 0x04]);
const m2 = reply11([0xe3, 0xd1], [0x15, 0x17, 0x13, 0x1d, 0x03, 0x08, 0x07, 0x05, 0x0b, 0x01, 0x21, 0x09, 0x02]);
const asTen = (b) => { const o = []; for (let i = 0; i < 26; i++) { const r = b.slice(3 + i * 10, 13 + i * 10); if (r.length === 10 && r[0] !== 0xff) o.push(r[0]); } return o; };
ok(asTen(m1).join() === [0x0f, 3, 0, 0, 0, 0, 0, 0x64, 3, 7, 7, 7, 7, 3, 0x7f, 3, 7, 7].join(), 'records of 11 read as 10: the M340i\'s log (the fixture is its reply)');
ok(L.recordSize(m1) === 11 && L.recordSize(m2) === 11, 'records of 11 seen as 11');
const p1 = L.parseStatus(0, m1), p2 = L.parseStatus(1, m2);
ok(p1.length === 7 && p2.length === 13 && p1.concat(p2).every((l) => !l.fault && l.bright === 100 && l.rgb.join() === '254,0,120'), 'records of 11: 20 lights, colour, brightness, no faults');
ok(p2[0].name === 'Dash line centre' && p2[1].name === 'Dash line passenger' && p2[1].nad === 2 && p2[1].part === 'upper', 'records of 11: the dash\'s passenger half an upper light at NAD 2');
ok(p1.map((l) => l.nad).join() === '1,2,3,4,5,6,7' && p2[12].nad === 13 && p2[12].name === 'Footwell driver rear', 'records of 11: NAD = the record\'s place');
ok(L.recordSize(reply([0xda, 0x5f], [0x0f, 0x0e, 0x0c])) === 10 && L.recordSize(reply([0xda, 0x5f], [0x0f, 0x23, 0x5a])) === 10 && L.recordSize(reply([0xda, 0x5f], [])) === 10, 'records of 10 (with unknown codes, or none) stay 10');
ok(L.writeFrame(0, 3, [255, 0, 300], 120, 400).join() === [0xda, 0x5e, 3, 1, 100, 0xfe, 0, 0xfe, 254].join(), 'write: colours stop at FE, brightness 100, 254 s');
ok(L.writeFrame(1, 1, [10, 20, 30], 50, 5).slice(0, 2).join() === [0xe3, 0xd1].join() && L.releaseFrame(1, 4).join() === [0xe3, 0xd1, 4, 0, 0, 0, 0, 0, 0].join(), 'bus 2 write; give back');
ok(L.sample().length === 19, 'the picture\'s G20 before the car answers');

// scenes
const look = (kind, extra) => Object.assign({ kind, upper: { rgb: [255, 0, 0], bright: 80 }, lower: { rgb: [0, 0, 255], bright: 40 }, speed: 2 }, extra);
const up = { part: 'upper', y: 0.2 }, low = { part: 'lower', y: 0.8 };
ok(S.lightAt(look('solid'), up, 0).rgb.join() === '255,0,0' && S.lightAt(look('solid'), low, 0).bright === 40, 'solid: upper and lower colours');
const roof = L.parseStatus(1, reply([0xe3, 0xd1], [0x01, 0x6f, null, 0x70, 0x35]), '0F28B0');
ok(roof.map((l) => l.nad).join() === '1,2,4,5' && roof.map((l) => S.lightAt(look('solid'), l, 0).bright).join() === '40,80,80,80',
    'both roof hubs use the upper colour and keep their bus positions alongside a footwell and a glass panel');
ok(roof[1].x < 0.5 && roof[2].x > 0.5 && roof[1].y2 > roof[1].y, 'roof strips on the driver and passenger sides');
const br = [0, 1000, 2000].map((t) => S.lightAt(look('breathing'), up, t).bright);
ok(br[0] < 15 && br[2] === 80 && br[1] > br[0] && br[1] < br[2], 'breathing: dim to bright (' + br + ')');
ok(S.lightAt(look('rainbow'), up, 0).rgb.join() !== S.lightAt(look('rainbow'), up, 4000).rgb.join(), 'rainbow moves on');
ok(S.lightAt(look('fade'), up, 0).rgb.join() === '255,0,0' && S.lightAt(look('fade'), up, 4000).rgb.join() === '0,0,255', 'fade: upper colour to lower');
ok(S.lightAt(look('wave'), { part: 'upper', y: 0 }, 0).rgb.join() !== S.lightAt(look('wave'), { part: 'upper', y: 0.25 }, 0).rgb.join(), 'wave: front and rear differ');
ok(S.lightAt(look('welcome'), { part: 'upper', y: 0.9 }, 100).bright === 0 && S.lightAt(look('welcome'), { part: 'upper', y: 0.9 }, 2600).bright === 80, 'welcome: the rear comes on last');
ok(S.lightAt(look('pulse'), low, 1000).rgb.join() === '255,0,0' && S.lightAt(look('pulse'), low, 1600).rgb.join() === '0,0,255', 'pulse: red for 1.5 s, then the colour');
ok(S.lightAt(look('wave'), { part: 'upper', y: 0, bus: 0 }, 300).rgb.join() === S.lightAt(look('wave'), { part: 'lower', y: 0.8, bus: 0 }, 300).rgb.join()
    && S.lightAt(look('wave'), { part: 'upper', y: 0, bus: 0 }, 300).rgb.join() !== S.lightAt(look('wave'), { part: 'upper', y: 0, bus: 1 }, 300).rgb.join(),
    'wave on the car: one colour a bus, the buses apart');
ok(S.moves(look('wave')) && !S.moves(look('solid')) && S.lasts(look('welcome')) > 0 && S.lasts(look('wave')) === 0, 'moving and once-only scenes');
ok(Math.round(S.hueOf([0, 0, 255])) === 240 && S.hsv(120, 1, 1).join() === '0,255,0', 'hue');

(async () => {
    const inventory = [], requests = [];
    let lin1 = false;
    const bcp = new Lights({ log: { info: (m) => inventory.push(m), warn() {} }, diag: {
        physical: async (target, sid, did) => {
            requests.push([sid, ...did]);
            if (did[0] === 0xf1) return [0x62, ...did, 0x0f, 0x28, 0xb0];
            if (did[1] === 0xd3) return [0x62, ...did, 1, 0x05, 255, 255, 0, 0x6f].concat(Array(46).fill(255));
            if (did[1] === 0xd4) return [0x62, ...did, 1, 0x70];
            if (did[0] === 0xda && !lin1) return null;
            return reply(did, [0x05]);
        },
    } });
    await bcp.find();
    ok(inventory.some((m) => /LIN 2 status NAD=location.*1=5/.test(m)) && !requests.some((r) => r[2] === 0xd3),
        'a silent first bus does not suppress status on the second or trigger configuration reads on the first');
    lin1 = true;
    await bcp.find();
    await bcp.find();
    ok(requests.every((r) => r[0] === 0x22) && requests.filter((r) => r[2] === 0xd3 || r[2] === 0xd4).length === 2, 'BCP inventory: read once per bus');
    ok(inventory.some((m) => m.endsWith('1=5/1 3=6f/0')) && inventory.some((m) => /LIN 2 configuration: unexpected/.test(m)),
        'BCP inventory: sparse slots keep their numbers, discard a truncated reply');
    ok(bcp.lights.length === 2 && bcp.lights.every((l) => l.loc === 5), 'configuration-only hubs never become writable lights');
    bcp.stop();
    // a body controller (as the car's, BDC_G05): remembers each light's colour, NAD 0 colours every light of its bus,
    // reads report what the lights show; drop: the next write to that NAD is answered but not taken (as the car does)
    const BUS = [[0x0f, 0x0c], [0x15, 0x01, 0x05, 0x13]];
    const lit = BUS.map((b) => b.map(() => [0, 0, 0]));
    const writes = [];
    let refuse = false, drop = null, asleep = false, reads = 0;
    const diag = {
        physical: async (target, sid, data) => {
            await sleep(2);
            if (target !== L.BDC) return null;
            const bus = data[0] === 0xda ? 0 : 1;
            if (sid === 0x22 && asleep) return null;
            if (sid === 0x22) {
                reads++;
                const b = [0x62].concat(data);
                for (let i = 0; i < 26; i++) b.push.apply(b, BUS[bus][i] ? [BUS[bus][i], lit[bus][i][2], lit[bus][i][1], lit[bus][i][0], 100, 0, 0, 0, 0, 0] : [0xff, 0xff, 0xff, 0xff, 0x7f, 3, 7, 7, 7, 7]);
                return b.concat([2]);
            }
            writes.push(data.slice());
            if (refuse) return [0x7f, 0x2e, 0x22];
            const nad = data[2], rgb = data[3] ? data.slice(5, 8) : [0, 0, 0];
            if (drop !== null && drop.bus === bus && drop.nad === nad) drop = null;
            else if (nad === 0) lit[bus].forEach((x, i) => { lit[bus][i] = rgb; });
            else if (lit[bus][nad - 1]) lit[bus][nad - 1] = rgb;
            return [0x6e, data[0], data[1]];
        },
    };
    // a body module that answers "busy, ask again" (7F 22 21) to the first reads, as a G21's did (#197): asked again
    let busyLeft = 3;
    const busyDiag = { physical: (target, sid, data) => (sid === 0x22 && busyLeft-- > 0 ? Promise.resolve([0x7f, 0x22, 0x21]) : diag.physical(target, sid, data)) };
    const waited = [];
    const patient = new Lights({ diag: busyDiag, log, checkMs: 40, sleep: (ms) => { waited.push(ms); return Promise.resolve(); } });
    ok((await patient.find()).length === 6 && waited.join() === '400,800,1200', 'find: a busy body module asked again, later each time');
    patient.stop();
    const lights = new Lights({ diag, log, checkMs: 40 });
    const found = await lights.find();
    ok(found.length === 6 && lights.state === 'car', 'find: both buses, nothing written yet');
    ok(writes.length === 0, 'nothing written before a colour is picked');

    // the lights known from an earlier start: the colour out before any read, the same lights kept by find()
    const fresh = new Lights({ diag, log, checkMs: 40, known: JSON.parse(JSON.stringify(found)) });
    ok(fresh.lights.length === 6 && fresh.state === 'car', 'known lights: there before a read');
    fresh.show(look('solid', { upper: { rgb: [0, 0, 255], bright: 80 }, lower: { rgb: [0, 0, 255], bright: 80 } }));
    await sleep(20);
    ok(writes.length >= 1 && writes[0][0] === 0xda && writes[0][2] === 0, 'known lights: the first write right away, NAD 0');
    let saved = null;
    fresh.on('found', (l) => { saved = l; });
    const before = fresh.lights[0];
    await fresh.find();
    ok(saved && saved.length === 6 && fresh.lights[0] === before, 'find(): the lights said (to keep), the known ones the same');
    // a bus whose read the transport refuses this time keeps the lights known on it (#169: the passenger side was lost)
    const flaky = { physical: (t, sid, data) => (sid === 0x22 && data[0] === 0xda ? Promise.reject(new Error('transport refused: APP_REQUEST_TEMPORARILY_NOT_ACCEPTED')) : diag.physical(t, sid, data)) };
    const keepy = new Lights({ diag: flaky, log, known: JSON.parse(JSON.stringify(found)) });
    let said = null;
    keepy.on('found', (l) => { said = l; });
    const kept = await keepy.find();
    ok(kept.length === 6 && kept.filter((l) => l.bus === 0).length === 2 && said && said.length === 6, 'find: a bus refused this time keeps its known lights');
    keepy.stop();
    // every bus silent: the body module asked once (22 F186) whether it answers at all, the reply logged
    const said2 = [], probes = [];
    const deaf = { physical: (t, sid, data) => { if (sid === 0x22 && data[0] === 0xf1) { probes.push(data.slice()); return Promise.resolve([0x62, 0xf1, 0x86, 0x01]); } return Promise.resolve(null); } };
    const lonely = new Lights({ diag: deaf, log: { info: (m) => said2.push(m), warn: (m) => said2.push(m) } });
    await lonely.find(); await lonely.find();
    ok(probes.map(p => p[1]).join() === '134,80' && said2.some((m) => /body module itself: answers \(62 f1 86 1\)/.test(m)), 'every bus silent: the body module asked once if it answers at all');
    lonely.stop();
    // #197: a G05 whose BDC answers only at its gateway address (0x10, ZGW_SP18) and the head unit refuses 0x40: the
    // units scan, then the light read at 0x10, which answers; the lights then read and written there
    const said3 = [], to10 = [];
    const gw = {
        physical: async (t, sid, data) => {
            if (t === L.BDC) throw new Error('transport refused: APP_REQUEST_TEMPORARILY_NOT_ACCEPTED');
            if (t !== 0x10) return null;
            to10.push([sid].concat(data));
            if (sid === 0x22 && data[0] === 0xda) return reply([0xda, 0x5f], [0x0f, 0x0c]);
            if (sid === 0x22 && data[0] === 0xe3) return reply([0xe3, 0xd1], [0x15, 0x01]);
            if (sid === 0x2e) return [0x6e, data[0], data[1]];
            return null;
        },
        functional: async () => new Map([[0x10, [0x62, 0xf1, 0x50, 0x0f, 0x25, 0xf0]], [0x12, [0x62, 0xf1, 0x50, 0x0f, 0x26, 0xb4]]]),
    };
    const g05 = new Lights({ diag: gw, log: { info: (m) => said3.push(m), warn: (m) => said3.push(m) } });
    let cache;
    g05.on('found', (rows) => { cache = JSON.parse(JSON.stringify(rows)); });
    const got = await g05.find();
    ok(g05.bdc === 0x10 && got.length === 4, 'body module only at 0x10: its lights found there (' + got.length + ')');
    ok(said3.some((m) => /units answering: 10:0F25F0 12:0F26B4/.test(m)) && said3.some((m) => /answer at 10: using it/.test(m)), 'the units and the address logged');
    g05.show(look('solid', { upper: { rgb: [0, 255, 0], bright: 80 }, lower: { rgb: [0, 255, 0], bright: 80 } }));
    await sleep(300);
    ok(to10.some((r) => r[0] === 0x2e), 'colours written to 0x10');
    g05.stop();
    const restarted = new Lights({ diag: gw, log, known: cache });
    ok(restarted.bdc === 0x10, 'cached lights use their controller from the first frame');
    restarted.stop();
    const wrong = new Lights({ diag: gw, log, known: cache.map((l) => Object.assign({}, l, { bdc: 0x12 })) });
    ok(wrong.bdc === L.BDC, 'a saved address cannot redirect writes to an arbitrary unit');
    wrong.stop();
    let scans = 0;
    const outage = { physical: async () => { throw new Error('transport refused: APP_REQUEST_TEMPORARILY_NOT_ACCEPTED'); },
        functional: async () => { scans++; return new Map(); } };
    for (const force of [false, true]) {
        const old = new Lights({ diag: outage, log, known: found });
        await old.find();
        ok(old.readFail && old.lights.length === 6, 'unreachable while starting: keep the old list');
        if (!force) {
            await old.find();
            ok(scans === 1, 'automatic retries do not repeat the scan of every unit');
        }
        old.diag = gw;
        await old.find({ force });
        ok(old.bdc === 0x10 && !old.readFail && old.lights.length === 4, 'retry after a busy start (force=' + force + ')');
        old.stop();
    }
    const moved = new Lights({ log, known: cache, diag: { physical: async (target, sid, data) =>
        target === 0x10 && data[0] === 0xf1 ? [0x62, 0xf1, 0x86, 1] : diag.physical(target, sid, data) } });
    await moved.find({ force: true });
    ok(moved.bdc === L.BDC && moved.lights.length === 6, 'a stale gateway address can return to the regular controller');
    moved.stop();
    const second = new Lights({ log, diag: { functional: gw.functional, physical: async (target, sid, data) =>
        data[0] === 0xda ? null : gw.physical(target, sid, data) } });
    await second.find();
    ok(second.bdc === 0x10 && second.lights.length === 2, 'a gateway listing lights only on LIN 2 is discovered');
    second.stop();
    // #197 blind: a G21's body module answers the light reads "busy" for the whole drive but takes writes: one light per
    // bus (NAD 0), any colour on all of them; not read again, "Look again" (force) reads
    const busyCar = (o) => {
        const c = { reads: 0, writes: [], readsWork: false };
        c.diag = {
            physical: async (t, sid, data) => {
                if (t !== L.BDC) return null;
                if (sid === 0x22 && data[0] === 0xf1) return [0x62, 0xf1, 0x86, 0x01];
                if (sid === 0x22) { c.reads++; return c.readsWork ? reply(data, data[0] === 0xda ? [0x0f, 0x0c] : [0x15]) : (o && o.empty ? reply(data, []) : [0x7f, 0x22, 0x21]); }
                c.writes.push(data.slice());
                return o && o.noWrites ? null : [0x6e, data[0], data[1]];
            },
        };
        return c;
    };
    const fastSleep = () => Promise.resolve();
    const bc1 = busyCar(), saidB = [];
    const blind = new Lights({ diag: bc1.diag, sleep: fastSleep, log: { info: (m) => saidB.push(m), warn: (m) => saidB.push(m) } });
    let foundB = null; blind.on('found', (l) => { foundB = l; });
    await blind.find();
    ok(!bc1.writes.length && !blind.blind, 'silent or busy reads without a scene never test writes');
    const green = look('solid', { upper: { rgb: [0, 255, 0], bright: 80 } });
    blind.show(green);
    const gotB = await blind.find();
    const blindKnown = foundB;
    ok(blind.blind && gotB.length === 2 && gotB.every((l) => l.nad === 0 && l.blind) && foundB && foundB.length === 2, 'reads busy, writes taken: one light per bus (NAD 0)');
    ok(bc1.writes.length >= 2 && bc1.writes.slice(0, 2).every((w) => w[2] === 0 && w[3] === 0) && saidB.some((m) => /takes writes but not the light reads/.test(m)), 'the write test is a give-back (NAD 0 off), logged');
    await sleep(300);
    ok(bc1.writes.some((w) => w[0] === 0xda && w[2] === 0 && w[3] === 1 && w[5] === 0 && w[6] === 254) && bc1.writes.some((w) => w[0] === 0xe3 && w[2] === 0 && w[3] === 1), 'a colour goes to every light of both buses (NAD 0)');
    const readsB = bc1.reads;
    await blind.find();
    ok(bc1.reads === readsB, 'blind: not read again');
    bc1.readsWork = true;
    const full = await blind.find({ force: true });
    ok(!blind.blind && full.length === 3 && full.every((l) => l.nad > 0), '"Look again" reads: the lights answering now replace the blind ones');
    blind.stop();
    for (const options of [{ writeFirst: true }, { known: blindKnown }, {}]) {
        const writes = [];
        const sp = new Lights(Object.assign({ log, diag: { physical: async (target, sid, data) => {
            if (sid !== 0x22) { writes.push([target, data[3]]); return [0x6e]; }
            if (target === 0x40) return data[0] === 0xf1 ? [0x62, 0xf1, 0x86, 1] : null;
            if (data[0] === 0xf1) return [0x62, 0xf1, 0x50, 15, 40, 176];
            if (data[1] === 0x5f || data[1] === 0xd1) return reply(data, [5, 6]);
            return null;
        } } }, options));
        await sp.find();
        ok(sp.lights.length === 4 && !sp.lights.some(l => /roof/i.test(l.name)) && !sp.blind && sp.bdc === 16 && !writes.length, 'BCP inventory bypasses blind probes and a session reply at 40');
        sp.block(true);
        sp.show(green);
        ok(!writes.length, 'native light off: no colour');
        sp.block(false);
        await until(() => writes.length >= 2);
        sp.block(true);
        await until(() => writes.length >= 4);
        ok(writes.map(x => x.join('/')).join() === '16/1,16/1,16/0,16/0', 'native ON, then OFF: colour and release at BCP only');
        sp.stop();
    }
    // known blind lights at a start: used at once, not read
    const bc2 = busyCar();
    const known = new Lights({ diag: bc2.diag, log, known: blindKnown });
    await known.find();
    ok(known.blind && bc2.reads === 0 && known.lights.length === 2, 'blind lights from an earlier start: used, not read');
    known.stop();
    // writeFirst (reads failed before): the write test first, no read at all
    const bc3 = busyCar();
    const wf = new Lights({ diag: bc3.diag, log, writeFirst: true });
    await wf.find();
    ok(!bc3.reads && !bc3.writes.length && wf.state === 'none', 'write first without a scene: no LIN read or write probe');
    wf.show(green);
    await wf.find();
    ok(wf.blind && bc3.reads === 0, 'write first: blind without a single read');
    wf.stop();
    const bc4 = busyCar({ noWrites: true });
    const wf2 = new Lights({ diag: bc4.diag, log, writeFirst: true });
    wf2.show(green);
    const got4 = await wf2.find();
    ok(!got4.length && bc4.reads === 0 && wf2.readFail && wf2.state === 'none', 'write first, writes not taken: no read either (the module asleep or hung)');
    wf2.stop();
    // a reply without lights (a car without them) is not what blind mode is for
    const bc5 = busyCar({ empty: true });
    const em = new Lights({ diag: bc5.diag, sleep: fastSleep, log });
    await em.find();
    ok(!em.blind && !em.readFail && bc5.writes.length === 0, 'a reply without lights: no write test, not counted');
    em.stop();
    // the write taken only at the BDC's gateway address (0x10): the lights written there
    const bw = [];
    const gwOnly = new Lights({ diag: { physical: async (t, sid, data) => {
        if (sid === 0x22) return t === L.BDC ? [0x7f, 0x22, 0x21] : null;
        if (t !== 0x10) return null;
        bw.push(data.slice()); return [0x6e, data[0], data[1]];
    } }, sleep: fastSleep, log });
    gwOnly.show(look('solid', { upper: { rgb: [0, 0, 255], bright: 80 } }));
    await gwOnly.find();
    await sleep(300);
    ok(gwOnly.blind && gwOnly.bdc === 0x10 && bw.some((w) => w[3] === 1), 'writes taken only at 0x10: blind there, the colour written to 0x10');
    gwOnly.stop();
    // the body module's index read once when it answers with lights: BDC_G11's names used
    const g11log = [];
    const g30 = new Lights({ diag: { physical: async (t, sid, data) => {
        if (t !== L.BDC || sid !== 0x22) return sid === 0x2e ? [0x6e, data[0], data[1]] : null;
        if (data[0] === 0xf1 && data[1] === 0x50) return [0x62, 0xf1, 0x50, 0x0f, 0x20, 0x50];
        return data[0] === 0xda ? reply(data, [0x0a, 0x18, 0x05]) : [0x7f, 0x22, 0x31];
    } }, sleep: fastSleep, log: { info: (m) => g11log.push(m), warn: (m) => g11log.push(m) } });
    const got30 = await g30.find();
    ok(g30.kind === '0F2050' && got30.filter((l) => l.part === 'lower').length === 2 && g11log.some((m) => /BDC_G11/.test(m)) && g11log.some((m) => /3 found: .*Dash bottom passenger \(lower\)/.test(m)), 'G30: BDC_G11 read, its lower strips lower, logged');
    g30.stop();
    // and one where no address answers with lights: the probe once, nothing moved
    const said4 = [];
    const none = new Lights({ diag: { physical: async () => null, functional: async () => new Map([[0x10, [0x62, 0xf1, 0x50, 0x0f, 0x25, 0xf0]]]) }, log: { info: (m) => said4.push(m), warn: (m) => said4.push(m) } });
    await none.find(); await none.find();
    ok(none.bdc === L.BDC && said4.filter((m) => /units answering/.test(m)).length === 1 && said4.some((m) => /light read at 10: no answer/.test(m)), 'no lights anywhere: 0x40 kept, asked once');
    none.stop();
    fresh.stop();
    await sleep(100);
    writes.length = 0; lit.forEach((b) => b.forEach((x, i) => { b[i] = [0, 0, 0]; }));
    ok(!new Lights({ diag, log, known: [{ bus: 9 }] }).lights.length, 'known lights that are not lights: none');

    reads = 0;
    lights.show(look('solid', { lower: { rgb: [255, 0, 0], bright: 80 } }));
    await sleep(100);
    ok(writes.length === 4 && writes.every((w) => w[2] === 0) && lights.state === 'ours', 'one colour on every light: one write a bus, NAD 0, sent once more (' + writes.length + ')');
    ok(lit[0].concat(lit[1]).every((c) => c.join() === '254,0,0'), 'every light red');

    writes.length = 0;
    lights.show(look('solid'));
    await sleep(100);
    const fw = writes.find((w) => w[0] === 0xe3 && w[2] === 2);
    ok(writes.length === 4 && writes.every((w) => w[2] !== 0), 'from all red to lower blue: only the two lower lights written (and once more), the red ones left as they are (' + writes.map((w) => w[2]).join() + ')');
    ok(fw && fw[4] === 40 && fw[7] === 0xfe && fw[8] === 60, 'the footwell (lower): blue at 40 %, held 60 s');
    ok(lit[1][1].join() === '0,0,254' && lit[1][0].join() === '254,0,0', 'the footwell blue, the dash red');
    await sleep(300);
    ok(writes.length === 4 && reads === 0, 'a still colour: sent once more, nothing more until the renewal, no read-back');

    // the body controller drops a write (answered 6E, not taken): sent once more, it takes it
    writes.length = 0; drop = { bus: 1, nad: 0 };
    lights.show(look('solid', { upper: { rgb: [0, 255, 0], bright: 80 }, lower: { rgb: [0, 255, 0], bright: 80 } }));
    await sleep(400);
    ok(lit[1].every((c) => c.join() === '0,254,0') && writes.length === 4, 'a dropped write: taken when sent once more (' + writes.length + ')');

    writes.length = 0;
    lights.show(look('breathing', { speed: 3, lower: { rgb: [255, 0, 0], bright: 80 } }));
    await sleep(600);
    ok(writes.length > 10 && writes.every((w) => w[8] === 5) && writes.every((w) => w[2] === 0), 'moving, one colour: written over and over, held 5 s, one write a bus (NAD 0) (' + writes.length + ')');
    writes.length = 0;
    lights.show(look('breathing', { speed: 3 }));
    await sleep(600);
    // (from the second write: the one under way at the switch may land first)
    ok(writes.length > 10 && writes.slice(1).every((w) => w[8] === 5 && w[2] !== 0), 'moving, two colours: a write a light, never NAD 0 over both colours (' + writes.length + ')');
    ok(writes.every((w) => w.slice(5, 8).some((x) => x !== 0xff)), 'keepColour off (the default): no write with the colour bytes FF');
    writes.length = 0;
    lights.show(look('rainbow'));
    await sleep(60);
    // (from the rainbow's first write: the breathing's write under way at the switch may land first)
    const rw = writes.slice(Math.max(0, writes.findIndex((w) => w[2] === 0)));
    ok(rw.length >= 2 && rw.slice(0, 2).every((w) => w[2] === 0 && w.slice(5, 8).join() === rw[0].slice(5, 8).join()), 'rainbow: the whole car one colour, 2 writes a frame');
    writes.length = 0;
    lights.show(look('wave'));
    await sleep(100);
    ok(writes.length >= 2 && writes.every((w) => w[2] === 0) && writes[0].slice(5, 8).join() !== writes[1].slice(5, 8).join(),
        'a colour wave: a colour a bus, one write each (NAD 0), the two buses apart');

    writes.length = 0;
    lights.carColour();
    await sleep(300);
    const offs = writes.filter((w) => w[3] === 0 && w[8] === 0);
    ok(offs.length === 4 && offs.every((w) => w[2] === 0) && lights.state === 'car', 'original colour: every light given back, one write a bus, once more (' + writes.map((w) => w[2] + '/' + w[3]).join() + ')');
    ok(lit[0].concat(lit[1]).every((c) => c.join() === '0,0,0'), 'every light given back');

    writes.length = 0;
    lights.flash([0, 255, 0], 200);
    await sleep(120);
    ok(writes.length >= 2 && writes.slice(0, 2).every((w) => w[2] === 0 && w[5] === 0 && w[6] === 0xfe), 'flash: green on every light, one write a bus');
    await sleep(500);
    ok(lit[0].concat(lit[1]).every((c) => c.join() === '0,0,0'), 'after the flash with the car\'s colour on: given back');

    // an overlay with the car's own colour on: only the lights it picks are written, the rest keep the car's colour
    writes.length = 0;
    lights.overlay('doors', (l) => l.name === 'Driver front door line', () => ({ rgb: [255, 0, 0], bright: 100 }));
    await until(() => lit[1][2].join() === '254,0,0');
    ok(writes.length >= 1 && writes.every((w) => w[0] === 0xe3 && w[2] === 3) && lit[1][2].join() === '254,0,0' && lit[1][0].join() === '0,0,0',
        'an open door: its light red alone, no write to the whole bus (' + writes.map((w) => w[2]).join() + ')');
    writes.length = 0;
    lights.overlay('turn', (l) => /^Passenger/.test(l.name), (t) => ({ rgb: [0, 230, 60], bright: 50 }));
    await until(() => lit[0].every((c) => c.join() === '0,230,60'));
    ok(writes.some((w) => w[0] === 0xda && w[2] === 0) && lit[0].every((c) => c.join() === '0,230,60') && lit[1][2].join() === '254,0,0',
        'a turn signal\'s glow over that side (a bus all of it: one write), the door still red');
    // a blink: on one frame, off the next
    writes.length = 0;
    lights.overlay('turn', (l) => l.name === 'Driver front door line', (t, on) => (on ? { rgb: [0, 230, 60], bright: 100 } : { rgb: [0, 0, 0], bright: 0 }));
    await until(() => writes.filter((w) => w[0] === 0xe3 && w[2] === 3).length >= 4);
    const nad3 = writes.filter((w) => w[0] === 0xe3 && w[2] === 3).map((w) => w[4]);
    ok(nad3.length >= 4 && nad3.every((b, i) => i === 0 || b !== nad3[i - 1]), 'a blink: fully on, then dark, write after write (' + nad3.join() + ')');
    lights.overlay('doors', null); lights.overlay('turn', null);
    await until(() => lit[0].concat(lit[1]).every((c) => c.join() === '0,0,0'));
    ok(lit[0].concat(lit[1]).every((c) => c.join() === '0,0,0'), 'both taken off with the car\'s colour on: given back');

    refuse = true; writes.length = 0;
    lights.show(look('solid', { upper: { rgb: [1, 2, 3], bright: 50 } }));
    await until(() => writes.length >= 4 && /refused/.test(lights.error || ''));
    await sleep(300);                       // (and no fifth write after the pause)
    ok(writes.length === 4 && /refused/.test(lights.error), 'refused writes: paused after 4 (' + writes.length + ', ' + lights.error + ')');
    // giving back to a body module that no longer answers (the car going to sleep): each bus tried 3 times, then left
    refuse = false; lights._pauseTill = 0;
    lights.show(look('solid', { upper: { rgb: [9, 9, 9], bright: 50 } }));
    await sleep(150);
    refuse = true; asleep = true; writes.length = 0;
    lights.carColour();
    await sleep(12500);
    // (a busy machine runs the timers late: wait until the writes have stopped, at most 8 s more, before counting)
    for (let n = -1, i = 0; n !== writes.length && i < 16; i++) { n = writes.length; await sleep(500); }
    const gb = writes.filter((w) => w[3] === 0);
    ok(gb.length <= 6 && gb.length >= 2, 'a give-back not taken: at most 3 tries a bus, then nothing more (' + gb.length + ')');
    writes.length = 0; await sleep(1500);
    ok(writes.length === 0, 'and nothing after (' + writes.length + ')');
    refuse = false; asleep = false;
    // carOwn (the car's own open-door warning on a door's lights): given back at once, no colour of ours meanwhile
    lights.show(look('solid', { upper: { rgb: [0, 0, 255], bright: 80 }, lower: { rgb: [0, 0, 255], bright: 80 } }));
    await sleep(150);
    const door = lights.lights.find((l) => l.bus === 0 && l.nad === 2);
    writes.length = 0;
    lights.carOwn('carDoor', (l) => l === door);
    await sleep(150);
    const gaveBack = writes.filter((w) => w[0] === 0xda && w[2] === door.nad && w[3] === 0), coloured = writes.filter((w) => w[0] === 0xda && (w[2] === door.nad || w[2] === 0) && w[3] === 1);
    ok(door && gaveBack.length >= 1 && !coloured.length && lights.at(door) === null, 'carOwn: the light given back at once, no colour of ours on it');
    writes.length = 0;
    lights.carOwn('carDoor', null);
    await sleep(150);
    ok(writes.some((w) => w[0] === 0xda && (w[2] === door.nad || w[2] === 0) && w[3] === 1), 'carOwn off: our colour on it again');
    lights.stop();

    // the body module silent while driving (#360): the log says the speed and who still answers, once in a while, by reads only
    {
        const said = [], asked = []; let quiet = true, kmh = 47.6;
        const q = new Lights({ known: [{ bus: 0, nad: 1, loc: 0x0f, name: 'Passenger front door line' }], log: { info: (m) => said.push(m), warn: (m) => said.push(m) }, speed: () => kmh,
            diag: { physical: async (at, sid, d) => { await sleep(2); if (sid === 0x22) asked.push(at); if (at === 0x12) return [0x62].concat(d, [1, 2, 3]); if (at === 0x10) return [0x7f, 0x22, 0x22]; return quiet ? null : [sid + 0x40].concat(d.slice(0, 2)); } } });
        q.show(look('solid', { upper: { rgb: [1, 2, 3], bright: 50 } }));
        const line = () => said.find((m) => /^lights: silent/.test(m)) || '';
        await until(() => !!line());
        ok(/since 48 km\/h, now 48 km\/h: body module 40 no answer, gateway 10 refuses \(22\), engine unit 12 answers/.test(line()), 'silent: the speed and who answers (' + line() + ')');
        ok(asked.join() === [0x40, 0x10, 0x12].join(), 'silent: one read each');
        q._pauseTill = 0; q._kick(); await until(() => said.filter((m) => /pausing/.test(m)).length >= 2); await sleep(50);
        ok(asked.length === 3, 'silent again at once: not asked again within a minute');
        quiet = false; kmh = 0; q._pauseTill = 0; q._kick();
        await until(() => said.some((m) => /answered again/.test(m)));
        ok(said.filter((m) => /answered again after \d+ s, at 0 km\/h/.test(m)).length === 1, 'answering again: said once, with the speed');
        q.stop();
    }

    // a car that takes no writes while it moves but answers reads (#360, an XM): learned, then colours held as long as a write can
    {
        const holds = [], said = []; let kmh = 0, learned = 0, tried = 0;
        const q = new Lights({ known: [{ bus: 0, nad: 1, loc: 0x0f, name: 'Passenger front door line' }], log: { info: (m) => said.push(m), warn: () => {} }, speed: () => kmh,
            diag: { physical: async (at, sid, d) => { await sleep(1); if (sid === 0x22) return [0x62].concat(d, [1, 2, 3]); tried++; if (kmh > 5) return null; holds.push(d[8]); return [sid + 0x40].concat(d.slice(0, 2)); } } });
        q.on('quietDriving', () => learned++);
        q.show(look('solid', { upper: { rgb: [1, 2, 3], bright: 50 } }));
        await until(() => holds.length >= 1);
        ok(holds[0] === 60 && !q.quietDriving, 'a colour is held 60 s to start with');
        kmh = 30; q.show(look('solid', { lower: { rgb: [9, 9, 9], bright: 50 } }));
        await until(() => learned === 1, 9000);
        ok(q.quietDriving && learned === 1 && said.some((m) => /takes no light writes while driving/.test(m)), 'no write answered at speed, reads answered: learned');
        await sleep(100); const n = holds.length, t0 = Date.now(), was = tried;
        await sleep(700);
        ok(tried === was, 'still driving: the pause is kept');
        kmh = 0;
        await until(() => holds.length > n, 6000);
        ok(holds[n] === 254 && Date.now() - t0 < 3000, 'standing again: written at once, held 254 s (' + holds[n] + ')');
        // the next drive: nothing sent at all while it moves, the colour written anew as soon as it nearly stands (#360)
        await sleep(1500); kmh = 23; await sleep(700); const at = tried, had = holds.length;
        q.show(look('solid', { upper: { rgb: [7, 7, 7], bright: 50 } })); await sleep(700);
        ok(tried === at && /when the car stops/.test(q.error || ''), 'moving: nothing sent, and it says so (' + q.error + ')');
        kmh = 3; await until(() => holds.length > had, 3000);
        ok(holds[had] === 254 && q.error === null, 'nearly standing: written, held 254 s');
        await sleep(1200); kmh = 40; await sleep(700); const g = holds.length; q.carColour(); await sleep(700);
        ok(holds.length === g, 'given back while moving: waits too');
        kmh = 0; await until(() => holds.length > g, 3000);
        ok(holds.length > g && !q.scene, 'given back at the stop');
        q.show(look('solid', { upper: { rgb: [1, 2, 3], bright: 50 } })); await sleep(100);
        q.overlay('turn', () => true, (t, on) => ({ rgb: on ? [0, 230, 60] : [0, 0, 0], bright: 100 }));
        const m = holds.length; await until(() => holds.length > m + 1);
        ok(holds[holds.length - 1] === 5, 'a turn signal\'s glow: still 5 s');
        q.stop();
        const w = new Lights({ known: [], log: { info: () => {}, warn: () => {} }, diag: {}, quietDriving: true });
        ok(w.quietDriving === true, 'remembered'); w.stop();
    }

    // control: the driver's look, driving modes, favourites
    const values = { follow: true, keep: true, welcome: false, sportPulse: true, nightDim: true, flashAlerts: true }, fns = [];
    const settings = { get: (k) => values[k], set: (k, v) => { values[k] = v; fns.forEach((f) => f(k, v)); }, onChange: (f) => fns.push(f) };
    const shows = [];
    const fake = { scene: null, overs: {}, show(s) { this.scene = s; shows.push(s); }, carColour() { this.scene = null; shows.push(null); }, dim(f) { this.f = f; }, flash(rgb, ms) { this.flashed = [rgb, ms]; },
        overlay(k, test, at) { if (test) this.overs[k] = { test, at }; else delete this.overs[k]; },
        // (owns: the doors' carOwn as before; ownsBy: every key's, the footwell's among them)
        carOwn(k, test) { this.ownsBy = this.ownsBy || {}; if (test) this.ownsBy[k] = test; else delete this.ownsBy[k]; if (k === 'carDoor') { if (test) this.owns = test; else delete this.owns; } } };
    const amb = new EventEmitter(); amb._m = 'comfort'; amb.mode = () => amb._m;
    const c = new Control({ settings, lights: fake, ambient: amb, log });
    c.start();
    ok(shows.length === 1 && shows[0] === null, 'start: nothing picked, the car\'s colour');
    c.setLook({ upper: { rgb: [0, 255, 0], bright: 70 } });
    ok(values.on === true && fake.scene.upper.rgb.join() === '0,255,0' && fake.scene.lower.rgb.join() === DEFAULT_LOOK.lower.rgb.join(), 'a colour picked: on, the rest of the look kept');
    c.setModeLook('sport', look('breathing'));
    amb._m = 'sport'; amb.emit('change');
    ok(fake.scene.kind === 'pulse' && fake.scene.then.kind === 'breathing', 'Sport picked: the pulse, then Sport\'s look');
    amb._m = 'comfort'; amb.emit('change');
    ok(fake.scene.kind === 'solid' && fake.scene.upper.rgb.join() === '0,255,0', 'Comfort (Leave as is): the driver\'s look back');
    settings.set('follow', false); c.apply();
    amb._m = 'sport'; amb.emit('change');
    ok(fake.scene.upper.rgb.join() === '0,255,0' && fake.scene.kind !== 'breathing', 'not following: the driver\'s look in Sport too');
    settings.set('follow', true);
    c.carColour();
    amb._m = 'comfort'; amb.emit('change');
    ok(fake.scene === null, 'car colour back, Comfort Leave as is: the car\'s colour');
    c.setLook({ upper: { rgb: [0, 255, 0], bright: 70 } });
    // Sport's kinds (#335): Sport Plus with no look of its own shows Sport's; with one, its own
    {
        values.sportPulse = false;
        c.setModeLook('sport', look('breathing'));
        amb._m = 'sport'; amb.variant = () => 'sportPlus'; amb.emit('change');
        ok(fake.scene && fake.scene.kind === 'breathing', 'Sport Plus, nothing of its own: Sport\'s look');
        c.setModeLook('sportPlus', look('rainbow'));
        ok(fake.scene && fake.scene.kind === 'rainbow', 'Sport Plus with a look of its own: that one');
        c.setModeLook('sportPlus', 'original');
        ok(fake.scene === null, 'Sport Plus on Original colour: BMW\'s');
        c.setModeLook('sportPlus', null);
        amb.variant = () => null; amb._m = 'comfort'; amb.emit('change');
        values.sportPulse = true;
    }
    c.setModeLook('comfort', 'original');
    ok(fake.scene === null && c.modeOriginal('comfort'), 'Comfort on Original colour: BMW\'s colour, the Colour tab\'s colour on');
    c.setModeLook('comfort', null);
    ok(fake.scene && fake.scene.upper.rgb.join() === '0,255,0', 'Original colour undone: the Colour tab\'s colour back');
    c.carColour();
    c.night(true); ok(fake.f === 0.5, 'night: dimmer');
    settings.set('nightDim', false); c.night(true); ok(fake.f === 1, 'night dimming off');
    // #231: off by day, only once the car has said it's day
    settings.set('nightDim', true); settings.set('dayOff', true);
    c.night(true); ok(fake.f === 0.5, 'off by day: at night still on (dimmed)');
    c.night(false); ok(fake.f === 0, 'off by day: dark once the car says day');
    c.night(true); ok(fake.f === 0.5, 'off by day: back on at night');
    settings.set('dayOff', false); c.night(false); c.night(null); ok(fake.f === 1, 'off by day switched off: full by day');
    {
        const c2 = new Control({ settings, lights: fake, ambient: amb, log });
        settings.set('dayOff', true); c2.night(null);
        ok(fake.f === 1, 'off by day, the car not saying day or night yet: the lights stay on');
        settings.set('dayOff', false);
    }

    for (let i = 0; i < 7; i++) { c.setLook({ upper: { rgb: [i, 0, 0], bright: 50 } }); c.saveFav(); }
    ok(c.favs().length === 6 && c.favs()[0].upper.rgb[0] === 1, 'favourites: six, the oldest goes');
    c.useFav(2); ok(c.look().upper.rgb[0] === 3 && values.on, 'a favourite put on');
    c.dropFav(0); ok(c.favs().length === 5, 'a favourite deleted');

    fs.writeFileSync(process.env.MGU_AMBIENT_FLASH, JSON.stringify({ rgb: [0, 255, 0], ms: 900 }));
    await sleep(700);
    ok(fake.flashed && fake.flashed[1] === 1000, 'the flash file: a flash, at least 1 s (all the lights)');
    settings.set('flashAlerts', false); fake.flashed = null;
    await sleep(50);
    fs.writeFileSync(process.env.MGU_AMBIENT_FLASH, JSON.stringify({ rgb: [0, 255, 0], ms: 900 }));
    const t = new Date(Date.now() + 2000); fs.utimesSync(process.env.MGU_AMBIENT_FLASH, t, t);
    await sleep(700);
    ok(!fake.flashed, 'flashes off: none');
    c.stop();

    // the car locked and left: the car's own light; someone back in: the look again
    c.setLook({ kind: 'solid', upper: { rgb: [0, 0, 255], bright: 60 } });
    c.away(true);
    ok(fake.scene === null && values.on === true, 'parked, nobody in: the car\'s own light, the look kept for later');
    c.away(false);
    ok(fake.scene && fake.scene.upper.rgb.join() === '0,0,255', 'someone back in: the look again');
    // the turn signals and the doors over the look, each with its setting
    const pl = (code) => L.place(code);
    // both off until switched on (a car on Original colour gets no writes from a turn signal or a door)
    c.turn('left'); c.doors(['driver front']);
    ok(!fake.overs.turn && !fake.overs.doors, 'Turn signal glow and Open door red: off by default');
    c.turn(null); c.doors([]);
    values.turnGlow = true; values.doorRed = true;
    c.turn('left');
    ok(fake.overs.turn && fake.overs.turn.test(pl(0x05)) && fake.overs.turn.test(pl(0x19)) && !fake.overs.turn.test(pl(0x0c)) && !fake.overs.turn.test(pl(0x01)),
        'left turn signal: the driver\'s side lights (left-hand drive), not the footwells nor the other side');
    const g = [true, false].map((on) => fake.overs.turn.at(0, on));
    ok(g[0].rgb.join() === '0,230,60' && g[0].bright === 100 && g[1].bright === 0 && g[1].rgb.join() === '0,0,0', 'its blink: green fully on, then dark');
    values.drive = 'rhd'; c.turn('left');
    ok(fake.overs.turn.test(pl(0x0c)) && !fake.overs.turn.test(pl(0x05)), 'right-hand drive: left is the passenger\'s side');
    values.drive = 'lhd'; c.turn('both');
    ok(fake.overs.turn.test(pl(0x05)) && fake.overs.turn.test(pl(0x0c)), 'hazards: both sides');
    ok(!fake.overs.hazard, 'Hazard red: off by default');
    settings.set('hazardRed', true); c.signals();
    const hz = fake.overs.hazard;
    ok(hz && hz.test(pl(0x05)) && hz.test(pl(0x01)) && hz.test(pl(0x13)) && !fake.overs.turn, 'Hazard red on: every light, in place of the green glow');
    const hp = [true, false].map((on) => hz.at(0, on));
    ok(hp[0].rgb.join() === '255,0,0' && hp[0].bright === 100 && hp[1].rgb.join() === '255,0,0' && hp[1].bright > 0 && hp[1].bright < 50, 'its pulse: red bright, then dim');
    c.turn('left');
    ok(!fake.overs.hazard && fake.overs.turn && fake.overs.turn.test(pl(0x05)), 'a plain turn signal: no red, the green glow');
    c.turn('both'); c.away(true);
    ok(!fake.overs.hazard, 'the car locked and left: no red pulse');
    c.away(false);
    ok(fake.overs.hazard, 'someone back in, hazards still on: the pulse again');
    settings.set('hazardRed', false); c.signals();
    ok(!fake.overs.hazard && fake.overs.turn, 'Hazard red off: the green glow on both sides again');
    c.away(true);
    ok(!fake.overs.turn, 'the car locked and left: no glow');
    c.away(false); c.turn(null);
    ok(!fake.overs.turn, 'turn signal off: the glow off');
    settings.set('turnGlow', false); c.turn('right');
    ok(!fake.overs.turn, 'Turn signal glow off: none');
    c.doors(['passenger rear']);
    ok(fake.overs.doors && fake.overs.doors.test(pl(0x10)) && fake.overs.doors.test(pl(0x22)) && fake.overs.doors.test(pl(0x45)) && !fake.overs.doors.test(pl(0x0c))
        && fake.overs.doors.at(0, true).rgb.join() === '255,0,0' && fake.overs.doors.at(0, false).bright === 0, 'the passenger rear door open: its lights blink red, the front door\'s not');
    c.away(true);
    ok(!fake.overs.doors, 'the car locked and left with a door open: no red, so the body module can sleep');
    c.away(false);
    ok(fake.overs.doors && fake.overs.doors.test(pl(0x10)), 'someone back in, the door still open: red again');
    c.doors([]);
    ok(!fake.overs.doors, 'closed: red off');
    settings.set('doorRed', false); c.doors(['driver front']);
    ok(!fake.overs.doors, 'Open door red off: none');
    // a car with door lines (G20): only those blink, one write each a frame; a door without its own line: all its lights
    fake.lights = [0x05, 0x07, 0x08, 0x09, 0x0b, 0x21, 0x13, 0x01, 0x0c, 0x0e, 0x0f, 0x10, 0x12, 0x22, 0x04].map(pl);
    settings.set('turnGlow', true); settings.set('doorRed', true); c.turn('left');
    ok(fake.overs.turn.test(pl(0x05)) && fake.overs.turn.test(pl(0x09)) && !fake.overs.turn.test(pl(0x07)) && !fake.overs.turn.test(pl(0x0b))
        && !fake.overs.turn.test(pl(0x0c)), 'door lines on the car: the turn glow blinks the driver\'s front and rear door lines only');
    c.doors(['passenger rear']);
    ok(fake.overs.doors.test(pl(0x10)) && !fake.overs.doors.test(pl(0x12)) && !fake.overs.doors.test(pl(0x22)) && !fake.overs.doors.test(pl(0x0c)),
        'door lines on the car: an open door blinks its own line only');
    // a G26: each door line in two strips (0x62-0x65); only the first blinks, so the blink keeps its pace (#169)
    c.doors([]); fake.lights = fake.lights.concat([0x62, 0x63, 0x64, 0x65].map(pl)); c.turn(null); c.turn('left'); c.doors(['passenger front']);
    ok(fake.overs.turn.test(pl(0x05)) && fake.overs.turn.test(pl(0x09)) && !fake.overs.turn.test(pl(0x62)) && !fake.overs.turn.test(pl(0x63))
        && fake.overs.doors.test(pl(0x0c)) && !fake.overs.doors.test(pl(0x64)), 'two-strip door lines: the turn glow and an open door blink the first strip only');
    settings.set('blinkBoth', true); c.signals();
    ok(fake.overs.turn.test(pl(0x05)) && fake.overs.turn.test(pl(0x62)) && fake.overs.turn.test(pl(0x63)) && !fake.overs.turn.test(pl(0x64))
        && fake.overs.doors.test(pl(0x0c)) && fake.overs.doors.test(pl(0x64)) && !fake.overs.doors.test(pl(0x65)), 'setting blinkBoth: both strips of a door line blink (#169)');
    settings.set('blinkBoth', false); c.signals();
    ok(!fake.overs.turn.test(pl(0x62)), 'blinkBoth off again: the first strip only');
    fake.lights = fake.lights.filter((l) => l.loc < 0x62);
    c.doors([]); c.doors(['driver front']);
    fake.lights = fake.lights.filter((l) => l.loc !== 0x05);
    ok(fake.overs.doors.test(pl(0x07)) && fake.overs.doors.test(pl(0x08)), 'a door without its line: its other lights blink');
    // the car's own open-door warning (doorCar, #169): one write per door (2E 48 04 <mode> <s>), no red blink of ours;
    // a body module that refuses it: our red blink instead
    const cmds = [];
    let carAnswer = [0x6e, 0x48, 0x04];
    fake.command = (d) => { cmds.push(d.slice()); return Promise.resolve(carAnswer); };
    c.doors([]); settings.set('doorRed', true); settings.set('doorCar', true); c.carDoorSetting();
    c.doors(['driver rear']);
    await sleep(5);
    ok(cmds.length === 1 && cmds[0].join() === [0x48, 0x04, 0x24, 4].join() && !fake.overs.doors, 'doorCar: the driver rear door asks the car\'s warning (mode 24), no red blink of ours');
    ok(fake.owns && fake.owns({ name: 'Driver rear door line' }) && fake.owns({ name: 'Driver rear door line 2' }) && fake.owns({ name: 'Driver rear door handle' })
        && !fake.owns({ name: 'Driver front door line' }), 'doorCar: that door\'s lights (both strips, the handle) are the car\'s meanwhile');
    c.doors([]); cmds.length = 0; carAnswer = [0x7f, 0x2e, 0x31];
    c.doors(['passenger front']);
    await sleep(5);
    ok(cmds.length === 1 && cmds[0][2] === 0x25 && fake.overs.doors && fake.overs.doors.test(pl(0x0c)), 'doorCar refused: our red blink instead');
    ok(!fake.owns, 'doorCar refused: the door\'s lights ours again');
    c.doors([]); values.doorCar = undefined; c.carDoorSetting(); delete fake.command;
    // the footwell lights' white (#275): the car's with a door open (footwellDoor, on by default), or always (footwellCar)
    const fwOwn = () => fake.ownsBy && fake.ownsBy.footwell;
    c.doors(['driver front']);
    ok(fwOwn() && fwOwn()({ name: 'Footwell driver front' }) && fwOwn()({ name: 'Footwell passenger rear' }) && !fwOwn()({ name: 'Driver front door line' }),
        'a door open: the footwell lights are the car\'s (its white entry light), the rest ours');
    c.doors([]);
    ok(!fwOwn(), 'the doors shut: the footwell lights ours again');
    values.footwellDoor = false; c.doors(['driver front']);
    ok(!fwOwn(), 'footwellDoor off: the footwell lights stay ours with a door open');
    c.doors([]); values.footwellDoor = undefined;
    values.footwellCar = true; c.signals();
    ok(fwOwn() && fwOwn()({ name: 'Footwell driver rear' }), 'footwellCar: the footwell lights the car\'s all the time (the reading light too)');
    values.footwellCar = undefined; c.signals();
    ok(!fwOwn(), 'footwellCar off: ours again');
    delete fake.lights;
    values.turnGlow = undefined; values.doorRed = undefined; c.doors([]); c.turn(null);
    // a restart with Welcome on: the sweep, then the look
    values.welcome = true; shows.length = 0;
    const c2 = new Control({ settings, lights: fake, ambient: amb, log });
    c.setLook({ kind: 'solid' }); shows.length = 0;
    c2.start();
    ok(shows[0].kind === 'welcome' && shows[0].then.kind === 'solid', 'welcome sweep at start, then the look');
    c2.stop();

    // hold (the strobe talks to the body controller): no write while held, the one under way finished first, then on again
    {
        refuse = false; asleep = false; drop = null;
        const lh = new Lights({ diag, log, checkMs: 40 });
        await lh.find();
        lh.show(look('wave'));
        for (let i = 0; i < 500 && !lh._running; i++) await new Promise((r) => setImmediate(r));   // a write under way
        const busy = lh._running;
        await lh.hold('strobe', true);
        ok(busy && !lh._running && lh.held, 'hold: resolves once the write under way is done');
        writes.length = 0;
        await sleep(200);
        ok(writes.length === 0, 'held: a moving scene writes nothing (' + writes.length + ' writes)');
        lh.hold('other', true); lh.hold('strobe', false);
        await sleep(100);
        ok(writes.length === 0, 'still held by another key: nothing written');
        lh.hold('other', false);
        await sleep(100);
        ok(writes.length > 0 && !lh.held, 'let go: the scene is written again (' + writes.length + ' writes)');
        lh.stop && lh.stop();
        await sleep(50);
    }

    // after a blink longer than its renewal (the other lights renewed with the blink's 5 s hold), the still colour is
    // renewed before those 5 s run out, not 40 s later (the car's own colour in between, #197)
    {
        let clock = 1e6;
        const hw = [];
        const hdiag = { physical: async (t, sid, data) => {
            await sleep(1);
            if (sid === 0x22) return diag.physical(t, sid, data);
            hw.push({ at: clock, on: data[3] }); return [0x6e, data[0], data[1]];
        } };
        const lc = new Lights({ diag: hdiag, log, now: () => clock, checkMs: 40 });
        await lc.find();
        lc.show(look('solid', { upper: { rgb: [0, 0, 255], bright: 80 }, lower: { rgb: [0, 0, 255], bright: 80 } }));
        await sleep(200); clock += 1000; await sleep(200);
        lc.overlay('doors', (x) => x.bus === 0 && x.nad === 1, (t, on) => (on ? { rgb: [255, 0, 0], bright: 100 } : { rgb: [0, 0, 0], bright: 0 }));
        for (let i = 0; i < 60; i++) { await sleep(15); clock += 100; }
        lc.overlay('doors', null);
        await sleep(200);
        const end = clock; hw.length = 0;
        for (let i = 0; i < 10; i++) { clock += 500; lc._kick(); await sleep(100); }
        ok(hw.some((w) => w.on === 1 && w.at - end < 5000), 'after a blink: the still colour renewed before the blink\'s 5 s hold runs out');
        lc.stop();
        await sleep(50);
    }

    // #264: upper and lower in two colours. Once they're on, a renewal (every 40 s) and the once-more after it never
    // put one zone's colour on the other's lights (the bus-wide NAD 0 write did: the upper lights flashed the lower
    // colour until their own writes came). A colour change neither: a write a light, front to back (the NAD 0 first put
    // the lower colour on the upper lights for up to 1.5 s at every change and every frame of a moving scene)
    {
        let clock = 2e6;
        const BUS2 = [[0x0f, 0x0c], [0x15, 0x01, 0x05, 0x13]], shown = BUS2.map((b) => b.map(() => null)), log2 = [];
        let lc = null, wrong = 0, nad0 = 0, after = false;
        const want = (l) => { const w = lc.at(l); return w ? L.writeFrame(l.bus, l.nad, w.rgb, w.bright, 60).slice(5, 8).join() : null; };
        const zdiag = { physical: async (t, sid, data) => {
            await sleep(1);
            if (t !== L.BDC) return null;
            const bus = data[0] === 0xda ? 0 : 1;
            if (sid === 0x22) {
                const b = [0x62].concat(data);
                for (let i = 0; i < 26; i++) b.push.apply(b, BUS2[bus][i] ? [BUS2[bus][i], 0, 0, 0, 100, 0, 0, 0, 0, 0] : [0xff, 0xff, 0xff, 0xff, 0x7f, 3, 7, 7, 7, 7]);
                return b.concat([2]);
            }
            const nad = data[2], rgb = data.slice(5, 8).join();
            if (nad === 0) shown[bus] = shown[bus].map(() => rgb); else shown[bus][nad - 1] = rgb;
            if (after) {
                if (nad === 0) nad0++;
                lc.lights.forEach((l) => { if (shown[l.bus][l.nad - 1] !== null && shown[l.bus][l.nad - 1] !== want(l)) { wrong++; log2.push(l.name); } });
            }
            return [0x6e, data[0], data[1]];
        } };
        lc = new Lights({ diag: zdiag, log, now: () => clock, checkMs: 40 });
        await lc.find();
        const blueGreen = { kind: 'solid', upper: { rgb: [0, 0, 255], bright: 80 }, lower: { rgb: [0, 255, 0], bright: 80 } };
        const w0 = lc.writes;
        lc.show(blueGreen);
        for (let i = 0; i < 20; i++) { await sleep(10); clock += 100; lc._kick(); }
        ok(lc.writes > w0 && lc.lights.every((l) => shown[l.bus][l.nad - 1] === want(l)), 'two colours: every light shows its own');
        after = true;
        const w1 = lc.writes;
        for (let i = 0; i < 40; i++) { clock += 5000; lc._kick(); await sleep(15); }      // 200 s: five renewals
        ok(lc.writes > w1 + 4, 'renewed meanwhile (' + (lc.writes - w1) + ' writes)');
        ok(wrong === 0 && nad0 === 0, 'renewals and once-mores: no light shows the other zone\'s colour, no bus-wide write (' + wrong + ' wrong: ' + log2.slice(0, 3).join(', ') + ')');
        after = false; nad0 = 0;
        // every write: the lights it reached show their own new colour at once, none another one on the way
        const n0 = [], stray = [];
        const orig = zdiag.physical;
        zdiag.physical = async (t, sid, data) => {
            const r = await orig(t, sid, data);
            if (sid === 0x2e) {
                const bus = data[0] === 0xda ? 0 : 1;
                n0.push({ bus, nad: data[2] });
                lc.lights.filter((l) => l.bus === bus && (data[2] === 0 || l.nad === data[2])).forEach((l) => { if (shown[l.bus][l.nad - 1] !== want(l)) stray.push(l.name); });
            }
            return r;
        };
        const allOwn = () => lc.lights.every((l) => shown[l.bus][l.nad - 1] === want(l));
        const run = async () => { for (let i = 0; i < 20; i++) { await sleep(10); clock += 100; lc._kick(); } };
        lc.show({ kind: 'solid', upper: { rgb: [255, 0, 0], bright: 80 }, lower: { rgb: [255, 255, 0], bright: 80 } });
        await run();
        const ys = n0.slice(0, lc.lights.length).map((w) => (lc.lights.find((l) => l.bus === w.bus && l.nad === w.nad) || { y: -1 }).y);
        ok(n0.length >= lc.lights.length && n0.every((w) => w.nad !== 0) && !stray.length && allOwn(), 'a new colour on both zones: a write a light, each its own new colour at once (' + stray.slice(0, 3).join(', ') + ')');
        ok(ys.every((y, i) => !i || y >= ys[i - 1]) && new Set(n0.slice(0, lc.lights.length).map((w) => w.bus)).size === 2, 'the writes front to back over both buses (' + ys.join(' ') + ')');
        n0.length = 0;
        lc.show({ kind: 'solid', upper: { rgb: [255, 0, 0], bright: 80 }, lower: { rgb: [0, 255, 255], bright: 80 } });
        await run();
        const lowers = lc.lights.filter((l) => S.partOf(l) === 'lower');
        ok(lowers.length && n0.length >= lowers.length && n0.every((w) => lowers.some((l) => l.bus === w.bus && l.nad === w.nad)) && !stray.length && allOwn(),
            'only the lower colour changed: only the lower lights written, the upper ones keep theirs (' + n0.length + ' writes, ' + lowers.length + ' lower)');
        n0.length = 0;
        lc.show({ kind: 'solid', upper: { rgb: [0, 0, 255], bright: 80 }, lower: { rgb: [0, 0, 255], bright: 80 } });
        await run();
        ok(n0.length >= 2 && n0.every((w) => w.nad === 0) && !stray.length && allOwn(), 'one colour for both zones again: one write a bus (NAD 0)');
        lc.stop();
        // a colour picked while the last one still goes out (a drag on the ring): the two front lights just written
        // wait, the others go first, front to back
        const byY = lc.lights.slice().sort((a, b) => a.y - b.y);
        byY.forEach((l, i) => lc._last.set(l, { rgb: [1, 2, 3], bright: 80, at: clock - (i < 2 ? 0 : 1000), hold: 60 }));
        lc.scene = { kind: 'solid', upper: { rgb: [255, 0, 255], bright: 80 }, lower: { rgb: [0, 255, 0], bright: 80 } };
        const order = lc._plan(0).map((it) => it.lights[0]);
        ok(order.length === byY.length && order.join() === byY.slice(2).concat(byY.slice(0, 2)).join() && order.slice(0, -2).every((l, i) => !i || l.y >= order[i - 1].y),
            'colours one after another: the lights written longest ago first, then front to back');
        await sleep(30);
    }

    // keepColour: breathing in two colours at one brightness. The colours go on a light at a time, then every frame is
    // one write a bus that sets the brightness alone (colour bytes FF), each light keeping its own colour
    {
        let clock = 3e6;
        const BUS3 = [[0x0f, 0x0c], [0x15, 0x01, 0x05, 0x13]], rgbs = BUS3.map((b) => b.map(() => null)), sent = [], said = [];
        const kdiag = { physical: async (t, sid, data) => {
            await sleep(1);
            if (t !== L.BDC) return null;
            const bus = data[0] === 0xda ? 0 : 1;
            if (sid === 0x22) {
                const b = [0x62].concat(data);
                for (let i = 0; i < 26; i++) b.push.apply(b, BUS3[bus][i] ? [BUS3[bus][i], 0, 0, 0, 100, 0, 0, 0, 0, 0] : [0xff, 0xff, 0xff, 0xff, 0x7f, 3, 7, 7, 7, 7]);
                return b.concat([2]);
            }
            sent.push(data.slice());
            const nad = data[2], rgb = data.slice(5, 8).join();
            // (the body module as the comment in lin.js has it: FF = no change)
            const set = (i) => { if (rgb !== '255,255,255') rgbs[bus][i] = rgb; };
            if (nad === 0) rgbs[bus].forEach((x, i) => set(i)); else set(nad - 1);
            return [0x6e, data[0], data[1]];
        } };
        const kl = new Lights({ diag: kdiag, log: { info: (m) => said.push(m), warn() {} }, now: () => clock, checkMs: 40, keepColour: true });
        await kl.find();
        kl.show({ kind: 'breathing', upper: { rgb: [0, 0, 255], bright: 100 }, lower: { rgb: [0, 255, 0], bright: 100 }, speed: 3 });
        for (let i = 0; i < 60; i++) { await sleep(5); clock += 100; kl._kick(); }
        const n = kl.lights.length, later = sent.slice(n);
        ok(sent.slice(0, n).every((w) => w[2] !== 0), 'keepColour: the colours first, a write a light (' + sent.slice(0, n).map((w) => w[2]).join() + ')');
        ok(later.length > 6 && later.every((w) => w[2] === 0 && w.slice(5, 8).join() === '255,255,255') && new Set(later.map((w) => w[4])).size > 2,
            'keepColour: then one write a bus, the brightness alone (FF FF FF), brighter and dimmer (' + later.length + ')');
        ok(kl.lights.every((l) => rgbs[l.bus][l.nad - 1] === (S.partOf(l) === 'lower' ? '0,254,0' : '0,0,254')), 'keepColour: every light keeps its own colour');
        const traced = said.filter((m) => /^lights: write \+\d+ ms bus [12] NAD \d+: /.test(m));
        ok(traced.length === 40 && /colour kept/.test(traced[traced.length - 1]) && /-> 6e da 5e|-> 6e e3 d1/.test(traced[0]), 'the first 40 writes after a change logged, what each was and its reply (' + traced.length + ')');
        kl.stop();
        await sleep(20);
    }
    ok(L.brightFrame(1, 0, 50, 5).join() === [0xe3, 0xd1, 0, 1, 50, 0xff, 0xff, 0xff, 5].join(), 'brightFrame: NAD, on, brightness, FF FF FF, seconds');

    // decorWith (#140): the decor lights with the upper colour (default) or the lower one, as BMW groups them
    {
        const sc = { kind: 'solid', upper: { rgb: [255, 0, 0], bright: 80 }, lower: { rgb: [0, 0, 255], bright: 40 } };
        const decor = { name: 'Driver front door decor', part: 'upper' }, line = { name: 'Driver front door line', part: 'upper' };
        const dash = { name: 'Dash decor passenger', part: 'upper' }, foot = { name: 'Footwell driver front', part: 'lower' };
        ok(S.lightAt(sc, decor, 0).rgb[0] === 255, 'decor: upper by default');
        S.setDecor('lower');
        ok(S.lightAt(sc, decor, 0).rgb[2] === 255 && S.lightAt(sc, decor, 0).bright === 40, 'decorWith lower: door decor takes the lower colour');
        ok(S.lightAt(sc, dash, 0).rgb[2] === 255, 'decorWith lower: dash decor too');
        ok(S.lightAt(sc, line, 0).rgb[0] === 255, 'decorWith lower: the door line stays upper');
        ok(S.lightAt(sc, foot, 0).rgb[2] === 255, 'a footwell stays lower');
        S.setDecor('upper');
        ok(S.lightAt(sc, decor, 0).rgb[0] === 255, 'decorWith upper: back to upper');
    }

    fs.unlinkSync(process.env.MGU_AMBIENT_FLASH); fs.rmdirSync(TMP);
    console.log('ambient rgb: ' + checks + ' checks, ' + fails + ' failed');
    process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + (e && e.stack || e)); process.exit(1); });

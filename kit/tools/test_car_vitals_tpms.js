'use strict';

// M Vitals' TPMS / RDC integration, without a car: the pure decoders (DC98..DC9B / DCD9 / DAF0),
// the wheel mapping (position + unique sensor ids, DAF0 fallback, ambiguity), the DAF0 battery enum,
// staleness / link-down / no-communication states, the read cadence, and the 194-byte DAF0 transport
// check through the real DidReader and Diag._onResponse.
//   node kit/tools/test_car_vitals_tpms.js

const assert = require('assert');
const path = require('path');
const Module = require('module');

const ROOT = path.join(__dirname, '..', '..'), KIT = path.join(ROOT, 'kit', 'runtime');
const load = Module._load;
Module._load = function (req, parent, isMain) {
    if (req.startsWith('./kit/')) return load.call(this, path.join(KIT, req.slice(6)), parent, isMain);
    return load.call(this, req, parent, isMain);
};
const T = require(path.join(ROOT, 'apps', 'car_vitals', 'tpms.js'));
const { DidReader } = require(path.join(KIT, 'dids.js'));
const { Diag } = require(path.join(KIT, 'diag.js'));

/* ---------- synthetic replies ---------- */
const putU16 = (b, o, v) => { b[o] = (v >> 8) & 0xFF; b[o + 1] = v & 0xFF; };
const putU32 = (b, o, v) => { b[o] = (v >>> 24) & 0xFF; b[o + 1] = (v >>> 16) & 0xFF; b[o + 2] = (v >>> 8) & 0xFF; b[o + 3] = v & 0xFF; };
const hex = (n) => n.toString(16).toUpperCase().padStart(2, '0');
const parseHex = (s) => s.split(' ').map((x) => parseInt(x, 16));

function makeBlock(o) {
    o = o || {};
    const b = new Array(24).fill(0);
    putU32(b, 0, o.id == null ? 0x51A6B922 : o.id);
    b[4] = o.pos == null ? 0 : o.pos;
    putU16(b, 5, o.p == null ? 2400 : o.p);
    b[7] = o.temp == null ? 78 : o.temp;               // tempC = raw - 50
    putU16(b, 8, o.target == null ? 2500 : o.target);
    putU16(b, 10, o.good == null ? 100 : o.good);
    b[12] = o.yield == null ? 90 : o.yield;
    putU16(b, 13, o.rssi == null ? 40 : o.rssi);
    putU16(b, 15, o.life == null ? 500 : o.life);
    b[17] = o.elec == null ? 0 : o.elec;
    b[18] = o.hard == null ? 0 : o.hard;
    b[19] = o.posChanged == null ? 0 : o.posChanged;
    b[20] = o.noTelegram == null ? 0 : o.noTelegram;
    b[21] = o.maker == null ? 1 : o.maker;
    b[22] = o.sendMode == null ? 2 : o.sendMode;
    b[23] = o.type == null ? 3 : o.type;
    return b;
}
function makeLife(groups) {
    const b = new Array(72).fill(0);
    (groups || []).forEach((g, i) => {
        const o = i * 9;
        putU32(b, o, g.id == null ? 0 : g.id);
        putU16(b, o + 4, g.p == null ? 2400 : g.p);
        putU16(b, o + 6, g.life == null ? 500 : g.life);
        b[o + 8] = g.rx == null ? 1 : g.rx;
    });
    return b;
}
function makeStatus(groups) {
    const b = new Array(194).fill(0), bases = [14, 59, 104, 149];
    (groups || []).forEach((g, i) => {
        const o = bases[i];
        putU32(b, o, g.id == null ? 0 : g.id);
        b[o + 8] = g.bat == null ? 0x11 : g.bat;
        b[o + 11] = g.rssi == null ? 40 : g.rssi;
        b[o + 18] = g.pos == null ? 0xFF : g.pos;
        b[o + 20] = g.elec == null ? 0 : g.elec;
        b[o + 21] = g.warn == null ? 0 : g.warn;
    });
    return b;
}
const NOW = 1000000;
function sources(o) {
    o = o || {};
    return {
        blocks: (o.blocks || []).map((b, i) => ({ did: ['DC98', 'DC99', 'DC9A', 'DC9B'][i % 4], t: o.blockT == null ? NOW : o.blockT, data: b.data || T.decodeBlock(b) })),
        life: o.life ? { t: o.lifeT == null ? NOW : o.lifeT, groups: o.life.groups || T.decodeLife(o.life) } : null,
        status: o.status ? { t: o.statusT == null ? NOW : o.statusT, groups: o.status.groups || T.decodeStatus(o.status) } : null,
    };
}
const view = (o) => T.mapWheels(sources(o), { now: o.now == null ? NOW : o.now, linkDown: !!o.linkDown }).wheels;

/* ---------- fake transport ---------- */
class FakeLink {
    constructor(replies) {
        this.replies = replies || {};
        this.calls = [];
        this.available = true;
        this.p = {};
        this.accepted = 0;
    }
    async physical(ecu, sid, data, timeout, accept) {
        const key = data.map(hex).join('');
        this.calls.push({ ecu, sid, key, timeout });
        const u = this.replies[key] ? this.replies[key].slice() : null;
        if (u && accept && !accept(u)) return null;
        if (u) this.accepted++;
        return u;
    }
}
const uds = (did, data) => [0x62, parseInt(did.slice(0, 2), 16), parseInt(did.slice(2, 4), 16)].concat(data);

(async () => {
    const FL = 0x51A6B922, FR = 0x51A69169, RL = 0x51A6D248, RR = 0x51A6D249;

    /* ---------- 1. decoders ---------- */
    {
        const d = T.decodeBlock(makeBlock({ id: FL, pos: 1, p: 2450, temp: 78, target: 2600, good: 321, yield: 88, rssi: 42, life: 777, elec: 0, hard: 1, posChanged: 0, noTelegram: 0, maker: 5, sendMode: 6, type: 7 }));
        assert.equal(d.id, FL);
        assert.equal(d.position, 1);
        assert.equal(d.pressureRaw, 2450);
        assert.equal(d.pressureBar, 2.45);
        assert.equal(d.tempC, 28);
        assert.equal(d.targetBar, 2.6);
        assert.equal(d.goodTelegrams, 321);
        assert.equal(d.remainingLife, 777);
        assert.equal(d.maker, 5);
        assert.equal(T.decodeBlock(new Array(10).fill(0)), null);

        // DCD9's 8 groups stay in reply order: the caller must match by id, never by slot
        const life = T.decodeLife(makeLife([
            { id: 4, p: 2000, life: 100, rx: 1 }, { id: 3, p: 2100, life: 110, rx: 2 },
            { id: 2, p: 2200, life: 120, rx: 3 }, { id: 1, p: 2300, life: 130, rx: 4 },
            { id: FL, p: 2400, life: 140, rx: 5 }, { id: FR, p: 2500, life: 150, rx: 6 },
            { id: RL, p: 2600, life: 160, rx: 7 }, { id: RR, p: 2700, life: 255, rx: 255 },
        ]));
        assert.equal(life.length, 8);
        assert.equal(life[0].id, 4);
        assert.equal(life[4].id, FL);
        assert.equal(life[4].pressureBar, 2.4);
        assert.equal(life[7].rxCounter, 255);
        assert.equal(life[7].rxInvalid, true);

        const st = T.decodeStatus(makeStatus([
            { id: FL, bat: 0x11, pos: 0, elec: 0, rssi: 10 },
            { id: FR, bat: 0x02, pos: 1, elec: 0, rssi: 11 },
            { id: RL, bat: 0x01, pos: 2, elec: 0, rssi: 12 },
            { id: RR, bat: 0x10, pos: 3, elec: 0, rssi: 13 },
        ]));
        assert.equal(st.length, 4);
        assert.equal(st[0].id, FL);
        assert.equal(st[0].batteryRaw, 0x11);
        assert.equal(st[2].batteryRaw, 0x01);
        assert.equal(st[3].batteryRaw, 0x10);
        console.log('TPMS decoders: DC98 block, DCD9 groups, DAF0 groups passed.');
    }

    /* ---------- 2. battery enum: never a made-up 0 % ---------- */
    {
        const ok = T.batteryInfo(0x11);
        assert.equal(ok.text, 'OK');
        assert.equal(ok.pct, null);
        assert.equal(ok.level, 'ok');
        assert.notEqual(ok.text, '100%');
        const crit = T.batteryInfo(0x01);
        assert.equal(crit.text, '\u226410%');
        assert.equal(crit.level, 'critical');
        assert.equal(crit.pct, null);
        assert.notEqual(crit.text, '0%');
        assert.equal(T.batteryInfo(0x02).text, '20%');
        assert.equal(T.batteryInfo(0x02).pct, 20);
        assert.equal(T.batteryInfo(0x09).text, '90%');
        assert.equal(T.batteryInfo(0x10).text, '100%');
        assert.equal(T.batteryInfo(0x10).pct, 100);
        for (const raw of [0x00, 0x12, 0x13, 0x14, 0xFF]) {
            const b = T.batteryInfo(raw);
            assert.equal(b.available, false, hex(raw) + ': unavailable');
            assert.equal(b.text, null, hex(raw) + ': no text, never 0 %');
            assert.equal(b.pct, null, hex(raw) + ': no percentage');
        }
        console.log('TPMS battery enum: OK / <=10% / 20..90% / 100% / unavailable, no invented 0 % passed.');
    }

    /* ---------- 2b. DSC remaining life (STAT_RESTLEBENSDAUER_WERT) -> BAT percentage ---------- */
    {
        for (let raw = 0; raw <= 10; raw++) {
            const b = T.lifeInfo(raw);
            assert.equal(b.available, true, raw + ': available');
            assert.equal(b.pct, raw * 10, raw + ': pct');
            assert.equal(b.text, (raw * 10) + '%', raw + ': text');
            assert.equal(b.level, raw <= 1 ? 'critical' : raw === 2 ? 'low' : 'ok', raw + ': level');
        }
        for (const raw of [11, 12, 0xFF, 0xFFFF, -1, 1.5, null, undefined, NaN, '10']) {
            const b = T.lifeInfo(raw);
            assert.equal(b.available, false, String(raw) + ': unavailable');
            assert.equal(b.text, null, String(raw) + ': no text');
            assert.equal(b.pct, null, String(raw) + ': no pct');
        }

        // Each wheel gets BAT from its own block, mapped by position (DID order shuffled, values distinct).
        const bl = [
            makeBlock({ id: RR, pos: 3, life: 4, p: 2430, temp: 80, target: 2600 }),
            makeBlock({ id: RL, pos: 2, life: 5, p: 2420, temp: 79, target: 2700 }),
            makeBlock({ id: FR, pos: 1, life: 2, p: 2410, temp: 78, target: 2500 }),
            makeBlock({ id: FL, pos: 0, life: 10, p: 2400, temp: 77, target: 2400 }),
        ];
        const v = view({ blocks: bl, status: makeStatus([{ id: FL, pos: 0, bat: 0x0A }]) });
        assert.equal(v.FL.batteryLife.text, '100%');
        assert.equal(v.FR.batteryLife.text, '20%');
        assert.equal(v.RL.batteryLife.text, '50%');
        assert.equal(v.RR.batteryLife.text, '40%');
        assert.equal(v.FL.pressureBar, 2.4);
        assert.equal(v.FL.tempC, 27);
        assert.equal(v.FL.targetBar, 2.4);
        assert.equal(v.FL.idText, '51A6B922');
        // DAF0's battery enum is never the BAT percentage (0x0A unavailable, 0x10 is not 100 % here).
        assert.equal(v.FL.battery.available, false);
        const vDaf = view({ blocks: [makeBlock({ id: FL, pos: 0, life: 3 })], status: makeStatus([{ id: FL, pos: 0, bat: 0x10 }]) });
        assert.equal(vDaf.FL.batteryLife.text, '30%');
        assert.equal(vDaf.FL.battery.text, '100%');

        // Invalid / missing / stale block: BAT -- (no guessed value).
        const bad = [
            view({ blocks: [makeBlock({ id: FL, pos: 0, life: 0xFFFF })] }).FL,
            view({ blocks: [makeBlock({ id: FL, pos: 0, life: 11 })] }).FL,
            view({ blocks: [], status: makeStatus([{ id: FL, pos: 0, bat: 0x10 }]) }).FL,
            view({ blocks: [makeBlock({ id: FL, pos: 0, life: 10 })], blockT: NOW - 16000 }).FL,
        ];
        bad.forEach((w) => {
            assert.equal(w.batteryLife.available, false, 'BAT unavailable');
            assert.equal(w.batteryLife.text, null, 'BAT --, never a guessed value');
        });

        // hardWarning 0xFF invalidates the wheel state but must not affect BAT from the fresh DC block.
        const hw = view({ blocks: [makeBlock({ id: FL, pos: 0, life: 10, hard: 0xFF })] }).FL;
        assert.equal(hw.state, 'UNAVAILABLE');
        assert.equal(hw.batteryLife.available, true);
        assert.equal(hw.batteryLife.text, '100%');

        // DAF0 position fallback still picks the right block's life for each wheel.
        const fb = view({
            blocks: [
                makeBlock({ id: FR, pos: 0xFF, life: 7 }),
                makeBlock({ id: FL, pos: 0xFF, life: 6 }),
            ],
            status: makeStatus([
                { id: FL, pos: 0, bat: 0x11 }, { id: FR, pos: 1, bat: 0x11 },
            ]),
        });
        assert.equal(fb.FL.batteryLife.text, '60%');
        assert.equal(fb.FR.batteryLife.text, '70%');
        console.log('TPMS BAT: DSC STAT_RESTLEBENSDAUER_WERT 0..10 -> 0..100 %, invalid -> --, block mapping passed.');
    }

    /* ---------- 3. mapping by real position, shuffled DID order ---------- */
    {
        // reply order DC98..DC9B is RR, FL, FR, RL: the wheels must still come out FL, FR, RL, RR
        const blocks = [
            makeBlock({ id: RR, pos: 3, p: 2400 }),
            makeBlock({ id: FL, pos: 0, p: 2410 }),
            makeBlock({ id: FR, pos: 1, p: 2420 }),
            makeBlock({ id: RL, pos: 2, p: 2430 }),
        ];
        const v = view({ blocks });
        assert.equal(v.FL.sensorId, FL);
        assert.equal(v.FR.sensorId, FR);
        assert.equal(v.RL.sensorId, RL);
        assert.equal(v.RR.sensorId, RR);
        assert.equal(v.FL.pressureBar, 2.41);
        assert.equal(v.FR.pressureBar, 2.42);
        assert.equal(v.RL.pressureBar, 2.43);
        assert.equal(v.RR.pressureBar, 2.4);
        assert.equal(v.FL.idText, '51A6B922');
        assert.equal(v.FL.state, 'OK');
        assert.equal(v.FL.comm, 'OK');
        console.log('TPMS mapping: shuffled DID order ignored, positions and unique ids used passed.');
    }

    /* ---------- 4. invalid / duplicate positions -> DAF0 AKTUELLE_POSITION + id ---------- */
    {
        // all blocks say position changed / invalid; DAF0 says where each id is
        const blocks = [FL, FR, RL, RR].map((id) => makeBlock({ id, pos: 0xFF, p: 2300 }));
        const status = makeStatus([
            { id: FL, bat: 0x11, pos: 0 }, { id: FR, bat: 0x02, pos: 1 },
            { id: RL, bat: 0x01, pos: 2 }, { id: RR, bat: 0x10, pos: 3 },
        ]);
        const life = makeLife([{ id: FL }, { id: FR }, { id: RL }, { id: RR }]);
        const v = view({ blocks, status, life });
        assert.equal(v.FL.sensorId, FL);
        assert.equal(v.FR.sensorId, FR);
        assert.equal(v.RL.sensorId, RL);
        assert.equal(v.RR.sensorId, RR);
        assert.equal(v.FL.pressureBar, 2.3);
        assert.equal(v.FL.battery.text, 'OK');
        assert.equal(v.FR.battery.text, '20%');
        assert.equal(v.RL.battery.text, '\u226410%');
        assert.equal(v.RL.state, 'CRITICAL');
        assert.equal(v.RR.battery.text, '100%');

        // a duplicate DC position: those two wheels fall back to DAF0, RL is still primary
        const dup = [
            makeBlock({ id: FL, pos: 0, p: 2200 }), makeBlock({ id: FR, pos: 0, p: 2210 }),
            makeBlock({ id: RL, pos: 2, p: 2220 }), makeBlock({ id: RR, pos: 3, p: 2230 }),
        ];
        const v2 = view({ blocks: dup, status });
        assert.equal(v2.FL.sensorId, FL);
        assert.equal(v2.FR.sensorId, FR);
        assert.equal(v2.RL.sensorId, RL);
        assert.equal(v2.RL.pressureBar, 2.22);
        console.log('TPMS mapping: invalid / duplicate positions fall back to DAF0 position + id passed.');
    }

    /* ---------- 5. ambiguity -> UNAVAILABLE (never a guess) ---------- */
    {
        const blocks = [makeBlock({ id: FL, pos: 0xFF }), makeBlock({ id: FR, pos: 0xFF })];
        const status = makeStatus([
            { id: FL, pos: 0 }, { id: FR, pos: 0 },           // two sensors claim FL
            { id: RL, pos: 2 }, { id: RR, pos: 3 },
        ]);
        const v = view({ blocks, status });
        assert.equal(v.FL.sensorId, null);
        assert.equal(v.FL.state, 'UNAVAILABLE');
        assert.equal(v.FL.battery.text, null);
        assert.equal(v.RL.state, 'UNAVAILABLE');               // no block for that id

        // a sensor id that appears twice in DAF0 is ambiguous and dropped
        const status2 = makeStatus([{ id: FL, pos: 0 }, { id: FL, pos: 1 }, { id: RL, pos: 2 }, { id: RR, pos: 3 }]);
        const v2 = view({ blocks, status: status2 });
        assert.equal(v2.FL.state, 'UNAVAILABLE');
        assert.equal(v2.FR.state, 'UNAVAILABLE');
        console.log('TPMS mapping: ambiguous positions / duplicate ids show UNAVAILABLE passed.');
    }

    /* ---------- 6. invalid ids: 0 / FFFFFFFF, old G31 ids ---------- */
    {
        const blocks = [
            makeBlock({ id: 0, pos: 0 }), makeBlock({ id: 0xFFFFFFFF, pos: 1 }),
            makeBlock({ id: 0x51A6B922, pos: 2 }), makeBlock({ id: 0x51A6D248, pos: 3 }),
        ];
        const v = view({ blocks });
        assert.equal(v.FL.state, 'UNAVAILABLE');
        assert.equal(v.FR.state, 'UNAVAILABLE');
        assert.equal(v.FL.sensorId, null);
        assert.equal(v.RL.sensorId, 0x51A6B922);
        assert.equal(v.RR.sensorId, 0x51A6D248);
        // the old G31 ids are opaque ids (used for matching), 00000000 is not a sensor
        const old = [0x51A6B922, 0x51A69169, 0x51A6D248, 0x00000000];
        const v2 = view({ blocks: old.map((id, i) => makeBlock({ id, pos: i })) });
        assert.equal(v2.FL.sensorId, 0x51A6B922);
        assert.equal(v2.FR.sensorId, 0x51A69169);
        assert.equal(v2.RL.sensorId, 0x51A6D248);
        assert.equal(v2.RR.state, 'UNAVAILABLE');
        console.log('TPMS mapping: id 0 / FFFFFFFF / old G31 ids handled passed.');
    }

    /* ---------- 7. no communication vs stale vs link down ---------- */
    {
        const blocks = [makeBlock({ id: FL, pos: 0, elec: 3, noTelegram: 0 })];
        const status = makeStatus([{ id: FL, bat: 0x11, pos: 0, elec: 1 }]);
        const v = view({ blocks, status });
        assert.equal(v.FL.state, 'UNKNOWN');
        assert.equal(v.FL.comm, 'UNKNOWN');
        // the battery is its own source: a valid DAF0 value is shown even when communication is lost
        assert.equal(v.FL.battery.text, 'OK');
        assert.equal(v.FL.battery.available, true);
        assert.notEqual(v.FL.battery.text, '0%');
        assert.equal(v.FL.idText, '51A6B922');

        // defect electronics -> CRITICAL, but still a sensor
        const v2 = view({ blocks: [makeBlock({ id: FL, pos: 0, elec: 2 })] });
        assert.equal(v2.FL.state, 'CRITICAL');

        // stale DC block (>15 s): data age is unknown, not a proven RF loss; a stale battery (>90 s) is unavailable
        const now = NOW;
        const fresh = sources({ blocks: [makeBlock({ id: FL, pos: 0, p: 2400 })], status: makeStatus([{ id: FL, bat: 0x11, pos: 0 }]) });
        const staleBlock = T.mapWheels(fresh, { now: now + 16000 }).wheels;
        assert.equal(staleBlock.FL.state, 'UNKNOWN');
        assert.equal(staleBlock.FL.comm, 'UNKNOWN');
        assert.equal(staleBlock.FL.battery.text, 'OK', 'battery is independent of communication');
        const staleStatus = T.mapWheels(sources({ blocks: [makeBlock({ id: FL, pos: 0, p: 2400 })], statusT: now - 91000, status: makeStatus([{ id: FL, bat: 0x11, pos: 0 }]) }), { now }).wheels;
        assert.equal(staleStatus.FL.state, 'OK');
        assert.equal(staleStatus.FL.battery.text, null);
        assert.equal(staleStatus.FL.battery.available, false);

        // link down: every diagnostic field UNAVAILABLE, never 0
        const down = T.mapWheels(fresh, { now, linkDown: true }).wheels;
        Object.keys(down).forEach((k) => {
            assert.equal(down[k].state, 'UNAVAILABLE');
            assert.equal(down[k].comm, 'UNAVAILABLE');
            assert.equal(down[k].pressureBar, null);
            assert.equal(down[k].battery.text, null);
        });
        console.log('TPMS states: no communication / critical / stale / link down passed.');
    }

    /* ---------- 7b. fresh DC wins over DAF0 Fehlt / DCD9 rxInvalid; battery stays independent ---------- */
    {
        // The G31 screen: FL has battery <=10%; FR/RL have a fresh DC block but DAF0 says Fehlt.
        const blocks = [
            makeBlock({ id: FL, pos: 0, p: 2500, temp: 52 }),
            makeBlock({ id: FR, pos: 1, p: 2600, temp: 53 }),
            makeBlock({ id: RL, pos: 2, p: 2500, temp: 52 }),
        ];
        const status = makeStatus([
            { id: FL, bat: 0x01, pos: 0, elec: 0 },
            { id: FR, bat: 0x00, pos: 1, elec: 1 },
            { id: RL, bat: 0x00, pos: 2, elec: 1 },
        ]);
        const v = view({ blocks, status });
        assert.equal(v.FL.state, 'CRITICAL');
        assert.equal(v.FL.battery.text, '\u226410%');
        assert.equal(v.FR.state, 'OK', 'fresh DC block: DAF0 Fehlt must not mean NO COMMUNICATION');
        assert.equal(v.RL.state, 'OK');
        assert.equal(v.FR.battery.text, null);
        assert.equal(v.FR.comm, 'OK');
        assert.equal(v.RR.state, 'UNAVAILABLE');

        // A missing DAF0 is no communication evidence at all.
        const noStatus = view({ blocks });
        assert.equal(noStatus.FL.state, 'OK');
        assert.equal(noStatus.FR.state, 'OK');
        assert.equal(noStatus.FL.battery.text, null);
        assert.equal(noStatus.FL.comm, 'OK');

        // Without a fresh DC block, DAF0 Fehlt is a stored status and gives UNKNOWN, not NO COMMUNICATION.
        const staleFehlt = view({ blocks, blockT: NOW - 16000, status });
        assert.equal(staleFehlt.FR.state, 'UNKNOWN');
        assert.equal(staleFehlt.FR.comm, 'UNKNOWN');

        // DCD9's rx counter invalidates only DCD9; it must not override the live DC block.
        const lifeInvalid = makeLife([{ id: FL, rx: 255 }]);
        const freshRx = view({ blocks, life: lifeInvalid });
        assert.equal(freshRx.FL.state, 'OK');
        assert.equal(freshRx.FL.comm, 'OK');
        // The critical battery remains visible; communication itself is UNKNOWN (never OK).
        const noDcRx = view({ status, life: lifeInvalid, blocks: [] });
        assert.equal(noDcRx.FL.state, 'CRITICAL');
        assert.equal(noDcRx.FL.comm, 'UNKNOWN');
        assert.equal(noDcRx.FL.battery.text, '\u226410%');

        // DAF0 0x11: OK, not 100%; a valid battery is shown even when the block is stale.
        const okStatus = makeStatus([{ id: FL, bat: 0x11, pos: 0, elec: 0 }]);
        const freshOk = view({ blocks: [makeBlock({ id: FL, pos: 0 })], status: okStatus });
        assert.equal(freshOk.FL.state, 'OK');
        assert.equal(freshOk.FL.battery.text, 'OK');
        assert.equal(freshOk.FL.battery.pct, null);
        assert.notEqual(freshOk.FL.battery.text, '100%');
        const staleOk = view({ blocks: [makeBlock({ id: FL, pos: 0 })], blockT: NOW - 16000, status: okStatus });
        assert.equal(staleOk.FL.state, 'UNKNOWN');
        assert.equal(staleOk.FL.comm, 'UNKNOWN');
        assert.equal(staleOk.FL.battery.text, 'OK', 'battery and communication are independent');

        // RR: no block and no ID is UNAVAILABLE, never NO COMMUNICATION / 0%.
        const rr = view({ blocks: [], status: makeStatus([]) });
        assert.equal(rr.RR.state, 'UNAVAILABLE');
        assert.equal(rr.RR.battery.text, null);
        console.log('TPMS fresh-DC authority, missing DAF0, Fehlt fallback, DCD9 rxInvalid, battery independence passed.');
    }

    /* ---------- 8. battery thresholds, hard warning, sustained telegram loss, source enums ---------- */
    {
        // The low/critical percentages are battery thresholds; a low tyre pressure keeps its own colour.
        assert.equal(T.batteryInfo(0x02, 25, 10).level, 'low');
        assert.equal(T.batteryInfo(0x03, 25, 10).level, 'ok');
        assert.equal(T.batteryInfo(0x02, 10, 25).level, 'critical');

        // STAT_HARTE_WARNUNG_AKTIV: 1 = active, 3 = gateway/antenna fault, 4 = soft warning
        assert.equal(view({ blocks: [makeBlock({ id: FL, pos: 0, hard: 1 })] }).FL.state, 'CRITICAL');
        assert.equal(view({ blocks: [makeBlock({ id: FL, pos: 0, hard: 3 })] }).FL.state, 'UNKNOWN');
        assert.equal(view({ blocks: [makeBlock({ id: FL, pos: 0, hard: 4 })] }).FL.state, 'CRITICAL');

        // TAB_WU_STATUS: 3 = Unbekannt, 4 = Gestoert, not DC98's numbering.
        // With a fresh DC block, unknown DAF0 must not override the live communication.
        assert.equal(view({ blocks: [makeBlock({ id: FL, pos: 0 })], status: makeStatus([{ id: FL, pos: 0, elec: 3 }]) }).FL.state, 'OK');
        assert.equal(view({ blocks: [makeBlock({ id: FL, pos: 0 })], status: makeStatus([{ id: FL, pos: 0, elec: 4 }]) }).FL.state, 'CRITICAL');
        assert.equal(view({ blocks: [makeBlock({ id: FL, pos: 0 })], blockT: NOW - 16000, status: makeStatus([{ id: FL, pos: 0, elec: 3 }]) }).FL.state, 'UNAVAILABLE');

        // STAT_FOLGEAUSFALL is a stored failure counter/age, not live proof: above threshold = UNKNOWN
        assert.equal(view({ blocks: [makeBlock({ id: FL, pos: 0, noTelegram: 1 })] }).FL.state, 'OK');
        assert.equal(view({ blocks: [makeBlock({ id: FL, pos: 0, noTelegram: 12 })] }).FL.state, 'UNKNOWN');
        assert.equal(view({ blocks: [makeBlock({ id: FL, pos: 0, noTelegram: 12 })] }).FL.comm, 'UNKNOWN');
        console.log('TPMS battery thresholds, hard warning, telegram loss and source enums passed.');
    }

    /* ---------- 8b. G31 LCI: electronics 0xFF, battery 0x0A, DAF0 +22, noTelegram 204 ---------- */
    {
        // Real DAF0 order is slot 0 FL, 1 FR, 2 RR, 3 RL; positions still decide the wheel.
        const statusGroups = [
            { id: FL, bat: 0x0A, pos: 0 }, { id: FR, bat: 0x0A, pos: 1 },
            { id: RR, bat: 0x0A, pos: 3 }, { id: RL, bat: 0x0A, pos: 2 },
        ];

        // electronics = 0xFF (TAB_RDC_RE_STATUS invalid for that field only) must not invalidate the wheel.
        const blocks = [FL, FR, RL, RR].map((id, i) => makeBlock({
            id, pos: i, p: 2400 + i * 10, temp: 70 + i, elec: 0xFF,
        }));
        const v = view({ blocks, status: makeStatus(statusGroups) });
        assert.equal(v.FL.electronics, 0xFF, 'raw electronics kept for logging');
        assert.equal(v.FL.state, 'OK', 'electronics 0xFF alone is not invalid');
        assert.equal(v.FL.pressureBar, 2.4);
        assert.equal(v.FL.tempC, 20);
        assert.equal(v.FL.sensorId, FL);
        assert.equal(v.FR.sensorId, FR);
        assert.equal(v.RL.sensorId, RL);
        assert.equal(v.RR.sensorId, RR);
        assert.equal(v.FL.battery.raw, 0x0A, 'DAF0 battery kept independent of electronics');
        assert.equal(v.FL.battery.available, false);
        assert.equal(v.FL.battery.level, 'unavailable');
        assert.equal(v.FL.battery.text, null, '0x0A is unavailable, never a percentage or OK');
        assert.equal(v.FL.battery.pct, null);
        assert.equal(T.batteryInfo(0x0A).available, false);
        assert.equal(T.batteryInfo(0x0A).text, null);
        assert.equal(T.batteryInfo(0x0A).pct, null);

        // 0xFF electronics on a pressure/temp sentinel block: fields become null, never guessed.
        const sentinel = view({ blocks: [makeBlock({ id: FL, pos: 0, elec: 0xFF, p: 0xFFFF, temp: 0xFF })], status: makeStatus(statusGroups) });
        assert.equal(sentinel.FL.electronics, 0xFF);
        assert.equal(sentinel.FL.pressureBar, null);
        assert.equal(sentinel.FL.tempC, null);
        assert.notEqual(sentinel.FL.state, 'UNAVAILABLE');

        // DAF0 +22 (correlation percent) is never used as battery data.
        const st = makeStatus(statusGroups);
        [100, 92, 88, 90].forEach((pct, i) => { st[[14, 59, 104, 149][i] + 22] = pct; });
        const decoded = T.decodeStatus(st);
        decoded.forEach((g) => assert.equal(g.correlation, undefined, '+22 is not decoded as a battery percentage'));
        const corr = view({ blocks, status: st });
        ['FL', 'FR', 'RL', 'RR'].forEach((pos) => {
            assert.equal(corr[pos].battery.raw, 0x0A);
            assert.equal(corr[pos].battery.text, null);
            assert.equal(corr[pos].battery.pct, null);
            assert.equal(corr[pos].battery.available, false);
        });

        // DC9A (RR) noTelegram 204 is a stored failure counter -> UNKNOWN; pressure/ID stay available.
        const tg = makeBlock({ id: RR, pos: 3, elec: 0xFF, noTelegram: 204, p: 2470, temp: 76 });
        const vTg = view({
            blocks: [makeBlock({ id: FL, pos: 0, elec: 0xFF }), makeBlock({ id: FR, pos: 1, elec: 0xFF }), makeBlock({ id: RL, pos: 2, elec: 0xFF }), tg],
            status: makeStatus(statusGroups),
        });
        assert.equal(vTg.RR.state, 'UNKNOWN');
        assert.equal(vTg.RR.comm, 'UNKNOWN');
        assert.equal(vTg.RR.pressureBar, 2.47);
        assert.equal(vTg.RR.tempC, 26);
        assert.equal(vTg.RR.sensorId, RR);
        assert.equal(vTg.RR.idText, '51A6D249');
        assert.equal(vTg.RR.battery.available, false);
        console.log('TPMS G31 LCI: electronics 0xFF, battery 0x0A, DAF0 +22 ignored, noTelegram 204 passed.');
    }

    /* ---------- 8c. conservative communication: stored statuses -> UNKNOWN, never NO COMMUNICATION ---------- */
    {
        const cases = [
            ['stale DC block', { blocks: [makeBlock({ id: FL, pos: 0, p: 2400, temp: 70 })], blockT: NOW - 16000 }],
            ['noTelegram 12', { blocks: [makeBlock({ id: FL, pos: 0, p: 2400, temp: 70, noTelegram: 12 })] }],
            ['noTelegram 204', { blocks: [makeBlock({ id: FL, pos: 0, p: 2400, temp: 70, noTelegram: 204 })] }],
            ['DC electronics 0x01', { blocks: [makeBlock({ id: FL, pos: 0, p: 2400, temp: 70, elec: 1 })] }],
            ['DC electronics 0x03', { blocks: [makeBlock({ id: FL, pos: 0, p: 2400, temp: 70, elec: 3 })] }],
            ['DC hardWarning 0x03', { blocks: [makeBlock({ id: FL, pos: 0, p: 2400, temp: 70, hard: 3 })] }],
            ['DAF0 electronics 0x01', { blocks: [], status: makeStatus([{ id: FL, pos: 0, elec: 1, bat: 0x11 }]) }],
            ['DCD9 rxInvalid', { blocks: [], status: makeStatus([{ id: FL, pos: 0, elec: 0, bat: 0x11 }]), life: makeLife([{ id: FL, rx: 255 }]) }],
        ];
        cases.forEach(([name, src]) => {
            const w = view(src).FL;
            assert.equal(w.state, 'UNKNOWN', name + ': UNKNOWN');
            assert.equal(w.comm, 'UNKNOWN', name + ': comm UNKNOWN');
            assert.notEqual(w.state, 'NO COMMUNICATION', name + ': never NO COMMUNICATION');
        });

        // Valid pressure, temperature and sensor id stay available while the state is UNKNOWN.
        const held = view({ blocks: [makeBlock({ id: FL, pos: 0, p: 2400, temp: 70, noTelegram: 204 })] }).FL;
        assert.equal(held.state, 'UNKNOWN');
        assert.equal(held.pressureBar, 2.4);
        assert.equal(held.tempC, 20);
        assert.equal(held.sensorId, FL);

        // UNKNOWN + CRITICAL: the real critical state is kept, comm still reports UNKNOWN (never OK).
        const crit = view({ blocks: [makeBlock({ id: FL, pos: 0, p: 2400, temp: 70, elec: 2, noTelegram: 12 })] }).FL;
        assert.equal(crit.state, 'CRITICAL');
        assert.equal(crit.comm, 'UNKNOWN');

        console.log('TPMS conservative comm: stored statuses give UNKNOWN, critical stays CRITICAL, data kept passed.');
    }

    /* ---------- 9. polling cadence: one request at a time, staggered slow sources ---------- */
    {
        const link = new FakeLink({
            DC98: uds('DC98', makeBlock({ id: FL, pos: 0 })),
            DC99: uds('DC99', makeBlock({ id: FR, pos: 1 })),
            DC9A: uds('DC9A', makeBlock({ id: RL, pos: 2 })),
            DC9B: uds('DC9B', makeBlock({ id: RR, pos: 3 })),
            DCD9: uds('DCD9', makeLife([{ id: FL }, { id: FR }, { id: RL }, { id: RR }])),
            DAF0: uds('DAF0', makeStatus([{ id: FL, pos: 0 }, { id: FR, pos: 1 }, { id: RL, pos: 2 }, { id: RR, pos: 3 }])),
        });
        const t = new T.Tpms(link, { config: { liveMs: 2000, slowMs: 30000, slowOffsetMs: 15000, slowStaleMs: 90000 } });
        assert.equal(t.next(0), 'status');
        await t.read('status', 0);
        assert.equal(t.next(10), 'block', 'DCD9 is half a slow period after DAF0');
        await t.read('block', 10);
        assert.equal(t.next(1000), null);
        assert.equal(t.next(2020), 'block');
        assert.equal(t.next(15000), 'life', 'DCD9 follows DAF0 by 15 s');
        const seen = [];
        for (let i = 0; i < 4; i++) {
            const now = 2020 + i * 2000;
            const kind = t.next(now);
            if (kind === 'block') {
                const did = t.blocksDids[t.fastIdx % t.blocksDids.length];
                seen.push(did);
                await t.read('block', now);
            }
        }
        assert.deepEqual(seen, ['DC99', 'DC9A', 'DC9B', 'DC98'], 'DC blocks round-robin: ' + seen.join(', '));
        assert.equal(t.next(15000), 'life');
        await t.read('life', 15000);
        assert.equal(t.next(30000), 'status', 'DAF0 every ~30 s');
        assert.equal(t.msUntil(1000) > 0, true);
        // one UDS 0x22 per read, all to the DSC (0x29)
        link.calls.forEach((c) => { assert.equal(c.ecu, 0x29); assert.equal(c.sid, 0x22); });
        assert.equal(link.calls.find((c) => c.key === 'DAF0').timeout, 6000);
        assert.equal(t.hasData(), true);
        const snap = t.snapshot({ now: 1 });
        assert.equal(snap.wheels.FL.sensorId, FL);
        console.log('TPMS polling: slow stagger, 2 s DC round-robin, DSC-only 0x22, DAF0 6 s timeout passed.');
    }

    /* ---------- 10. 194-byte DAF0 transport check ---------- */
    {
        const data = makeStatus([
            { id: FL, bat: 0x11, pos: 0 }, { id: FR, bat: 0x01, pos: 1 },
            { id: RL, bat: 0x09, pos: 2 }, { id: RR, bat: 0x10, pos: 3 },
        ]);
        assert.equal(data.length, 194);
        const reply = [0x62, 0xDA, 0xF0].concat(data);
        assert.equal(reply.length, 197);

        // 1) a fake transport returns all 197 UDS bytes; DidReader stores all 194 data bytes
        const link = new FakeLink({ DAF0: reply });
        const rd = new DidReader(link, { ecu: 0x29 });
        const v = await rd.read({ did: 'DAF0', bytes: 1, at: 0, timeoutMs: 6000 });
        assert.notEqual(v, null, 'DidReader accepts the full DAF0 reply');
        const raw = rd.raws[rd.key({ did: 'DAF0' })];
        const stored = parseHex(raw.bytes);
        assert.equal(stored.length, 197, 'all 197 UDS bytes stored: ' + stored.length);
        assert.deepEqual(stored.slice(3), data, 'all 194 data bytes kept');
        assert.equal(link.accepted, 1, 'the fake link accepted the request/reply');

        // 2) the real transport's frame parser: a 9-byte header + 197-byte UDS frame is not cut off
        const diag = new Diag(null, { info() {}, warn() {}, error() {} });
        let frame = null;
        diag.on('frame', (f) => { frame = f; });
        const full = [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x29, 0x00, 0x00].concat(reply);
        diag._onResponse({ errorCode: 'NO_ERROR', udsResponse: Buffer.from(full) });
        assert(frame, 'the real Diag._onResponse emits the frame');
        assert.equal(frame.ecu, 0x29);
        assert.equal(frame.uds.length, 197, 'Diag carries the full 197-byte UDS frame');
        assert.deepEqual(frame.uds.slice(3), data, 'Diag keeps all 194 DAF0 data bytes');
        console.log('TPMS DAF0 194-byte check: 197-byte frame through DidReader and Diag._onResponse passed.');
    }

    console.log('All M Vitals TPMS/RDC checks passed.');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

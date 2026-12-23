'use strict';
/**
 * tpms.js - TPMS / RDC tyre sensor data from the DSC (UDS 0x29) over the app's existing
 * diagnostic link. Read-only: UDS 0x22 only, one request at a time, no session / write /
 * routine / tester-present.
 *
 *   const t = new Tpms(link, { ecu: 0x29, config: spec.config.tpms });
 *   const kind = t.next(Date.now());          // 'block' | 'life' | 'status' | null
 *   if (kind) await t.read(kind);
 *   const view = t.snapshot({ linkDown: false });
 *   view.wheels.FL -> { position, sensorId, pressureBar, tempC, targetBar, battery, state, comm }
 *
 * Sources (exact layouts from the RDC/TPMS description):
 *   DC98/DC99/DC9A/DC9B  24 bytes: sensor id (u32), position (u8; 0 FL, 1 FR, 2 RL, 3 RR),
 *                        pressure u16/1000 bar, temperature u8-50 deg C, target u16/1000 bar,
 *                        good telegrams, yield, RSSI, remaining life, electronics status,
 *                        hard warning, position changed, no-telegram x5s, maker/send/type enums.
 *   DCD9                 8 x 9 bytes: sensor id (u32), pressure u16/1000 bar, remaining life u16,
 *                        rx counter (255 = invalid). Matched by id, never by order.
 *   DAF0                 4 x 45 bytes at 14, 59, 104, 149: sensor id (u32), battery status
 *                        (TAB_RF_BATTERIE_STATUS) at +8, RSSI +11, current position
 *                        (TAB_WU_POSITION) +18, electronics status (TAB_WU_STATUS) +20,
 *                        warnings +21.
 *
 * The tyre-card BAT value comes from DC98..DC9B STAT_RESTLEBENSDAUER_WERT (offset 15, u16):
 * raw 0..10 in 10 % steps, 10 = 100 % (verified against ISTA). Any other raw value, a missing
 * block or an invalid wheel gives BAT --. DAF0's battery enum stays a separate field and is
 * never used as a percentage (raw 0x0A is unavailable, not 10 %).
 *
 * Mapping uses the real position and unique sensor-id matches only. The DID order and the
 * DCD9 group order never decide a wheel. Invalid / duplicate positions fall back to DAF0's
 * AKTUELLE_POSITION plus the sensor id; still ambiguous -> UNAVAILABLE, never guessed.
 */
const { DidReader } = require('./kit/dids');

const ECU = 0x29;
const POSITIONS = ['FL', 'FR', 'RL', 'RR'];
const BLOCKS = ['DC98', 'DC99', 'DC9A', 'DC9B'];
// TAB_WU_POSITION: 0 FL, 1 FR, 2 RL, 3 RR, 4 known (not one position), 5..9 unknown, 0xFF invalid
const POSITION_INVALID_FROM = 4;
// TAB_RF_BATTERIE_STATUS
const BATTERY_OK = 0x11, BATTERY_CRITICAL = 0x01, BATTERY_FULL = 0x10, BATTERY_INVALID = 0xFF;

const num = (x) => typeof x === 'number' && isFinite(x);
const u16 = (b, o) => (b[o] << 8) | b[o + 1];
const u32 = (b, o) => b[o] * 0x1000000 + b[o + 1] * 0x10000 + b[o + 2] * 0x100 + b[o + 3];

function validId(id) { return num(id) && id > 0 && id !== 0xFFFFFFFF; }
function idText(id) { return validId(id) ? id.toString(16).toUpperCase().padStart(8, '0') : null; }

/** One DC98..DC9B block's 24 data bytes, or null when the reply is shorter. */
function decodeBlock(bytes) {
    if (!bytes || bytes.length < 24) return null;
    const pressureRaw = u16(bytes, 5), targetRaw = u16(bytes, 8), tempRaw = bytes[7];
    return {
        id: u32(bytes, 0),
        position: bytes[4],
        pressureRaw,
        pressureBar: pressureRaw === 0xFFFF ? null : pressureRaw / 1000,
        tempRaw,
        tempC: tempRaw === 0xFF ? null : tempRaw - 50,
        targetRaw,
        targetBar: targetRaw === 0xFFFF ? null : targetRaw / 1000,
        goodTelegrams: u16(bytes, 10),
        yield: bytes[12],
        rssi: u16(bytes, 13),
        remainingLife: u16(bytes, 15),
        electronics: bytes[17],
        hardWarning: bytes[18],
        posChanged: bytes[19],
        noTelegram: bytes[20],
        maker: bytes[21],
        sendMode: bytes[22],
        telegramType: bytes[23],
    };
}

/** DCD9's 8 groups of 9 bytes, in the reply's order (the order is never a wheel order). */
function decodeLife(bytes) {
    if (!bytes || bytes.length < 72) return null;
    const out = [];
    for (let i = 0; i < 8; i++) {
        const o = i * 9, rx = bytes[o + 8];
        out.push({
            slot: i,
            id: u32(bytes, o),
            pressureRaw: u16(bytes, o + 4),
            pressureBar: u16(bytes, o + 4) === 0xFFFF ? null : u16(bytes, o + 4) / 1000,
            remainingLife: u16(bytes, o + 6),
            rxCounter: rx,
            rxInvalid: rx === 0xFF,
        });
    }
    return out;
}

/** DAF0's 4 groups of 45 bytes at bases 14, 59, 104, 149. */
function decodeStatus(bytes) {
    if (!bytes || bytes.length < 194) return null;
    const out = [];
    [14, 59, 104, 149].forEach((base, slot) => {
        out.push({
            slot,
            id: u32(bytes, base),
            batteryRaw: bytes[base + 8],
            rssi: bytes[base + 11],
            position: bytes[base + 18],
            electronics: bytes[base + 20],
            warnings: bytes[base + 21],
        });
    });
    return out;
}

/**
 * The battery enum (TAB_RF_BATTERIE_STATUS) as text and a level. It never invents a number:
 * 0x11 (OK) has no percentage and is NOT 100 %, 0x00 / 0xFF / reserved are unavailable (never 0 %),
 * 0x01 is "<=10%" and CRITICAL (not the number 10).
 */
function batteryInfo(raw, lowPct, criticalPct) {
    const low = lowPct == null ? 20 : lowPct, critical = criticalPct == null ? 10 : criticalPct;
    if (raw === BATTERY_OK) return { text: 'OK', level: 'ok', pct: null, raw, available: true };
    if (raw === BATTERY_CRITICAL) return { text: '\u226410%', level: 'critical', pct: null, raw, available: true };
    if (raw >= 0x02 && raw <= 0x09) {
        const pct = raw * 10;
        const level = pct <= critical ? 'critical' : pct <= low ? 'low' : 'ok';
        return { text: pct + '%', level, pct, raw, available: true };
    }
    if (raw === BATTERY_FULL) return { text: '100%', level: 'ok', pct: 100, raw, available: true };
    return { text: null, level: 'unavailable', pct: null, raw, available: false };
}

/**
 * DC98..DC9B STAT_RESTLEBENSDAUER_WERT as a percentage: raw 0..10 in 10 % steps (10 = 100 %).
 * Anything else (missing, >10, 0xFFFF, non-integer) is unavailable, never a guessed 0 %.
 */
function lifeInfo(raw, lowPct, criticalPct) {
    const low = lowPct == null ? 20 : lowPct, critical = criticalPct == null ? 10 : criticalPct;
    if (!num(raw) || raw < 0 || raw > 10 || raw % 1 !== 0) {
        return { text: null, level: 'unavailable', pct: null, raw: num(raw) ? raw : null, available: false };
    }
    const pct = raw * 10;
    const level = pct <= critical ? 'critical' : pct <= low ? 'low' : 'ok';
    return { text: pct + '%', level, pct, raw, available: true };
}

/** Fresh items by id; an id that appears twice is ambiguous and left out entirely. */
function uniqueById(list) {
    const map = new Map(), dup = new Set();
    (list || []).forEach((x) => {
        if (!validId(x.id)) return;
        if (map.has(x.id)) dup.add(x.id); else map.set(x.id, x);
    });
    dup.forEach((id) => map.delete(id));
    return map;
}

/** One sensor id per wheel position from items that carry a valid position; duplicates are not used. */
function positionsOf(list, getPos) {
    const slots = [[], [], [], []];
    (list || []).forEach((x) => {
        const p = getPos(x);
        if (p >= 0 && p < POSITION_INVALID_FROM) slots[p].push(x);
    });
    return slots.map((a) => (a.length === 1 ? a[0] : null));
}

function emptyWheel(pos, state) {
    const st = state || 'UNAVAILABLE';
    return {
        position: pos, sensorId: null, idText: null,
        pressureBar: null, targetBar: null, tempC: null,
        battery: { text: null, level: 'unavailable', pct: null, raw: null, available: false },
        batteryLife: { text: null, level: 'unavailable', pct: null, raw: null, available: false },
        state: st, comm: st === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'NO COMMUNICATION',
    };
}

/**
 * Map the stored sources to FL / FR / RL / RR.
 *  - DC blocks first: their STAT_RAD_POSITION_NR must be valid and unique, posChanged invalidates it;
 *  - otherwise DAF0's AKTUELLE_POSITION + sensor id (again unique) picks the wheel;
 *  - still ambiguous / no id -> UNAVAILABLE.
 * DCD9 and DAF0 are joined by sensor id, never by group order.
 */
function mapWheels(sources, opts) {
    const o = opts || {};
    const now = o.now == null ? Date.now() : o.now;
    const staleMs = o.staleMs == null ? 15000 : o.staleMs;
    const slowStaleMs = o.slowStaleMs == null ? 90000 : o.slowStaleMs;
    const lowPct = o.lowPct == null ? 20 : o.lowPct;
    const criticalPct = o.criticalPct == null ? 10 : o.criticalPct;
    const noTelegramSec = o.noTelegramSec == null ? 60 : o.noTelegramSec;
    const out = {};
    POSITIONS.forEach((p) => { out[p] = emptyWheel(p); });
    if (o.linkDown) return { wheels: out, linkDown: true };

    const blocks = (sources && sources.blocks) || [];
    const lifeFresh = sources && sources.life && now - sources.life.t <= slowStaleMs ? sources.life.groups : [];
    const statusFresh = sources && sources.status && now - sources.status.t <= slowStaleMs ? sources.status.groups : [];

    const blockById = uniqueById(blocks.map((b) => Object.assign({ t: b.t }, b.data)));
    const lifeById = uniqueById(lifeFresh);
    const statusById = uniqueById(statusFresh);
    // unique ids across all blocks: a sensor id may not stand for two wheels
    const blockIdCount = new Map();
    blocks.forEach((b) => {
        const id = b.data && b.data.id;
        if (validId(id)) blockIdCount.set(id, (blockIdCount.get(id) || 0) + 1);
    });
    const blockUnique = (id) => blockIdCount.get(id) === 1;

    const primary = positionsOf(blocks.filter((b) => {
        const d = b.data || {};
        return validId(d.id) && blockUnique(d.id) && !d.posChanged;
    }), (b) => b.data.position).map((b) => (b ? b.data.id : null));
    const fallback = positionsOf(statusFresh.filter((g) => validId(g.id) && statusById.has(g.id)),
        (g) => g.position).map((g) => (g ? g.id : null));

    POSITIONS.forEach((pos, i) => {
        const wheel = out[pos];
        const id = primary[i] != null ? primary[i] : fallback[i];
        if (!validId(id)) return;
        const block = blockById.get(id), life = lifeById.get(id), status = statusById.get(id);
        if (!block && !life && !status) return;
        const blockFresh = !!block && now - block.t <= staleMs;
        const data = blockFresh ? block : null;

        // A fresh DC block is the authority for communication. DAF0's "Fehlt" and DCD9's
        // invalid receive counter describe their own source, not a current RDC telegram: a
        // sensor that answered the live block must not be shown as NO COMMUNICATION because
        // one of those slow/partial sources is missing. Without a fresh DC block, DAF0/DCD9
        // decide as before. Battery stays independent (see below).
        let critical = false, invalid = false, unknown = false;
        if (block && !blockFresh) unknown = true;            // local read age only: current RF state unknown
        if (data) {
            // DC98's own TAB_RDC_RE_STATUS is authoritative while the block is fresh.
            const e = data.electronics;
            if (e === 0x01 || e === 0x03) unknown = true;      // mute / data not received (stored status)
            else if (e === 0x02) critical = true;             // defect
            // 0xFF is "invalid" for TAB_RDC_RE_STATUS only; it does not invalidate the wheel fields.
            if (data.hardWarning === 0x01) critical = true;    // hard warning active
            else if (data.hardWarning === 0x03) unknown = true; // gateway / antenna fault (stored status)
            else if (data.hardWarning === 0x04) critical = true; // soft warning
            else if (data.hardWarning === 0xFF) invalid = true;
            if (data.noTelegram * 5 >= noTelegramSec) unknown = true; // historical failure counter, not live proof
            // DAF0 may still add severity (Defekt/Gestoert), but its Fehlt/unknown/invalid
            // status and DCD9's rxInvalid must not override the live DC communication.
            if (status) {
                const se = status.electronics;
                if (se === 0x02 || se === 0x04) critical = true;
            }
        } else {
            // No fresh DC block: DAF0's TAB_WU_STATUS and DCD9's receive counter decide.
            if (status) {
                const se = status.electronics;
                if (se === 0x01) unknown = true;              // Fehlt (stored status)
                else if (se === 0x02 || se === 0x04) critical = true; // Defekt / Gestoert
                else if (se === 0x03) invalid = true;         // Unbekannt
                else if (se === 0xFF) invalid = true;
            }
            if (life && life.rxInvalid) unknown = true;
        }
        const elec = data ? data.electronics : status ? status.electronics : null;

        let pressureBar = data && num(data.pressureBar) ? data.pressureBar
            : life && num(life.pressureBar) ? life.pressureBar : null;
        const targetBar = data && num(data.targetBar) ? data.targetBar : null;
        const tempC = data && num(data.tempC) ? data.tempC : null;
        // Battery is its own state: DAF0's enum can be valid while communication is not, and
        // vice versa. A missing/invalid DAF0 is BAT --, never 0 %.
        const battery = !invalid && status ? batteryInfo(status.batteryRaw, lowPct, criticalPct)
            : { text: null, level: 'unavailable', pct: null, raw: status ? status.batteryRaw : null, available: false };
        // BAT on the card is the DSC block's STAT_RESTLEBENSDAUER_WERT, never DAF0's battery enum.
        // Only a fresh DC block decides BAT: DAF0, hardWarning and wheel state do not affect it.
        const batteryLife = data ? lifeInfo(data.remainingLife, lowPct, criticalPct)
            : { text: null, level: 'unavailable', pct: null, raw: null, available: false };

        let state;
        if (invalid) { state = 'UNAVAILABLE'; pressureBar = null; }
        else if (critical || battery.level === 'critical') state = 'CRITICAL';
        else if (battery.level === 'low') state = 'LOW';
        else if (unknown) state = 'UNKNOWN';
        else if (!data && !life) state = 'UNAVAILABLE';       // only DAF0 (battery) left: no live wheel data
        else state = 'OK';

        wheel.sensorId = id;
        wheel.idText = idText(id);
        wheel.pressureBar = pressureBar;
        wheel.targetBar = targetBar;
        wheel.tempC = tempC;
        wheel.battery = battery;
        wheel.batteryLife = batteryLife;
        wheel.state = state;
        wheel.comm = state === 'UNAVAILABLE' ? 'UNAVAILABLE'
            : unknown ? 'UNKNOWN' : 'OK';
        wheel.electronics = elec;
        wheel.warnings = status ? status.warnings : null;
        wheel.rawBattery = status ? status.batteryRaw : null;
        wheel.lifeRaw = life ? life.remainingLife : null;
    });
    return { wheels: out, linkDown: false };
}

class Tpms {
    constructor(link, opts) {
        const o = opts || {}, c = o.config || {};
        this.ecu = o.ecu != null ? o.ecu : c.ecu != null ? c.ecu : ECU;
        this.blocksDids = (c.blocks || BLOCKS).slice();
        this.lifeDid = c.life || 'DCD9';
        this.statusDid = c.status || 'DAF0';
        this.liveMs = c.liveMs == null ? 2000 : c.liveMs;
        this.slowMs = c.slowMs == null ? 30000 : c.slowMs;
        this.staleMs = c.staleMs == null ? 15000 : c.staleMs;
        this.slowStaleMs = c.slowStaleMs == null ? 90000 : c.slowStaleMs;
        this.lowPct = c.lowPct == null ? 20 : c.lowPct;
        this.criticalPct = c.criticalPct == null ? 10 : c.criticalPct;
        this.noTelegramSec = c.noTelegramSec == null ? 60 : c.noTelegramSec;
        this.slowOffsetMs = c.slowOffsetMs == null ? Math.round(this.slowMs / 2) : c.slowOffsetMs;
        this.statusTimeoutMs = c.statusTimeoutMs == null ? 6000 : c.statusTimeoutMs;
        this.retryMs = c.retryMs == null ? 30000 : c.retryMs;
        this.rd = new DidReader(link, { ecu: this.ecu });
        this.blocks = {};             // did -> { t, data }
        this.life = null;             // { t, groups }
        this.status = null;           // { t, groups }
        this.fastIdx = 0;
        // never read yet: -Infinity keeps a read at timestamp 0 valid (tests) while making it due now
        this.fastAt = -Infinity; this.lifeAt = -Infinity; this.statusAt = -Infinity;
        this.fail = {}; this.nextTry = {};
        this.anyAt = 0;
    }

    /** When a source is due: blocks on liveMs; DCD9/DAF0 on slowMs, offset from each other. */
    dueAt(kind, last) {
        if (kind === 'block') return last + this.liveMs;
        if (last === -Infinity) {
            // DAF0 first; DCD9 half a slow period after it, so the two slow sources never run back to back
            return kind === 'life' && this.statusAt !== -Infinity ? this.statusAt + this.slowOffsetMs : -Infinity;
        }
        return last + this.slowMs;
    }

    /** The request that is due now: one at a time, slow sources staggered by their own cadence. */
    next(now) {
        now = now == null ? Date.now() : now;
        const due = (kind, last) => Math.max(this.dueAt(kind, last), this.nextTry[kind] || 0);
        if (due('status', this.statusAt) <= now) return 'status';
        if (due('life', this.lifeAt) <= now) return 'life';
        if (due('block', this.fastAt) <= now) return 'block';
        return null;
    }

    /** Milliseconds until the next request is due (0 when one is due now). */
    msUntil(now) {
        now = now == null ? Date.now() : now;
        const due = (kind, last) => Math.max(this.dueAt(kind, last), this.nextTry[kind] || 0);
        return Math.max(0, Math.min(due('status', this.statusAt), due('life', this.lifeAt), due('block', this.fastAt)) - now);
    }

    /** True once any TPMS reply has been received (even if it is stale now). */
    hasData() { return this.anyAt > 0; }

    parseHex(s) { return String(s || '').trim() ? String(s).trim().split(/\s+/).map((x) => parseInt(x, 16)) : []; }

    /**
     * Read one source: a DC block, DCD9 or DAF0. One UDS 0x22 request through the existing
     * DidReader / link. Updates the source's timestamp and failure back-off.
     */
    async read(kind, now) {
        now = now == null ? Date.now() : now;
        let did, timeoutMs = 4000;
        if (kind === 'block') {
            if (!this.blocksDids.length) return null;
            did = this.blocksDids[this.fastIdx % this.blocksDids.length];
            this.fastIdx = (this.fastIdx + 1) % this.blocksDids.length;
        } else if (kind === 'life') did = this.lifeDid;
        else if (kind === 'status') { did = this.statusDid; timeoutMs = this.statusTimeoutMs; }
        else return null;

        const cand = { did, bytes: 1, at: 0, timeoutMs };
        let ok = false, why = '';
        try { ok = (await this.rd.read(cand)) !== null; } catch (e) { why = String(e.message || e); }
        const raw = this.rd.raws[this.rd.key(cand)];
        if (raw && raw.why) why = raw.why;
        const data = ok && raw && raw.bytes ? this.parseHex(raw.bytes).slice(3) : null;
        const t = now;

        let groups = null, stored = false;
        if (data) {
            if (kind === 'block') { const d = decodeBlock(data); if (d) { this.blocks[did] = { t, data: d }; stored = true; } }
            else if (kind === 'life') { groups = decodeLife(data); if (groups) { this.life = { t, groups }; stored = true; } }
            else if (kind === 'status') { groups = decodeStatus(data); if (groups) { this.status = { t, groups }; stored = true; } }
        }
        // a short but positive reply is a failed read (not a value)
        if (ok && !stored) why = why || 'reply too short';

        if (kind === 'block') this.fastAt = t;
        else if (kind === 'life') this.lifeAt = t;
        else this.statusAt = t;

        if (stored) {
            this.anyAt = t;
            this.fail[kind] = 0;
            this.nextTry[kind] = 0;
        } else {
            this.fail[kind] = (this.fail[kind] || 0) + 1;
            this.nextTry[kind] = this.fail[kind] >= 3 ? t + this.retryMs : 0;
        }
        return { ok: stored, did, bytes: data, why: stored ? '' : why, kind };
    }

    /** The current wheel view, with staleness applied. linkDown => every diagnostic field UNAVAILABLE. */
    snapshot(opts) {
        const o = opts || {};
        return mapWheels({
            blocks: Object.keys(this.blocks).map((did) => ({ did, t: this.blocks[did].t, data: this.blocks[did].data })),
            life: this.life, status: this.status,
        }, {
            now: o.now, linkDown: o.linkDown, staleMs: this.staleMs, slowStaleMs: this.slowStaleMs,
            lowPct: this.lowPct, criticalPct: this.criticalPct, noTelegramSec: this.noTelegramSec,
        });
    }
}

module.exports = {
    ECU, POSITIONS, BLOCKS, batteryInfo, lifeInfo,
    decodeBlock, decodeLife, decodeStatus, mapWheels, idText, validId, Tpms,
};

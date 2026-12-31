'use strict';
/**
 * mhd.js - what an MHD-tuned DME has set right now (the exhaust flap, the engine map), read from its memory, and the
 * tune's name. Reads only; the commands are in real_adapters.js (flap) and tune.js.
 *
 *   23 24 <address, 4 bytes> 00 01  ->  63 <value>       DME 0x12
 *
 * The addresses are for DME software 5C64 and 5D55, so its software list (22 F1 01) has to name one of the two before
 * anything is read: elsewhere the bytes would mean something else.
 *
 *   31 01 02 05 <the calibration's 8 bytes in 22 F1 01>  ->  71 01 02 05 ...   its info text, the tune's name in the
 *                                                                              last 64 bytes
 *   'b58o1 v2.4 stg1 91_95 - 93 100 - 91 60 - 91 80-1'   an MHD multi-map: the fuel of map 1, then fuel and power in %
 *                                                         of maps 2 to 4
 *   anything else is the name of a single map or of a custom tune's file
 */
const DME = 0x12;
const ADDRESS = { flap: 0xB00060E5, map: 0xB00060FD };
const HIGHEST = { flap: 2, map: 3 };            // flap 0 OEM, 1 open, 2 closed; map 0..3 = map 1..4
const ROM_IDS = ['0800005C64', '0800005D55'];   // class 08 (program) + software id
const TIMEOUT_MS = 1500;
const LIST_AT = 20, ENTRY = 8, CALIBRATION = 0x0D;      // 22 F1 01: 8-byte entries (class, id, version) from byte 20
const NAME_LEN = 64;
const NOT_NOW = [0x21, 0x22];                   // busy, conditions not correct
const FUEL = { 91: '91 oct / 95 RON', 93: '93 oct / 98 RON', 95: '95 oct / 102 RON', a91: 'ACN 91 / C 94' };

const fuel = (s) => FUEL[s.split('_')[0]] || s;

/** the tune's name -> { maps: [{ fuel, power }] } (MHD multi-map), { name } or null (no name in it) */
function parseTune(text) {
    const name = text.replace(/\0[^]*$/, '').trim();
    if (name.length < 3 || /[^\x20-\x7e]|^#|___/.test(name)) return null;      // BMW's own info text, or none
    const parts = name.split(' - '), others = parts.slice(1).map((p) => /^(\S+) (\d{1,3})(-\d+)?$/.exec(p));
    if (parts.length === 4 && others.every(Boolean)) {
        return { maps: [{ fuel: fuel(parts[0].split(' ').pop()), power: 100 }].concat(others.map((m) => ({ fuel: fuel(m[1]), power: Number(m[2]) }))) };
    }
    return { name: name.replace(/\.bin$/i, '') };
}

/** The calibration's 8 bytes (class, id, version) in the DME's software list (22 F1 01), or null. */
function calibrationEntry(reply) {
    let entry = null;
    for (let i = LIST_AT; i + ENTRY <= reply.length; i += ENTRY) if (reply[i] === CALIBRATION) entry = reply.slice(i, i + ENTRY);
    return entry;
}

class MhdMemory {
    constructor(link) {
        this.link = link;
        this._queue = Promise.resolve();
        this.forget();
    }

    /** the DME may have been flashed since: everything about its software is asked again */
    forget() {
        this.known = null;                      // the DME runs one of ROM_IDS; null: it has not said yet
        this.calibration = null;                // its entry in the software list
        this.info = undefined;                  // what tune() gives
    }

    /** The tune's name as parseTune() gives it, asked once; undefined: the DME has not said yet. */
    tune() {
        const p = this._queue.then(() => this._tune()).catch((e) => {
            if (this.link.log) this.link.log.warn('MHD tune name: ' + String(e && e.message || e));
        }).then(() => this.info);
        this._queue = p;
        return p;
    }

    async _tune() {
        if (this.info !== undefined || !this.link.available || !(await this._knownRom())) return;
        if (!this.calibration) { this.info = null; return; }
        const r = await this.link.diag.physical(DME, 0x31, [0x01, 0x02, 0x05].concat(this.calibration), TIMEOUT_MS,
            (u) => (u[0] === 0x71 && u[1] === 0x01 && u[2] === 0x02 && u[3] === 0x05) || (u[0] === 0x7F && u[1] === 0x31));
        if (!r || (r[0] === 0x7F && NOT_NOW.indexOf(r[2]) >= 0)) return;
        this.info = r[0] === 0x71 && r.length > NAME_LEN ? parseTune(Buffer.from(r.slice(-NAME_LEN)).toString('latin1')) : null;
        // (never the name itself: a custom file's can hold its owner's name or VIN, and logs get posted)
        if (this.link.log) this.link.log.info('MHD tune: ' + (!this.info ? 'no name' : this.info.maps ? 'multi-map' : 'a name'));
    }

    /** 'flap' | 'map' -> its value, or null (no answer, refused, other software, a value out of range). */
    read(name) {
        // one at a time: a 63 reply does not say which address it is for
        const p = this._queue.then(() => this._read(name)).catch((e) => {
            this.link.log && this.link.log.warn('MHD ' + name + ' read: ' + String(e && e.message || e));
            return null;
        });
        this._queue = p;
        return p;
    }

    async _read(name) {
        if (!this.link.available || !(await this._knownRom())) return null;
        const a = ADDRESS[name];
        const r = await this.link.diag.physical(DME, 0x23, [0x24, a >>> 24, (a >>> 16) & 0xFF, (a >>> 8) & 0xFF, a & 0xFF, 0x00, 0x01],
            TIMEOUT_MS, (u) => (u[0] === 0x63 && u.length === 2) || (u[0] === 0x7F && u[1] === 0x23));
        return r && r[0] === 0x63 && r[1] <= HIGHEST[name] ? r[1] : null;
    }

    async _knownRom() {
        if (this.known === null) {
            // (a refusal is not taken: it does not say which 22 it is for, and others are asked at the same time)
            const r = await this.link.diag.physical(DME, 0x22, [0xF1, 0x01], TIMEOUT_MS,
                (u) => u[0] === 0x62 && u[1] === 0xF1 && u[2] === 0x01);
            if (r) {
                const list = Buffer.from(r).toString('hex').toUpperCase();
                this.known = ROM_IDS.some((id) => list.indexOf(id) >= 0);
                this.calibration = calibrationEntry(r);
                if (!this.known && this.link.log) this.link.log.info('MHD: other DME software than 5C64 / 5D55, its settings are not read');
            }
        }
        return this.known;
    }
}

/** The link's one reader, shared by the flap and the map so their reads never overlap. */
function mhdMemory(link) {
    if (!link.mhdMemory) link.mhdMemory = new MhdMemory(link);
    return link.mhdMemory;
}

module.exports = { mhdMemory, parseTune, calibrationEntry };

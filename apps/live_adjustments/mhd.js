'use strict';
/**
 * mhd.js - what an MHD-tuned DME has set right now (the exhaust flap, the engine map), read from its memory. Reads
 * only; the commands are in real_adapters.js (flap) and tune.js.
 *
 *   23 24 <address, 4 bytes> 00 01  ->  63 <value>       DME 0x12
 *
 * The addresses are for DME software 5C64 and 5D55, so its software list (22 F1 01) has to name one of the two before
 * anything is read: elsewhere the bytes would mean something else.
 */
const DME = 0x12;
const ADDRESS = { flap: 0xB00060E5, map: 0xB00060FD };
const HIGHEST = { flap: 2, map: 3 };            // flap 0 OEM, 1 open, 2 closed; map 0..3 = map 1..4
const ROM_IDS = ['0800005C64', '0800005D55'];   // class 08 (program) + software id
const TIMEOUT_MS = 1500;

class MhdMemory {
    constructor(link) {
        this.link = link;
        this.known = null;                      // the DME runs one of ROM_IDS; null: it has not said yet
        this._queue = Promise.resolve();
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

module.exports = { mhdMemory };

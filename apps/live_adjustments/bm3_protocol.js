'use strict';
// BM3 CustomROM controls on the DME, from BM3 Live by ezl0l (idrive7-apps PR #29).

const { calibrationEntry } = require('./mhd');

const DME = 0x12;
const HEAD_UNIT = 0xF2, EXTERNAL = 0xF4;           // tester addresses: the head unit's own, bootmod3's app's
const MARKER_SIZE = 0xFF;
const DIRECT_PIECES = [MARKER_SIZE, 0x40, 0x10];   // 0x23 read sizes tried for the marker, largest first

function addressBytes(value) {
    if (typeof value !== 'string' || !/^[0-9A-Fa-f]{8}$/.test(value)) throw new Error('invalid 32-bit address');
    return Array.from(Buffer.from(value, 'hex'));
}

const hex = (b) => b.toString(16).toUpperCase().padStart(2, '0');

/** The reply if it is the positive one, else an error: nrc on it when the DME refused, silent when it did not answer. */
function positive(reply, sid, prefix) {
    if (!reply) throw Object.assign(new Error('DME did not answer'), { silent: true });
    if (reply[0] === 0x7F) throw Object.assign(new Error('DME rejected ' + hex(sid) + ': NRC ' + hex(reply[2])), { nrc: reply[2] });
    const want = [sid + 0x40].concat(prefix || []);
    if (want.some((b, i) => reply[i] !== b)) throw new Error('unexpected DME response: ' + Buffer.from(reply).toString('hex').toUpperCase());
    return reply;
}

// Where "~|~" may end the binary block: 68 (64-byte block, G22 and others), 84 (80-byte block, G05 B58 with
// R4C9F4P03, 2026-11: "BM3_" + 80 bytes + "~|~" + 14 "_" + "#R4C9F4P03KISY0" + NUL, the "#" at byte 101).
const BINARY_DELIMITERS = [68, 84];

function binaryMarkerTag(data) {
    // MG1 markers put a binary block between BM3_ and ~|~, then "_"s, "#" and the ROM token.
    if (data.length !== MARKER_SIZE || data.subarray(0, 4).toString('latin1') !== 'BM3_') return null;
    for (const at of BINARY_DELIMITERS) {
        if (data.subarray(at, at + 3).toString('latin1') !== '~|~') continue;
        const match = /^_+#([A-Z0-9]+)\x00/.exec(data.subarray(at + 3).toString('latin1'));
        if (match) return match[1];
    }
    return null;
}

// The S58 tag: "#" + ROM (9) + build (5) + "_" (the car's chassis / drive / market follow).
const S58_TAG = /#([A-Z0-9]{9})[A-Z0-9]{5}_[A-Z0-9]/g;
function hashMarkerTag(data) {
    // S58 marker (G87 M2, issue #175): "BM3_", a binary block, then the tag. The block's bytes can be anything, a "#"
    // too (in one car of three), so the tag is known by its shape, and there must be one.
    const text = data.toString('latin1');
    if (data.length !== MARKER_SIZE || !text.startsWith('BM3_')) return null;
    const tags = [];
    text.replace(S58_TAG, (all, rom) => { tags.push(rom); return all; });
    return tags.length === 1 ? tags[0] : null;
}

/** What the marker's bytes look like, for the app's log when no ROM is found in them: how they start, how many are
 * neither 00 nor FF, and the readable words of 6 characters or more (never the binary block). */
function describe(data) {
    const words = (data.toString('latin1').match(/[A-Z0-9_#~|.-]{6,}/g) || []).map((w) => w.replace(/_{4,}/g, '___')).join(' ');
    const used = Array.from(data).filter((b) => b !== 0 && b !== 0xFF).length;
    return 'starts ' + data.slice(0, 4).toString('hex').toUpperCase() + ', ' + used + ' of ' + data.length + ' bytes used, words: ' + (words.slice(0, 160) || 'none');
}

function markerData(reply) {
    positive(reply, 0x22, [0xF3, 0x01]);
    return Buffer.from(reply.slice(3));
}

function markerRom(reply, profiles) { return markerDataRom(markerData(reply), profiles); }

/** The ROM key in the marker's 255 bytes, however they were read. */
function markerDataRom(data, profiles) {
    if (data.length !== MARKER_SIZE) throw new Error('marker length ' + data.length + '/' + MARKER_SIZE);
    const text = data.toString('latin1');
    const tag = binaryMarkerTag(data);
    if (tag) {
        // The captured MG1 token appends five build characters: R4C9H5V02OKLX0.
        const keys = Object.keys(profiles || {}).filter((key) => tag.indexOf(key) === 0 &&
            /^[A-Z0-9]{5}$/.test(tag.slice(key.length)));
        if (keys.length !== 1) throw new Error('BM3 ROM key not uniquely matched in binary marker');
        return keys[0];
    }
    const rom = hashMarkerTag(data);
    if (rom) {
        if (!Object.prototype.hasOwnProperty.call(profiles || {}, rom)) throw new Error('BM3 ROM ' + rom + ' has no profile');
        return rom;
    }
    if (data.indexOf(Buffer.from('BM3_R')) < 0) {
        const e = new Error('BM3 CustomROM marker absent');
        e.seen = describe(data);
        throw e;
    }
    const keys = Object.keys(profiles || {}).filter((key) => text.includes('#' + key));
    if (keys.length !== 1) throw new Error('BM3 ROM key not uniquely matched in marker');
    return keys[0];
}

class Bm3Protocol {
    constructor(diag, profiles, config, log) {
        this.diag = diag;
        this.profiles = profiles;
        this.config = config || {};
        this.log = log || { info() {} };
        this.tester = HEAD_UNIT;     // who asks for the marker and the memory
        this.rom = null;
        this.profile = null;
        this._last = Promise.resolve();
    }

    /** One request at a time: a 0x63 reply carries no address, so two 0x23 reads in flight could
     * take each other's answers.
     * opts: tester, timeoutMs, positiveOnly (a refusal is not taken: for a 22 others ask at the same time, as a refusal
     * does not say which it is for). */
    request(sid, data, prefix, opts) {
        const r = this._last.then(() => this._request(sid, data, prefix, opts || {}));
        this._last = r.catch(() => {});
        return r;
    }

    async _request(sid, data, prefix, opts) {
        if (!this.diag.available) throw new Error('MGU diagnostic transport unavailable');
        const reply = await this.diag.physical(DME, sid, data, opts.timeoutMs || 4500,
            (u) => (u[0] === sid + 0x40 && (prefix || []).every((b, i) => u[i + 1] === b))
                || (!opts.positiveOnly && u[0] === 0x7F && u[1] === sid),
            opts.tester === EXTERNAL ? { source: EXTERNAL } : undefined);
        return positive(reply, sid, prefix);
    }

    /**
     * The ROM, from the marker. Some CustomROMs refuse the reads other cars allow (a G29 B58, a G20 B46 and a G82 S58:
     * 2C NRC 33, 23 NRC 10), so there is more than one way to it, each asked as the head unit first and then as the
     * external tester bootmod3's own app is. No answer to the head unit's marker reads, or a marker without a known ROM,
     * is an error at once.
     */
    async identify() {
        this.profile = null;
        this.rom = null;
        const addr = addressBytes(this.config.bm3MarkerAddress);
        const refused = [];
        let data = null;
        for (const tester of [HEAD_UNIT, EXTERNAL]) {
            const said = [];
            this.tester = tester;
            try {
                data = await this._readMarkerDid(addr, said) || await this._readMarkerDirect(addr, said) || await this._readInfoText(said);
            } catch (e) {
                said.push(e.message);
                if (tester === HEAD_UNIT) { this.log.info('BM3 marker as F2: ' + said.join(', ')); throw e; }
            }
            if (said.length) refused.push(hex(tester) + ' (' + said.join(', ') + ')');
            if (data) break;
        }
        if (refused.length) this.log.info('BM3 marker ' + (data ? 'read as ' + hex(this.tester) : 'not read') + ', refused to ' + refused.join(' and '));
        if (!data) { this.tester = HEAD_UNIT; throw new Error('DME rejected the marker reads'); }
        const rom = markerDataRom(data, this.profiles);
        const profile = this.profiles[rom];
        if (!profile || !profile.mapSwActAddr || profile.rom !== rom) throw new Error('BM3 profile unavailable');
        this.rom = rom;
        this.profile = profile;
        return { rom };
    }

    // The three ways to the marker: its 255 bytes, or null when the DME refuses (added to said).

    /** By a dynamic DID, as bootmod3's app does. */
    async _readMarkerDid(addr, said) {
        try {
            // Defining an existing dynamic DID appends entries; clear F301 before replacing it.
            const as = { tester: this.tester };
            await this.request(0x2C, [0x03, 0xF3, 0x01], [0x03, 0xF3, 0x01], as);
            await this.request(0x2C, [0x02, 0xF3, 0x01, 0x24].concat(addr, [0, MARKER_SIZE]), [0x02, 0xF3, 0x01], as);
            return markerData(await this.request(0x22, [0xF3, 0x01], [0xF3, 0x01], as));
        } catch (e) {
            if (e.nrc == null) throw e;
            said.push(e.message.replace(/^DME rejected /, ''));
            return null;
        }
    }

    /** By 0x23: in one read, else in pieces (a G82 S58 refused the 255-byte read with NRC 10, issue #170, while S58s
     * take the 1-byte map read). */
    async _readMarkerDirect(addr, said) {
        const base = addr.reduce((a, b) => a * 256 + b, 0);
        for (const piece of DIRECT_PIECES) {
            try {
                const parts = [];
                for (let at = 0; at < MARKER_SIZE; at += piece) {
                    const n = Math.min(piece, MARKER_SIZE - at), a = base + at;
                    const r = await this.request(0x23, [0x14, (a >>> 24) & 0xFF, (a >>> 16) & 0xFF, (a >>> 8) & 0xFF, a & 0xFF, n], [],
                        { tester: this.tester });
                    if (r.length !== n + 1) throw new Error('marker piece length ' + (r.length - 1) + '/' + n);
                    parts.push(Buffer.from(r.slice(1)));
                }
                return Buffer.concat(parts);
            } catch (e) {
                if (e.nrc == null) throw e;
                said.push('23 (' + piece + ' bytes)' + e.message.replace(/^DME rejected 23/, ''));
            }
        }
        return null;
    }

    /**
     * Out of the calibration's info text (BMW's 31 01 02 05, which bootmod3's app falls back to as well). BM3 writes its
     * marker into that text; the DME hands out 256 bytes that begin before the marker and end inside it, after the ROM.
     */
    async _readInfoText(said) {
        try {
            const entry = calibrationEntry(await this.request(0x22, [0xF1, 0x01], [0xF1, 0x01],
                { tester: this.tester, timeoutMs: 1500, positiveOnly: true }));
            if (!entry) { said.push('no calibration in F101'); return null; }
            const r = await this.request(0x31, [0x01, 0x02, 0x05].concat(entry), [0x01, 0x02, 0x05], { tester: this.tester });
            const text = Buffer.from(r.slice(4)), at = text.indexOf('BM3_');
            if (at < 0) { said.push('info text without a BM3 marker'); return null; }
            const data = Buffer.alloc(MARKER_SIZE, 0xFF);
            text.copy(data, 0, at);
            return data;
        } catch (e) {
            if (e.nrc == null && !e.silent) throw e;
            said.push(e.silent ? 'info text: no answer' : e.message.replace(/^DME rejected /, ''));
            return null;
        }
    }

    /** A read or write of the DME's memory. Refused to the head unit, it is asked again as the external tester, who is
     * kept once the DME takes it: a refused write has changed nothing. */
    async memory(sid, data, prefix) {
        const tester = this.tester;
        try {
            return await this.request(sid, data, prefix, { tester });
        } catch (e) {
            if (e.nrc == null || tester !== HEAD_UNIT) throw e;
            const read = sid === 0x23;
            try {
                const r = await this.request(sid, data, prefix, { tester: EXTERNAL, timeoutMs: read ? 1500 : undefined });
                this.tester = EXTERNAL;
                this.log.info('BM3 ' + e.message + ' as F2, taken as F4');
                return r;
            } catch (again) {
                this.log.info('BM3 ' + e.message + ' as F2, as F4: ' + again.message);
                throw again.silent && !read ? again : e;       // a write without an answer may have been taken
            }
        }
    }

    /** What a write left in the DME, or null when the DME does not let it be read. */
    async _readBack(read) {
        try {
            return await read();
        } catch (e) {
            if (e.nrc == null) throw e;
            this.log.info('BM3 not read back as ' + hex(this.tester) + ': ' + e.message);
            return null;
        }
    }

    ready() {
        if (!this.profile || !this.rom) throw new Error('DME/BM3 profile not verified');
    }

    memoryWriteService() {
        this.ready();
        const command = String(this.profile.wmbaCmd || '3d').toLowerCase();
        if (command !== '3d' && command !== '3e') throw new Error('unsupported BM3 memory-write command');
        return parseInt(command, 16);
    }

    async writeProfileMemory(address, bytes) {
        const sid = this.memoryWriteService();
        if (!Array.isArray(bytes) || !bytes.length || bytes.length > 0xFF) throw new Error('invalid memory-write data');
        const prefix = sid === 0x3E ? [0x3D] : [];
        return this.memory(sid, [0x14].concat(addressBytes(address), [bytes.length], bytes), prefix);
    }

    async currentMap() {
        this.ready();
        const addr = addressBytes(this.profile.mapSwActAddr);
        const r = await this.memory(0x23, [0x14].concat(addr, [0x01]), []);
        const slot = r[1];
        if (r.length !== 2 || slot > 3) throw new Error('invalid map readback');
        return slot;
    }

    /** Resolves true when the map was read back, false when the DME took it but does not let it be read. */
    async setMap(slot) {
        this.ready();
        if (!Number.isInteger(slot) || slot < 0 || slot > 3) throw new Error('invalid map selection');
        await this.writeProfileMemory(this.profile.mapSwActAddr, [slot, 0x01]);
        const actual = await this._readBack(() => this.currentMap());
        if (actual !== null && actual !== slot) throw new Error('map readback differs: ' + (actual + 1));
        return actual !== null;
    }

    async setFlap(mode) {
        const command = {
            open: [0x60, 0xFD, 0x03, 0x14, 0xFE],
            close: [0x60, 0xFD, 0x03, 0x23, 0x28],
            auto: [0x60, 0xFD, 0x00],
        }[mode];
        if (!command) throw new Error('invalid valve mode');
        await this.request(0x2F, command, command.slice(0, 3), { timeoutMs: 5500 });
        return mode;
    }

    async setAsd(enabled) {
        await this.request(0x2E, [0x5F, 0xFD, enabled ? 0x00 : 0x01], [0x5F, 0xFD], { timeoutMs: 8000 });
        return !!enabled;
    }

    burbleProfile() {
        this.ready();
        const table = this.profile.liveTuneTables && this.profile.liveTuneTables.KF_DZWMIN_SPORT_SOT;
        if (!table || !table.address || !this.profile.burbleActAddr) throw new Error('BM3 burble profile unavailable');
        const factor = Number(table.factor);
        if (!Number.isFinite(factor) || factor <= 0 || 12 * factor > 127) throw new Error('invalid BM3 burble factor');
        return {
            enableAddress: this.profile.burbleActAddr,
            timingAddress: table.address,
            factor,
        };
    }

    async readBurbles() {
        const p = this.burbleProfile();
        const enabled = await this.memory(0x23, [0x14].concat(addressBytes(p.enableAddress), [0x01]), []);
        const timing = await this.memory(0x23, [0x14].concat(addressBytes(p.timingAddress), [0x18]), []);
        if (enabled.length !== 2 || (enabled[1] !== 0 && enabled[1] !== 1) || timing.length !== 25) {
            throw new Error('invalid burble readback');
        }
        const values = Array.from(timing.slice(1));
        const byte = values[0];
        const signed = byte >= 128 ? byte - 256 : byte;
        const aggression = values.every((v) => v === byte) && signed <= 0 ? -signed / p.factor : null;
        return { enabled: enabled[1] === 1, timing: values, aggression };
    }

    /** Resolves like setMap(). */
    async setBurbles(aggression) {
        if (aggression !== null && (!Number.isInteger(aggression * 2) || aggression < 0 || aggression > 12)) {
            throw new Error('burble aggression must be 0 to 12 in 0.5 steps');
        }
        const p = this.burbleProfile();
        const enabled = aggression !== null;
        const value = enabled ? Math.trunc(-Math.abs(aggression * p.factor)) & 0xFF : 0x00;
        const timing = Array(24).fill(value);
        await this.writeProfileMemory(p.enableAddress, [enabled ? 1 : 0]);
        await this.writeProfileMemory(p.timingAddress, timing);
        const actual = await this._readBack(() => this.readBurbles());
        if (actual !== null && (actual.enabled !== enabled || actual.timing.some((b) => b !== value))) {
            throw new Error('burble readback differs from requested preset');
        }
        return actual !== null;
    }
}

module.exports = { Bm3Protocol, markerRom, addressBytes, positive };

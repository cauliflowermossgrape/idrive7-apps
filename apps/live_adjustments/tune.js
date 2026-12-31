'use strict';
/**
 * tune.js - the live adjustments a TUNED DME offers. The "Tuning software" setting says which
 * tune the car runs, and the tabs follow it:
 *
 *   Off (default)  nothing is sent at all and no tune tab is offered
 *   BM3            Engine Map, Burbles, Active Sound (ASD)
 *   MHD            Engine Map, Max Cooling
 *   MG Flasher     Engine Map, Burbles, Max Cooling, Valet (experimental)
 *
 * Other tuning software: add a choice to "tuner" in app.json, its features in FEATURES and
 * its commands below (the community is welcome to: see the README).
 *
 *   BM3 (bm3_protocol.js / bm3_profiles.js, formerly the separate BM3 Live app): the
 *     CustomROM is identified by its marker and must match a known ROM; the map and burbles
 *     are written to the DME's memory and confirmed by reading them back, or only accepted when
 *     the DME does not let them be read. Unknown ROMs are rejected. ASD: 2E 5FFD 00 (on) | 01 (off), no read-back.
 *   MHD (captures by a1-mapping on PR #23; map switch confirmed on the owner's MG1,
 *     2026-10-30 - the engine note changed), DME 0x12:
 *     map switch : 2F 01 <map - 1>   -> 6F 01 <map - 1>   map 1..4 = 00..03
 *     max cooling: 2F 03 01 | 00     -> 6F 03 01 | 00     on | off
 *       ON is sent only with the engine running: live engine speed over MIN_COOLING_RPM
 *       (CDS statusEngineSpeed2; demo data never counts). OFF is always allowed.
 *     MHD's marker sits at a ROM-dependent address, so it is not read: a press counts only
 *     when the DME echoes the request back. The active map is read from the DME's memory (mhd.js).
 *   MG Flasher (Custom Code 6.9 and later; the identifier as published in mlurker/bmw-idrive7-advokat), DME 0x12:
 *     map switch : 2E 69 45 <slot> <sum of the three bytes>   -> 6E 69 45     map 1..5 = slot 0..4
 *       Sent as tester F4: on the one car it was tried on as the head unit's own F2, every write was refused with 69.
 *       NOT yet seen working from the head unit. The active map isn't read back, so only a 6E counts; no answer (it may go to F4
 *       only) or a 69 leaves the map unknown and the page says so.
 *     burbles 2E 69 46 <slot 0..5>, max cooling 2E 69 47 <0 | 1>, valet 2E 69 4A <0 | 1>, sent, summed and answered the
 *       same way (identifiers as published in inotbarnacle/iDriveDeck, not yet seen working from the head unit either).
 *
 * Map and burbles, whatever the tune, and MG Flasher's Max Cooling on and valet: only on an engine that certainly has one
 * engine unit (one_unit.js), as they go to 0x12 only and a V8's or V12's second bank would stay as it was.
 */
const { Bm3Protocol } = require('./bm3_protocol');
const bm3Profiles = require('./bm3_profiles');
const { mhdMemory } = require('./mhd');
const { oneUnit } = require('./one_unit');

const TUNERS = ['off', 'bm3', 'mhd', 'mgf'];
const MAPS = { mgf: 5 };         // maps on the page (others: 4)
const MGF = { MAP: 0x45, BURBLES: 0x46, COOLING: 0x47, VALET: 0x4A, SLOTS: 6, TESTER: 0xF4, UNSURE: 0x69, BUSY: 0x21, TRIES: 10, RETRY_MS: 200 };
const SETTLE_MS = 1000;          // after a map command: what is read may still be the old map
const MIN_COOLING_RPM = 500;     // Max Cooling: the engine must be running
const FEATURES = {
    off: { map: false, cooling: false, burbles: false, asd: false, valet: false },
    bm3: { map: true, cooling: false, burbles: true, asd: true, valet: false },
    mhd: { map: true, cooling: true, burbles: false, asd: false, valet: false },
    mgf: { map: true, cooling: true, burbles: true, asd: false, valet: true },
};

class TuneControl {
    /** engine (optional): { rpm() -> live engine speed, or null when unknown / not live } */
    constructor(ctx, engine) {
        this.ctx = ctx;
        this.engine = engine || { rpm: () => null };
        this.log = ctx.log;
        this.link = null;
        this.bm3 = null;
        this._ops = 0;               // commands and refreshes queued or running (busy while any)
        this._queue = Promise.resolve();
        this._refreshing = null;     // a refresh queued but not started yet
        this._refreshRuns = false;   // a refresh running
        this._waitNote = false;      // pressed during a refresh: the page says why nothing happened, until it ends
        this._mapChange = 0;         // when a map command last went out or was answered
        this._reset();
        this.targetAgg = 1.5;        // burble aggression picked with -/+ (sent on Apply)
    }

    _reset() {
        this.info = null;            // MHD: the maps' fuel and power, or the tune's name (mhd.js parseTune)
        this.verified = false;       // BM3: the ROM marker matched a known profile
        this.map = null;             // 1..4, the map last read from the DME or accepted by it
        this.mapConfirmed = false;   // true = read back from the DME
        this.cooling = null;         // 'ON' | 'OFF' | null (accepted by the DME)
        this.burbles = null;         // DME state: 'off' | 'custom' | '4.5' | null (unknown)
        this.asd = null;             // true | false | null (last accepted)
        this.slot = null;            // MG Flasher's burble slot 0..5 (last accepted)
        this.valet = null;           // MG Flasher: true | false | null (last accepted)
        this.want = null;            // what a command on its way asks for: { map | slot | cooling | asd | valet: value }
        this.note = null;            // the status line under the page
        this.noteType = 'dim';       // dim | go | warn
    }

    /** The tune the owner picked in Settings; anything unknown counts as Off. */
    get tuner() {
        const v = this.ctx.settings.get('tuner');
        return TUNERS.indexOf(v) >= 0 ? v : 'off';
    }
    get armed() { return this.tuner !== 'off'; }
    get busy() { return this._ops > 0; }

    /** Which pages this car gets: the picked tune's. */
    features() { return Object.assign({}, FEATURES[this.tuner]); }

    async start(link) {
        this.link = link;
        if (link && link.diag) this.bm3 = new Bm3Protocol(link.diag, bm3Profiles, this.ctx.spec.config || {}, this.log);
        await this.refresh();
    }

    /** One DME conversation at a time: a refresh waits for the command in flight and the other way
     * round (BM3's 0x63 replies carry no address, so two reads in flight could swap answers). */
    _serial(fn) {
        this._ops++;
        const done = () => { this._ops--; };
        const p = this._queue.then(fn).then((v) => { done(); return v; }, (e) => { done(); throw e; });   // (no Promise.finally on the car's Node 8)
        this._queue = p.catch(() => {});
        return p;
    }

    /** The tune changed or the diagnostic link came up: start over. BM3 is identified (memory
     * reads only); MHD has nothing to identify; Off sends nothing. A refresh already waiting
     * reads the settings when it starts, so a second one joins it. */
    refresh() {
        if (!this._refreshing) {
            this._refreshing = this._serial(() => {
                this._refreshing = null; this._refreshRuns = true;
                const end = () => { this._refreshRuns = this._waitNote = false; };
                return this._refresh().then((v) => { end(); return v; }, (e) => { end(); throw e; });
            });
        }
        return this._refreshing;
    }

    async _refresh() {
        const target = this.targetAgg;
        this._reset();
        this.targetAgg = target;
        if (!this.armed) return;
        if (!this.link || !this.link.available) { this.note = 'Waiting for the diagnostic link'; this.noteType = 'warn'; return; }
        if (this.tuner === 'mhd') mhdMemory(this.link).forget();         // it may have been flashed meanwhile
        if (this.tuner === 'bm3') {
            try {
                await this._identifyBm3();
                await this._readBm3Map();
                await this._readBurbles();
                this.note = 'BM3 ROM ' + this.bm3.rom + (this.map ? ' · map ' + this.map + ' active' : '');
                this.noteType = 'go';
            } catch (e) {
                this.note = 'BM3: ' + String(e && e.message || e);
                this.noteType = 'warn';
                this.log.info('tune detect (BM3): ' + this.note + (e && e.seen ? ' (' + e.seen + ')' : ''));
            }
        }
        this.log.info('tune: ' + this.tuner + (this.verified ? ' (ROM ' + this.bm3.rom + ')' : ''));
    }

    /** MHD's active map, unless a map command went out meanwhile. true: the map shown changed. */
    async _readMhdMap() {
        const change = this._mapChange;
        if (Date.now() - change < SETTLE_MS) return false;
        const v = await mhdMemory(this.link).read('map');
        if (v === null || this._mapChange !== change || this.tuner !== 'mhd') return false;
        const map = v + 1, changed = this.map !== map || !this.mapConfirmed;
        if (this.map !== map) this.note = null;          // it was about another map
        this.map = map;
        this.mapConfirmed = true;
        const info = await mhdMemory(this.link).tune(), named = this.tuner === 'mhd' && !!info && this.info !== info;
        if (named) this.info = info;
        return changed || named;
    }

    /** The app came on screen: the tune may be another one since. Sends nothing, the map tab asks. */
    opened() {
        this.info = null;
        if (this.link) mhdMemory(this.link).forget();
    }

    /** The active map again, while its tab is shown (MHD: it also changes in MHD's own menu). */
    async readMap() {
        return this.tuner === 'mhd' && !this.busy && !!this.link && this.link.available && this._readMhdMap();
    }

    async _identifyBm3() {
        if (!this.bm3) throw new Error('no diagnostic link');
        if (!this.verified) { await this.bm3.identify(); this.verified = true; }
    }

    /** BM3's active map; a DME that does not let it be read leaves it unknown, and a map can still be picked. */
    async _readBm3Map() {
        try {
            this.map = (await this.bm3.currentMap()) + 1;
            this.mapConfirmed = true;
        } catch (e) {
            if (e.nrc == null) throw e;
            this.log.warn('map readback: ' + e.message);
        }
    }

    async _readBurbles() {
        try {
            const s = await this.bm3.readBurbles();
            this.burbles = !s.enabled ? 'off' : s.aggression === null ? 'custom' : s.aggression.toFixed(1);
            if (s.enabled && s.aggression !== null && s.aggression <= 12) this.targetAgg = s.aggression;
        } catch (e) {
            this.burbles = null;
            this.log.warn('burble readback: ' + String(e && e.message || e));
        }
    }

    /** The one place a command leaves: a tune picked, the feature is that tune's, the link is up
     * and nothing else is running. */
    async _run(feature, label, fn, want) {
        // one at a time: a press while a command runs is not sent (its note says so); during a refresh, say why
        if (this.busy) { if (this._refreshing || this._refreshRuns) this._waitNote = true; return; }
        if (!this.armed || !FEATURES[this.tuner][feature]) { this.note = 'Not available for this tune'; this.noteType = 'warn'; return; }
        if (!this.link || !this.link.available) { this.note = 'Waiting for the diagnostic link'; this.noteType = 'warn'; return; }
        this.note = 'Sending ' + label + '…'; this.noteType = 'dim';
        this.want = want || null;
        return this._serial(async () => {
            try {
                this.note = await fn();
                this.noteType = 'go';
                this.want = null;
                this.log.info('tune ' + label + ': ' + this.note);
            } catch (e) {
                this.want = null;
                this.note = String(e && e.message || e);
                this.noteType = 'warn';
                this.log.warn('tune ' + label + ': ' + this.note);
            }
        });
    }

    /** Map 1..4 (MG Flasher: 5): one press switches (no confirm step, the user's choice). */
    setMap(n) {
        return this._run('map', 'map ' + n, async () => {
            await oneUnit(this.link.diag, this.log);
            if (this.tuner === 'bm3') {
                await this._identifyBm3();
                try {
                    this.mapConfirmed = await this.bm3.setMap(n - 1);
                } catch (e) {
                    if (e.silent) { this.map = null; this.mapConfirmed = false; }      // it may have been taken
                    throw e;
                }
                this.map = n;
                return 'Map ' + n + (this.mapConfirmed ? ' · confirmed by the DME' : ' · accepted by the DME');
            }
            if (this.tuner === 'mgf') return this._setMgfMap(n);
            const req = [0x01, n - 1];
            this._mapChange = Date.now();
            try { this._expectEcho(await this.link.sendToDme(0x2F, req), req); } finally { this._mapChange = Date.now(); }
            this.map = n;
            this.mapConfirmed = false;
            return 'Map ' + n + ' · accepted by the DME';
        }, { map: n });
    }

    async _setMgfMap(n) {
        if (!(n >= 1 && n <= MAPS.mgf)) throw new Error('Not available for this tune');
        this.map = null; this.mapConfirmed = false;      // unknown until the DME takes it
        await this._setMgf(MGF.MAP, n - 1, 'slot ' + (n - 1));
        this.map = n;
        return 'Slot ' + (n - 1) + ' · accepted by the DME';
    }

    /** One of MG Flasher's settings: 2E 69 <id> <value> <sum>. Only a 6E counts; anything else throws what to show. */
    async _setMgf(id, value, what) {
        const req = [0x69, id, value];
        req.push(req.reduce((a, b) => a + b, 0) & 0xFF);
        let r = null;
        for (let i = 0; i < MGF.TRIES; i++) {
            if (i) await new Promise((res) => setTimeout(res, MGF.RETRY_MS));
            r = await this.link.sendToDme(0x2E, req, 3000, { source: MGF.TESTER });
            if (!r || r.nrc !== MGF.BUSY) break;
        }
        this.log.info('MG Flasher ' + what + ': ' + (r && r.ok ? 'accepted' : r && r.nrc != null ? 'NRC ' + r.nrc.toString(16) : 'no answer'));
        if (r && r.ok && r.sid === 0x6E) return;
        if (r && r.nrc === MGF.UNSURE) throw new Error('The DME did not confirm it · it may not have changed');
        if (r && r.nrc === MGF.BUSY) throw new Error('The DME is busy · try again in a moment');
        if (r && r.nrc != null) throw new Error('Not available on this car');
        throw new Error('Sent, but no answer came back · it may not have changed');
    }

    /** MG Flasher's burble slot 0..5. */
    setSlot(n) {
        return this._run('burbles', 'burble slot ' + n, async () => {
            if (this.tuner !== 'mgf' || !(n >= 0 && n < MGF.SLOTS)) throw new Error('Not available for this tune');
            await oneUnit(this.link.diag, this.log);
            this.slot = null;
            await this._setMgf(MGF.BURBLES, n, 'burble slot ' + n);
            this.slot = n;
            return 'Slot ' + n + ' · accepted by the DME';
        }, { slot: n });
    }

    /** MG Flasher's valet mode on / off. */
    setValet(on) {
        return this._run('valet', 'valet ' + (on ? 'on' : 'off'), async () => {
            await oneUnit(this.link.diag, this.log);
            this.valet = null;
            await this._setMgf(MGF.VALET, on ? 1 : 0, 'valet ' + (on ? 'on' : 'off'));
            this.valet = !!on;
            return 'Valet ' + (on ? 'on' : 'off') + ' · accepted by the DME';
        }, { valet: !!on });
    }

    /** Live engine speed, or null (no live value: unknown, or demo data). */
    rpm() {
        const r = this.engine.rpm();
        return typeof r === 'number' && isFinite(r) ? r : null;
    }
    engineRunning() { const r = this.rpm(); return r !== null && r > MIN_COOLING_RPM; }

    setCooling(on) {
        if (on && this.armed && FEATURES[this.tuner].cooling && !this.busy && !this.engineRunning()) {
            this.note = 'Start the engine first · Max Cooling needs over ' + MIN_COOLING_RPM + ' rpm';
            this.noteType = 'warn';
            return Promise.resolve();
        }
        return this._run('cooling', 'cooling ' + (on ? 'on' : 'off'), async () => {
            if (this.tuner === 'mgf') {
                if (on) await oneUnit(this.link.diag, this.log);        // (Off always goes out)
                this.cooling = null;
                await this._setMgf(MGF.COOLING, on ? 1 : 0, 'max cooling ' + (on ? 'on' : 'off'));
            } else {
                const req = [0x03, on ? 0x01 : 0x00];
                this._expectEcho(await this.link.sendToDme(0x2F, req), req);
            }
            this.cooling = on ? 'ON' : 'OFF';
            return 'Max Cooling ' + this.cooling.toLowerCase() + ' · accepted by the DME';
        }, { cooling: on ? 'ON' : 'OFF' });
    }

    /** -/+ or a bar only pick the aggression on screen; nothing is sent until Apply. */
    stepAggression(delta) { this.pickAggression(this.targetAgg + delta); }
    pickAggression(v) {
        this.targetAgg = Math.max(0, Math.min(12, v));
        this.note = 'Aggression ' + this.targetAgg.toFixed(1) + ' selected · press Apply to send';
        this.noteType = 'dim';
    }

    /** Apply the picked aggression, or turn the override off (off = true). */
    applyBurbles(off) {
        return this._run('burbles', off ? 'burbles off' : 'burbles ' + this.targetAgg.toFixed(1), async () => {
            await oneUnit(this.link.diag, this.log);
            if (this.tuner !== 'bm3') throw new Error('Not available for this tune');
            await this._identifyBm3();
            const v = off ? 'off' : this.targetAgg.toFixed(1);
            this.burbles = null;             // two writes: unknown until both are taken
            const confirmed = await this.bm3.setBurbles(off ? null : this.targetAgg);
            this.burbles = v;
            return 'Burbles ' + v + (confirmed ? ' · confirmed by the DME' : ' · accepted by the DME');
        });
    }

    /** Active Sound Design on / off (the DME accepts it; its state is not reported back). */
    setAsd(on) {
        return this._run('asd', 'ASD ' + (on ? 'on' : 'off'), async () => {
            this.asd = await this.bm3.setAsd(on);
            return 'ASD ' + (this.asd ? 'on' : 'off') + ' · accepted by the DME';
        }, { asd: !!on });
    }

    /** The MHD press counts only when the DME echoes it; an untuned DME refuses it. */
    _expectEcho(r, req) {
        const echoed = !!(r && r.ok && r.sid === 0x6F && r.data && r.data.length >= req.length
            && req.every((b, i) => r.data[i] === b));
        if (echoed) return;
        if (r && r.nrc != null) {
            this.log.info('tune: DME refused 2F ' + req.map((b) => b.toString(16).padStart(2, '0')).join(' ') + ' (' + r.reason + ')');
            throw new Error('Not available on this car');
        }
        throw new Error('No answer from the DME');
    }

    view() {
        return {
            armed: this.armed,
            tuner: this.tuner,
            features: this.features(),
            map: this.map,
            maps: MAPS[this.tuner] || 4,
            mapConfirmed: this.mapConfirmed,
            info: this.info,
            cooling: this.cooling,
            burbles: this.burbles,
            asd: this.asd,
            slot: this.slot,
            valet: this.valet,
            want: this.busy ? this.want : null,
            rpm: this.rpm(),
            minCoolingRpm: MIN_COOLING_RPM,
            targetAgg: this.targetAgg,
            busy: this.busy,
            note: this._waitNote ? 'Reading the DME - press again in a moment' : this.note,
            noteType: this._waitNote ? 'warn' : this.noteType,
        };
    }
}

module.exports = { TuneControl, TUNERS, FEATURES, MIN_COOLING_RPM };

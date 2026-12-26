'use strict';
/**
 * ambient.js - the ambient light's colour: set by hand, or by the driving mode.
 *
 * AmbientLight reports the current whole-cabin colour profile (COLOUR1..50), independently of
 * the LIN zones. The legacy interface uses numbered slots (FARBAUSWAHL_1..12 on the bus; which
 * colour a number is depends on the car). ComfortFunctionIuK.statusAmbientLightInteriorColour says which one is
 * on; ambientLightInteriorColour sets one. A set names only the slot and leaves every other field "not filled",
 * so brightness and the light's other modes stay as they are.
 *
 * The car's driving modes, each with its variants: Sport (Sport, Sport Plus, Sport Individual, XtraBoost), then on
 * petrol and diesel cars Comfort and Eco Pro, on plug-in hybrids Hybrid (with Hybrid Eco Pro) and Electric, and
 * Adaptive. A plug-in hybrid is known from the first PHEV mode the car reports (setting carKind, kept). Each mode
 * value the car sends is logged once.
 * Driving mode (FES statusFESVehicleDynamicSwitchHMI): when it changes to a mode with a colour set, that colour;
 * M cars (#330): their M Setup's engine mode (MDrive controlDisplayMSystems.controlDisplayEngineMode: Komfort, Sport,
 * Sport Plus) too, as Redline's HUD reads it, since there the driving mode stays Comfort; whichever of the two changed
 * last is the mode (M1 / M2 or the mode button may move one and not the other);
 * to one set to "Leave as is", the driver's own colour back (setting "restore"). The driver's own colour is the
 * last one not set by this app's driving modes: one chosen in BMW's menu or by hand here. One write at a time, at
 * most one each 1.5 s, and only a colour the car does not show already.
 *
 *   const a = new Ambient({ settings, signals, log });
 *   await a.start();
 *   a.slot() -> colour number | null        a.mode() -> one of MODES, or null        a.modes() -> this car's
 *   a.own() -> the driver's own colour | null       a.setSlot(n) by hand       a.on('change', fn)
 */
const EventEmitter = require('events');

const NATIVE = 'de.bmw.body.interiorillumination.AmbientLight';
const PROFILE = 'currentInteriorLightProfile';
const LIGHT = 'de.bmw.infotainment.misc.ComfortFunctionIuK';
const FES = 'de.bmw.infotainment.drivingexcitement.FES';
const MDRIVE = 'de.bmw.infotainment.misc.MDrive';
const SLOTS = 12;
const MIN_GAP_MS = 1500;
const MODES = ['sport', 'comfort', 'hybrid', 'electric', 'eco', 'adaptive'];
const KIND_MODES = { ice: ['sport', 'comfort', 'eco', 'adaptive'], hybrid: ['sport', 'hybrid', 'electric', 'adaptive'] };
const UNFILLED = 'SIGNAL_UNBEFUELLT';

// actualValueModeDrivingExperience's names and wire numbers
const BY_NAME = {
    SPORT_DYNAMIC: 1, SPORT_EXPERT: 2, SPORT_INDIVIDUAL: 3, COMFORT: 4, COMFORT_PLUS: 5, COMFORT_INDIVIDUAL: 6,
    ECO_PRO_EFFICIENT: 7, ECO_PRO_PLUS: 8, ECO_PRO_INDIVIDUAL: 9, ADAPTIVE: 10, PHEV_SPORT_STANDARD: 15, PHEV_SPORT_INDIVIDUAL: 16,
    PHEV_HYBRID_STANDARD: 17, PHEV_HYBRID_ECO: 18, PHEV_HYBRID_COMFORT: 19, PHEV_ELECTRIC_STANDARD: 20, PHEV_ELECTRIC_INDIVIDUAL: 21,
    PHEV_SPORT_PLUS: 23, BOOST: 28,
};
const BY_NUMBER = { 1: 'sport', 2: 'sport', 3: 'sport', 4: 'comfort', 5: 'comfort', 6: 'comfort', 7: 'eco', 8: 'eco', 9: 'eco', 10: 'adaptive',
    15: 'sport', 16: 'sport', 23: 'sport', 28: 'sport', 17: 'hybrid', 18: 'hybrid', 19: 'hybrid', 20: 'electric', 21: 'electric' };
const PHEV = [15, 16, 17, 18, 19, 20, 21, 22, 23];
// Sport's own kinds (#335): a row of their own on the Driving modes tab once the car has sent them (SPORT_EXPERT is
// Sport Plus, as in Live Data); with no look of their own they take Sport's
const SUB_BY_NUMBER = { 2: 'sportPlus', 23: 'sportPlus', 28: 'sportPlus', 3: 'sportInd', 16: 'sportInd' };
const SUBS = ['sportPlus', 'sportInd'];
// M1 / M2 (#347: an XM, whose driving mode stays Comfort): rows of their own once the car has said one is on; while it is
// on its look goes before the driving mode's, with none of its own the driving mode's stays
const M_SETUPS = ['m1', 'm2'];
/* controlDisplayMSystemsMDrive's active setup: 'm1' | 'm2' | null (none), undefined (no value: as it was). */
function mSetupOf(v) {
    let x = v && v.controlDisplayMSystemsDisclaimerMDrive;
    if (x && typeof x === 'object') x = x.name === undefined ? x.value : x.name;
    return x === 'M1_AKTIV' || x === 1 ? 'm1' : x === 'M2_AKTIV' || x === 2 ? 'm2' : x === 'KEINE_MKONFIGURATION_AKTIV' || x === 0 ? null : undefined;
}

/* actualValueModeDrivingExperience: a name or its wire number -> { mode (one of MODES or null), phev }, or null. */
function modeOf(raw) {
    if (raw === undefined || raw === null || raw === '') return null;
    const n = typeof raw === 'number' || /^\d+$/.test(String(raw)) ? Number(raw) : BY_NAME[String(raw).toUpperCase()];
    // a name not in the table (another software level): by its words
    if (n === undefined) {
        const w = String(raw).toUpperCase();
        const mode = /ADAPTIV/.test(w) ? 'adaptive' : /ELECTRIC|ELEKTR/.test(w) ? 'electric' : /HYBRID/.test(w) ? 'hybrid' : /SPORT|BOOST/.test(w) ? 'sport'
            : /COMFORT/.test(w) ? 'comfort' : /ECO/.test(w) ? 'eco' : null;
        const sub = mode !== 'sport' ? null : /PLUS|BOOST|EXPERT/.test(w) ? 'sportPlus' : /INDIVIDUAL/.test(w) ? 'sportInd' : null;
        return mode ? { mode, phev: /PHEV|HYBRID|ELECTRIC/.test(w), sub } : null;
    }
    return { mode: BY_NUMBER[n] || null, phev: PHEV.indexOf(n) >= 0, sub: SUB_BY_NUMBER[n] || null };
}

/* M Drive's other statuses, logged; the first says which of M1 / M2 is on (mSetupOf), an XM's drive showed it (#347). */
const M_LOGGED = ['controlDisplayMSystemsMDrive', 'statusMConfigurationMDrive', 'statusMDriveTwo', 'statusMHybrid', 'statusMHybrid2'];

/* M Setup's engine mode (controlDisplayEngineMode, a name or its wire number) -> 'comfort' | 'sport' | null (Redline's
 * hud.js mSetupEngineModeOf). */
function mSetupModeOf(raw) {
    const value = raw && typeof raw === 'object' ? (raw.name === undefined ? raw.value : raw.name) : raw;
    switch (value) {
    case 1: case '1': case 'KOMFORT': return 'comfort';
    case 2: case '2': case 'SPORT':
    case 3: case '3': case 'SPORT_PLUS': return 'sport';
    default: return null;
    }
}

/* statusMenuAmbientePanoramicRoofInteriorLighting: FARBAUSWAHL_n or n -> n (1..SLOTS), or null. */
function slotOf(raw) {
    const m = /^FARBAUSWAHL_(\d+)$/.exec(String(raw));
    const n = m ? Number(m[1]) : Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= SLOTS ? n : null;
}

// The current profile is a separate enum from the twelve Comfort slots. MODE values
// are not colours and must never be replayed as one.
function profileOf(v) {
    const raw = v && v.currentLightProfileId;
    const match = /^(?:COLOUR)?([1-9]\d?)$/.exec(String(raw));
    return match && Number(match[1]) <= 50 ? Number(match[1]) : null;
}

/* The ambientLightInteriorColour struct that sets slot n and nothing else. */
function request(n) {
    return {
        controlMenuAmbientePanoramicRoofInteriorLighting: 'FARBAUSWAHL_' + n,
        controlModeAmbientePanoramicRoofInteriorLighting: UNFILLED,
        controlDynamicInteriorLighting: UNFILLED,
        controlDynamicAmbienteInteriorLighting: UNFILLED,
        controlHueInteriorLighting: 4095,
        controlHueValueLayer1IndividualGroup: 255,
        controlHueValueLayer2IndividualGroup: 255,
        controlHueValueLayer3IndividualGroup: 255,
        controlBrightnessValueBrightnessOffsetAmbientePanoramicRoofInteriorLighting: 255,
    };
}

class Ambient extends EventEmitter {
    constructor(o) {
        super();
        this.settings = o.settings;
        this.signals = o.signals;
        this.log = o.log;
        this.now = o.now || Date.now;
        this._slot = null;
        this._mode = null;
        this._fes = { mode: null, sub: null, at: 0 };     // the driving mode (and Sport's kind), and when it last changed
        this._mset = { mode: null, sub: null, at: 0 };    // an M car's M Setup engine mode, and when it last changed
        this._sub = null;          // Sport's kind (SUBS) while the mode is Sport, else null
        this._m = null;            // M1 / M2 while on (M_SETUPS), else null
        this._own = null;
        this._ours = null;         // the slot this app's driving modes last set, until the car shows another
        this._proxy = null;
        this._busy = false;
        this._want = null;         // { n, why } waiting for the write before it or the gap
        this._last = -Infinity;
        this._timer = null;
        this.error = null;
        this.active = this.brightness = null;
        this._native = false;
        this._switchedOff = false;
        this._profiles = new Set();
        this._stopped = false;
        this.allowed = o.allowed || (() => true);
    }

    slot() { return this._slot; }
    /* the Driving modes tab's rows: the car kind's modes, and Sport's kinds the car has sent (after Sport) */
    modes() {
        const base = KIND_MODES[this.settings.get('carKind') === 'hybrid' ? 'hybrid' : 'ice'], seen = this.seenSubs();
        const out = [];
        base.forEach((m) => { out.push(m); if (m === 'sport') SUBS.forEach((s) => { if (seen.indexOf(s) >= 0) out.push(s); }); });
        return out.concat(M_SETUPS.filter((m) => seen.indexOf(m) >= 0));
    }
    seenSubs() { const s = this.settings.get('modesSeen'); return Array.isArray(s) ? s.filter((x) => SUBS.concat(M_SETUPS).indexOf(x) >= 0) : []; }
    _sawSub(sub) {
        if (!sub || this.seenSubs().indexOf(sub) >= 0) return;
        this.settings.set('modesSeen', this.seenSubs().concat([sub]));
        this.log.info('ambient: the car has ' + sub + ': a row of its own on the Driving modes tab');
    }
    mode() { return this._mode; }
    /* Sport's kind while the mode is Sport ('sportPlus', 'sportInd'), else null */
    variant() { return this._mode === 'sport' ? this._sub : null; }
    /* M1 / M2 while on ('m1', 'm2'), else null */
    mActive() { return this._m; }
    own() { return this._own; }

    get available() {
        if (this._stopped) return false;
        if (this._native) return this.active === true && this._slot !== null && this.allowed();
        return !!this._proxy && this._slot !== null && this._legacy.available !== false && this.allowed();
    }

    // The provider can disappear without the app restarting. Read all fields on
    // each offer and discard getters overtaken by an event or another offer.
    async _watchNative() {
        const p = this._light = await this.signals.proxy(NATIVE, '1');
        const fields = {
            ambientLightActive: v => {
                if (typeof v !== 'boolean') {
                    this.active = null;
                    return;
                }
                this._useNative();
                // switched off in BMW's menu while the app runs (seen on, then off): the app's own lights handed back
                // until it is on again. Off from the start (someone who keeps BMW's ambient off and uses the app's
                // scenes) or not known (the service gone for a moment) blocks nothing
                if (v) this._switchedOff = false;
                else if (this.active === true) this._switchedOff = true;
                this.active = v;
                if (!v) this._want = null;
            },
            brightnessAmbientLight: v => { if (Number.isInteger(v) && v >= 0 && v <= 255) this.brightness = v; },
            [PROFILE]: v => {
                const n = profileOf(v);
                if (n !== null) {
                    this._profiles.add(n);
                    this._useNative();
                }
                if (this._native) this._colour(n);
            },
        };
        let online = false, epoch = 0;
        const version = {};
        const receive = (name, value) => {
            if (!online || this._stopped) return;
            version[name]++;
            fields[name](value);
            this.emit('change');
        };
        Object.keys(fields).forEach(name => { version[name] = 0; });
        await this.signals.onAvailable(p, up => {
            if (online === up || this._stopped) return;
            online = up;
            const offer = ++epoch;
            if (!up) {
                this.active = this.brightness = null;
                if (this._native) this._resetSlots();
                this.emit('change');
                return;
            }
            Object.keys(fields).forEach(name => {
                const rev = version[name];
                setImmediate(() => {
                    if (this._stopped || offer !== epoch || rev !== version[name]) return;
                    p.getValue(name, 3000).then(v => {
                        if (offer === epoch && rev === version[name]) receive(name, v);
                    }).catch(e => this.log.warn('ambient: ' + name + ': ' + e));
                });
            });
        });
        for (const name of Object.keys(fields)) {
            try { await this.signals.on(p, name, v => receive(name, v), this.log); }
            catch (e) { this.log.warn('ambient: ' + name + ': ' + e); }
        }
    }

    _resetSlots() {
        this._slot = this._own = this._ours = this._want = null;
        this.error = null;
    }

    _useNative() {
        if (this._native) return;
        this._native = true;
        this._pendingMode = false;
        this._resetSlots();
    }

    get lightBlocked() { return this._native && this._switchedOff; }

    async start() {
        try { await this._watchNative(); }
        catch (e) { this.log.info('ambient: native profiles unavailable: ' + e); }
        const light = await this.signals.watch(LIGHT, '1', { statusAmbientLightInteriorColour: (v) => this.colour(v) }, this.log);
        this._proxy = light.proxy;
        this._legacy = light;
        if (light.error && !this._native) { this.error = light.error; this.log.warn('ambient light: ' + light.error); }
        const fes = await this.signals.watch(FES, '1', { statusFESVehicleDynamicSwitchHMI: (v) => this.drive(v) }, this.log);
        if (fes.error) this.log.warn('driving mode: ' + fes.error);
        const md = await this.signals.watch(MDRIVE, '1', Object.assign({ controlDisplayMSystems: (v) => this.mSetup(v) },
            ...M_LOGGED.map((name) => ({ [name]: (v) => { this._mSays(name, v); if (name === M_LOGGED[0]) this.mButton(v); } }))), this.log);
        if (md.error) this.log.info('M Setup engine mode: ' + md.error);
        this.emit('change');
    }

    /* A status of the ambient light. */
    colour(v) {
        const n = slotOf(v && v.statusMenuAmbientePanoramicRoofInteriorLighting);
        if (this._native || n === null) return;
        this._colour(n);
        if (this._pendingMode) this.follow();
    }

    _colour(n) {
        if (n === this._slot) return;
        this._slot = n;
        if (n !== this._ours) {
            if (this._own !== n) this.log.info('ambient: colour ' + n + ' (the driver\'s own)');
            this._own = n;
            this._ours = null;
        }
        this.emit('change');
    }

    /* A status of the driving mode. */
    drive(v) {
        const raw = v && v.actualValueModeDrivingExperience;
        this._seen = this._seen || [];
        if (this._seen.length < 20 && this._seen.indexOf(String(raw)) < 0) { this._seen.push(String(raw)); this.log.info('ambient: the car sends driving mode ' + raw); }
        const got = modeOf(raw);
        if (!got) return;
        if (got.phev && this.settings.get('carKind') !== 'hybrid') {
            this.log.info('ambient: a plug-in hybrid\'s driving modes');
            this.settings.set('carKind', 'hybrid');
        }
        // a value that isn't a mode (the car switching off) keeps the last one
        if (got.mode === null) return;
        this._sawSub(got.sub);
        if (got.mode === this._fes.mode && got.sub === this._fes.sub) return;
        this._fes = { mode: got.mode, sub: got.sub, at: this.now() };
        this._pick();
    }

    /* An M car's M Setup (MDrive controlDisplayMSystems): its engine mode, Komfort / Sport / Sport Plus. */
    mSetup(v) {
        const raw = v && v.controlDisplayEngineMode, m = mSetupModeOf(raw);
        const value = raw && typeof raw === 'object' ? (raw.name === undefined ? raw.value : raw.name) : raw;
        // each new M Drive value logged once, known or not (#347: an XM's M1 / M2 not seen yet)
        this._mSays('', v);
        const sub = value === 3 || value === '3' || value === 'SPORT_PLUS' ? 'sportPlus' : null;
        if (!m) return;
        this._sawSub(sub);
        if (m === this._mset.mode && sub === this._mset.sub) return;
        this._mset = { mode: m, sub, at: this.now() };
        this.log.info('ambient: M Setup engine mode ' + JSON.stringify(raw) + ' -> ' + m);
        this._pick();
    }

    /* M1 / M2 switched on or off. */
    mButton(v) {
        const m = mSetupOf(v);
        if (m === undefined || m === this._m) return;
        this._m = m;
        this._sawSub(m);
        this.log.info('ambient: ' + (m ? m.toUpperCase() + ' on' : 'M1 / M2 off'));
        this.follow();
        this.emit('change');
    }

    /* A status of M Drive, for the log: all of it the first time, then only what changed, each change (at most 40 a status). */
    _mSays(name, v) {
        const all = this._mSeen = this._mSeen || {}, was = all[name] || (all[name] = { n: 0, last: {} }), now = {}, diff = {};
        Object.keys(v || {}).forEach((k) => {
            const x = v[k];
            now[k] = x && typeof x === 'object' ? (x.name === undefined ? x.value : x.name) : x;
        });
        Object.keys(now).forEach((k) => { if (was.n ? now[k] !== was.last[k] : now[k] !== UNFILLED && now[k] !== 255) diff[k] = now[k]; });
        const keys = Object.keys(diff);
        if ((was.n && !keys.length) || was.n >= 40) return;
        was.n++; was.last = now;
        // the names without what each repeats, a few to a line: the log cuts a long one
        const words = keys.map((k) => k.replace(/^(controlDisplayMSystems|statusMConfiguration)/, '').replace(/MDrive$/, '') + ' ' + diff[k]);
        do {
            let line = words.splice(0, 1)[0] || 'nothing filled';
            while (words.length && line.length + words[0].length < 150) line += ', ' + words.shift();
            this.log.info('ambient: M Drive ' + (name || 'controlDisplayMSystems') + ': ' + line);
        } while (words.length);
    }

    /* The mode: the driving mode's or M Setup's, whichever changed last (either alone). */
    _pick() {
        const f = this._fes, ms = this._mset;
        const from = ms.mode && (!f.mode || ms.at >= f.at) ? ms : f, m = from.mode, sub = m === 'sport' ? from.sub : null;
        if (!m || (m === this._mode && sub === this._sub)) return;
        this._mode = m;
        this._sub = sub;
        this.log.info('ambient: driving mode ' + m + (sub ? ' (' + sub + ')' : ''));
        this.follow();
        this.emit('change');
    }

    // FES can arrive before the first colour or while the buses are being
    // searched. Resume only a pending mode choice, never replay a manual one.
    inventory(state) {
        this.slotsOff = state !== 'none';
        if (!this.slotsOff && this._pendingMode) this.follow();
        if (state === 'car' || state === 'ours') this._pendingMode = false;
    }

    /* The colour the driving mode asks for, or the driver's own back; nothing while not following, or while any colour
     * is possible (slotsOff: the driving modes have looks of their own then, main.js). */
    follow() {
        // Saved FARBAUSWAHL mappings are not requests for BMW profile IDs.
        this._pendingMode = false;
        if (this._native || !this.settings.get('follow') || !(this._mode || this._m)) return;
        if (this.slotsOff || this._slot === null) { this._pendingMode = true; return; }
        const sub = this.variant(), n = (this._m && Number(this.settings.get(this._m))) || (sub && Number(this.settings.get(sub))) || Number(this.settings.get(this._mode)) || 0;
        if (n >= 1 && n <= SLOTS) this._write(n, 'mode');
        else if (this.settings.get('restore') !== false && this._ours !== null && this._own !== null) this._write(this._own, 'own');
    }

    /* By hand: the driver's own colour from now. */
    setSlot(n) {
        // The enum contains profiles the car may not offer. Only recall one
        // BMW has actually reported on this car.
        if (!this.available || !Number.isInteger(n) || (this._native ? !this._profiles.has(n) : n < 1 || n > SLOTS)) return;
        this._pendingMode = false;
        this._own = n;
        this._ours = null;
        this._write(n, 'hand');
    }

    _write(n, why) {
        if (!this.available) return;
        this._want = { n, why };
        this._next();
    }

    _next() {
        if (this._busy || !this._want) return;
        const wait = this._last + MIN_GAP_MS - this.now();
        if (wait > 0) {
            if (!this._timer) this._timer = setTimeout(() => { this._timer = null; this._next(); }, wait);
            return;
        }
        const { n, why } = this._want;
        this._want = null;
        if (why === 'mode') this._ours = n;
        else if (why === 'own') this._ours = null;
        if (n === this._slot) return;
        if (!this.available) { this.log.warn('ambient: colour ' + n + ' not set: the car\'s ambient light does not answer'); return; }
        this._busy = true;
        this._last = this.now();
        this.log.info('ambient: setting colour ' + n + ' (' + ({ mode: 'driving mode ' + this._mode, own: 'the driver\'s own back', hand: 'by hand' })[why] + ')');
        const write = this._native
            ? this.signals.set(this._light, PROFILE, { currentLightProfileId: 'COLOUR' + n })
            : this.signals.set(this._proxy, 'ambientLightInteriorColour', request(n));
        write
            .then(() => { this.error = null; }, (e) => { this.error = String(e && e.message || e); this.log.warn('ambient: setting colour ' + n + ': ' + this.error); })
            .then(() => { this._busy = false; this.emit('change'); this._next(); });
    }

    stop() {
        this._stopped = true;
        this._want = null;
        clearTimeout(this._timer);
        if (this._light && this._light.shutdown) this._light.shutdown();
        if (this._legacy && this._legacy.shutdown) this._legacy.shutdown();
    }
}

module.exports = { mSetupModeOf, mSetupOf, M_SETUPS, Ambient, modeOf, slotOf, request, MODES, KIND_MODES, SUBS, SLOTS, MIN_GAP_MS };

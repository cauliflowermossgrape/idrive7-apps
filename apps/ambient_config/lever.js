'use strict';
/**
 * lever.js - Ambient config: quick pulls (3 unless the Strobe page says 2, 4 or 5: setting strobeLeverPulls, issue #304) of the headlight-flasher lever while parked (while driving too with the
 * setting strobeLeverDriving, for private property) start the strobe (Strobe page's Lever start, off until switched
 * on); held HOLD_MS while it flashes stops it (0.5 or 1 s with the setting strobeLeverHold, #317).
 *
 * The car's Vehicle2.statusMainBeam_headlightFlasher is on while the high beam is on or the lever is pulled, so only a
 * short pulse counts as a pull: on for at most PULSE_MS, then off again. The first pull of a set comes after the beam
 * was off for at least ARM_MS, each next one within GAP_MS of the last; the pulls-th (PULLS unless given) is the set. Held longer it is the
 * high beam, and a slower pull starts a set over. After a set nothing counts for COOL_MS.
 *
 * While the strobe flashes, the signal follows its flashes too, so pulls cannot be told from them: the lever held on
 * for HOLD_MS (and for three times the longest the flashes alone kept it on, should they keep it on longer) is the
 * stop. Only a run shorter than LEARN_MS counts as the flashes' own: the strobe's flashes last 80-150 ms, so a longer
 * run is the lever, a hold the strobe broke off (#317), and raises nothing. Nothing counts as a pull then, nor for
 * COOL_MS after the strobe ends.
 *
 *   const lv = new Lever({ pulls }); lv.beam(on, t) -> true once for each set of lv.pulls pulls (t: ms); lv.cool(t)
 *   lv.flashing(on, t) -> true once when the lever is held while the strobe flashes; lv.flashEnd(t)
 *   lv.flashSeen() -> what the reads showed while it flashed (for the log), null when nothing was read
 *   leverLog(log) -> { value(name, raw), pull(ms, count, of), refused(why) }: for the log, what the car's lever signals
 *   sent (each new value once), each pull read and why a full set of pulls did not start it (#347: a lever that does nothing)
 *   const b = new Beams(); b.flasher(raw), b.main(raw) -> the lever's state from both signals (Beams below), for lv.beam
 */
const ARM_MS = 1000, PULSE_MS = 1500, GAP_MS = 1200, PULLS = 3, COOL_MS = 2000, HOLD_MS = 2000, LEARN_MS = 1000;

/* The hold that stops the strobe: 500, 1000 or 2000 ms (the Strobe page's setting strobeLeverHold, #317), else HOLD_MS. */
const HOLDS = [500, 1000, 2000];
const holdOf = (x) => { const n = Number(x); return HOLDS.indexOf(n) >= 0 ? n : HOLD_MS; };

/* The pulls a set takes: 2 to 5 (a setting's string or a number), else PULLS. */
const pullsOf = (x) => { const n = Number(x); return n >= 2 && n <= 5 && Math.floor(n) === n ? n : PULLS; };

/* The signal's value: true on, false off, null not known (names or wire numbers). */
const beamOf = (v) => (v === 'EIN' || v === 1 ? true : v === 'AUS' || v === 0 ? false : null);

/* Light.LampExterior2.controlFunctionMainBeam, the main beam as the light units are told it: OFF_MAB (1), ON_MAB_MODE_1..4. */
const mainOf = (v) => (v === 'OFF_MAB' || v === 1 ? false : /^ON_MAB/.test(String(v)) || [2, 5, 6, 7].indexOf(v) >= 0 ? true : null);

/* The lever from two signals: the flasher status, and the main beam for a car whose flasher status stays off when the lever
 * is pulled (#347, an XM: main beam ON_MAB_MODE_3 only). Once the flasher has been on, it alone counts. took: the flasher
 * came on just now for the first time, after the main beam had already gone off again: the same pull seen twice. */
class Beams {
    constructor() { this.f = null; this.m = null; this.seen = false; this.took = false; }

    flasher(raw) {
        this.f = beamOf(raw);
        this.took = this.f === true && !this.seen && this.m === false;
        if (this.f === true) this.seen = true;
        return this.on();
    }

    main(raw) { this.m = mainOf(raw); this.took = false; return this.on(); }

    on() { return this.seen || this.m === null ? this.f : this.m; }
}

class Lever {
    constructor(o) { this.pulls = pullsOf(o && o.pulls); this.hold = holdOf(o && o.hold); this.offAt = null; this.onAt = null; this.pull = false; this.count = 0; this.lastEnd = null; this.coolUntil = 0; }

    beam(on, t) {
        if (on === null) { this.offAt = null; this.onAt = null; this.count = 0; return false; }
        if (!on) {
            if (this.onAt !== null) {
                const counts = this.pull && t - this.onAt <= PULSE_MS && t >= this.coolUntil;
                this.count = counts ? this.count + 1 : 0;
                this.lastEnd = counts ? t : null;
                this.onAt = null;
            }
            if (this.offAt === null) this.offAt = t;
            if (this.count >= this.pulls) { this.count = 0; return true; }
            return false;
        }
        if (this.onAt === null) {
            this.onAt = t;
            // the next pull of a set, or the first one after the beam was off long enough
            const next = this.count > 0 && this.lastEnd !== null && t - this.lastEnd <= GAP_MS;
            if (!next) this.count = 0;
            this.pull = next || (this.offAt !== null && t - this.offAt >= ARM_MS);
            this.offAt = null;
        }
        return false;
    }

    cool(t) { this.coolUntil = t + COOL_MS; this.count = 0; }

    flashing(on, t) {
        if (!this.run) this.run = { from: null, longest: 0, fired: false, reads: 0, ons: 0, onMax: 0 };
        const r = this.run;
        r.reads++;
        if (on !== true) {
            if (r.from !== null && !r.fired && t - r.from < this.learnMs()) r.longest = Math.max(r.longest, t - r.from);
            r.from = null; r.fired = false;
            return false;
        }
        r.ons++;
        if (r.from === null) r.from = t;
        r.onMax = Math.max(r.onMax, t - r.from);
        if (r.fired || t - r.from < this.holdMs()) return false;
        r.fired = true;
        return true;
    }

    /** How long the lever has to be held now to stop the strobe. */
    holdMs() { return Math.max(this.hold, 3 * (this.run ? this.run.longest : 0)); }

    /** A run shorter than this counts as the flashes' own (LEARN_MS, under half a shorter hold: a hold the strobe broke
     *  off is the lever and must not raise it, #317). */
    learnMs() { return Math.min(LEARN_MS, this.hold / 2); }

    flashSeen() {
        const r = this.run;
        return r && r.reads ? { reads: r.reads, on: r.ons / r.reads, onMax: r.onMax, hold: this.holdMs() } : null;
    }

    /** The strobe ended: its flashes are not pulls, and the next set starts after the beam was off ARM_MS. */
    flashEnd(t) { this.run = null; this.onAt = null; this.offAt = null; this.cool(t); }
}

const LOG_VALUES = 12, LOG_PULLS = 20;
function leverLog(log) {
    const seen = {};
    let pulls = 0;
    return {
        value(name, raw) {
            const of = seen[name] = seen[name] || [], s = JSON.stringify(raw === undefined ? null : raw);
            if (of.length >= LOG_VALUES || of.indexOf(s) >= 0) return;
            of.push(s);
            log.info('flasher lever: the car sends ' + name + ' ' + s);
        },
        pull(ms, count, of) {
            if (pulls++ < LOG_PULLS) log.info('flasher lever: on for ' + ms + ' ms, ' + (count ? 'pull ' + count + ' of ' + of : 'not a quick pull'));
        },
        refused(why) { log.info('flasher lever: pulled enough times, not started: ' + why); },
    };
}

module.exports = { leverLog, Lever, Beams, mainOf, beamOf, pullsOf, holdOf, HOLDS, ARM_MS, PULSE_MS, GAP_MS, PULLS, COOL_MS, HOLD_MS, LEARN_MS };

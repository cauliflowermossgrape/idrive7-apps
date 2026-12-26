'use strict';

// For M Models w/ iDrive 7. M MODE changes the displays independently of the
// M Setup engine value. The CID information card lasts only about 210 ms.
const Mode = Object.freeze({
    ROAD: 'road',
    SPORT: 'sport',
    TRACK: 'track',
});

// MDrive reports enum names or numeric codes, sometimes wrapped in an object.
// MODE3_INFO is only a prompt. TRACK requires the driving mode confirmation.
const CID_MODES = new Map([
    ['MODE1_INFO', Mode.ROAD],
    ['1', Mode.ROAD],
    ['MODE2_INFO', Mode.SPORT],
    ['2', Mode.SPORT],
]);

const DRIVING_MODES = new Map([
    ['FAHRMODUS_3_DEFAULT', Mode.TRACK],
    ['5', Mode.TRACK],
]);

function code(raw) {
    if (raw && typeof raw === 'object') raw = raw.name === undefined ? raw.value : raw.name;

    return typeof raw === 'number' ? String(raw) : raw;
}

function fromMDrive(v) {
    if (!v) return null;

    // On exit the destination can arrive while the TRACK flag is still set.
    return (
        CID_MODES.get(code(v.controlDisplayCID)) ||
        DRIVING_MODES.get(code(v.controlDisplayDrivingMode)) ||
        null
    );
}

// A scene id may still be listed after unmapping. Require the matching slot
// status AND map status on both rows. A transition can produce a mixed table.
function fromStatus(text) {
    if (!/^dcsm: Dcsm2 available\b/m.test(text)) return null;

    const main = text.match(/^slot 0x200 status (\d+): 0x1000500 class (\d+) map (\d+)$/m);
    const view = text.match(/^slot 0x220 status (\d+): 0x1000501 class 0 map (\d+)$/m);

    if (!main || !view) return null;
    if (view[1] === '0' && view[2] === '0' && main[1] === '2' && main[2] === '256' && main[3] === '1')
        return Mode.ROAD;
    if (view[1] !== '2' || view[2] !== '1') return null;
    if (main[1] === '2' && main[2] === '0' && main[3] === '1') return Mode.SPORT;

    // Entering TRACK directly from ROAD can leave class 256 here.
    if (main[1] === '1' && main[3] === '0' && (main[2] === '0' || main[2] === '256')) return Mode.TRACK;
    return null;
}

function monoMs() {
    const t = process.hrtime();
    return t[0] * 1000 + t[1] / 1e6;
}

function tracker(log, clock) {
    const now = clock || monoMs;
    let hasDisplay = false;
    let current = null,
        next = 0,
        asked = null,
        lastSignal = -Infinity;

    const update = (mode, source) => {
        if (mode === current) return;
        current = mode;
        log.info('hud: M MODE ' + (mode || 'unknown') + ' (' + source + ')');
    };

    return {
        mode: () => current,
        active: () => current === Mode.SPORT || current === Mode.TRACK,

        signal(v, enabled = true) {
            const mode = fromMDrive(v);

            // The initial subscription often reports only the cleared card.
            // Cars without these MDrive fields need no renderer queries.
            if (mode || (v && v.controlDisplayCID != null && v.controlDisplayDrivingMode != null))
                hasDisplay = true;

            if (!enabled || !mode) return;
            update(mode, 'MDrive');

            // A pending reply can describe the previous display. Allow for
            // the cluster to settle before checking the new layout.
            asked = null;
            lastSignal = now();
            next = lastSignal + 1500;
        },

        poll(cr) {
            if (!hasDisplay) return;
            const t = now();
            if (t < next || !cr.ready || !cr.status) return;

            // Ask the live renderer. Its on-disk status file can be minutes old.
            next = t + 2000;
            asked = t;

            try {
                cr.status();
            } catch (error) {
                if (log.debug) log.debug('hud: M status unavailable: ' + error);
                asked = null;
            }
        },

        status(text) {
            if (asked === null || now() - asked > 1000) return;
            const requested = asked;
            asked = null;

            // A fresh reply can still contain an old table. Never let it
            // undo a newer event or decide startup from stale slot data.
            const age = /last slot table (\d+) s ago/.exec(text);

            // Seconds are truncated. The oldest possible table must still
            // postdate the event at request time, before transport latency.
            if (!age || +age[1] > 5 || (+age[1] + 1) * 1000 > requested - lastSignal) return;

            const mode = fromStatus(text);
            if (mode) update(mode, 'cluster-render');
        },

        reset() {
            current = null;
            lastSignal = -Infinity;
            asked = null;
            next = 0;
        },
    };
}

module.exports = { fromMDrive, fromStatus, tracker };

'use strict';
// SPDX-License-Identifier: MIT
/**
 * position.js - the car's own GPS fix, from the navigation's positioning service (read only).
 *
 *   de.bmw.infotainment.navigation.positioning.Positioning, instance Main_Instance:
 *     currentLocation   the navigation's position (WGS-84 latitude / longitude in degrees, heading,
 *                       coordinatesValid), map-matched; the one used
 *     rawPositionData   the receiver's fix (fixType, a WGS-84 3D coordinate): when currentLocation is
 *                       missing, invalid or older than STALE_MS
 * The interface and field names are the ones bmw-hud-nav reads (github.com/bigfu-99/bmw-hud-nav, MIT); only
 * the names are taken from it. The values' exact layout isn't documented: the coordinates are looked for
 * under any of the nestings a SOME/IP struct comes in ({ value }, position, coordinate, geoLocation, ...).
 *
 *   const p = new Position()
 *   p.feed('currentLocation' | 'rawPositionData', value, at)    -> the fix taken, or null
 *   p.fix(maxAgeMs)                                             -> { lat, lon, heading, at, from } or null
 *   decode(value)                                               -> { lat, lon, heading, valid, fixType } or null
 *   distance(a, b)                                              -> metres between two { lat, lon }
 *
 * The positions stay on the head unit (Station Truth keeps the one of each fill-up); nothing is sent anywhere.
 */
const STALE_MS = 2000;
const isNum = (x) => typeof x === 'number' && isFinite(x);
const num = (v) => {
    if (v && typeof v === 'object' && v.value !== undefined && typeof v.value !== 'object') v = v.value;
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return isFinite(n) ? n : null;
};
const flag = (v) => (v === true || v === 1 || v === '1' || v === 'true' ? true : v === false || v === 0 || v === '0' || v === 'false' ? false : null);

/** { lat, lon, valid } found in v: directly, or in a nested object (at most 8 deep) */
function find(v, depth) {
    if (!v || typeof v !== 'object' || depth > 8) return null;
    const valid = flag(v.coordinatesValid !== undefined ? v.coordinatesValid : v.valid);
    const lat = num(v.latitude !== undefined ? v.latitude : v.lat), lon = num(v.longitude !== undefined ? v.longitude : v.lon);
    if (lat !== null && lon !== null) return { lat, lon, valid };
    for (const k of Object.keys(v)) {
        if (!v[k] || typeof v[k] !== 'object' || Buffer.isBuffer(v[k])) continue;
        const r = find(v[k], depth + 1);
        if (r) { if (r.valid === null) r.valid = valid; return r; }
    }
    return null;
}
/** a heading (degrees) found in v or below it */
function heading(v, depth) {
    if (!v || typeof v !== 'object' || depth > 8) return null;
    for (const k of ['heading', 'course', 'bearing']) { const h = num(v[k]); if (h !== null) return ((h % 360) + 360) % 360; }
    for (const k of Object.keys(v)) if (v[k] && typeof v[k] === 'object') { const h = heading(v[k], depth + 1); if (h !== null) return h; }
    return null;
}
/** the fix type: 0 no fix .. 3 (a number or NO_FIX / FIX_2D / FIX_3D), or null */
function fixType(v) {
    const f = v && v.fixType;
    if (typeof f === 'string') { const m = /(\d)/.exec(f); return /NO|NONE/i.test(f) ? 0 : m ? Number(m[1]) : null; }
    return num(f);
}

/** the coordinates in a value of either field, in degrees; null when there are none or they are no fix */
function decode(value) {
    let v = value;
    for (let i = 0; i < 5 && v && typeof v === 'object' && v.value && typeof v.value === 'object'; i++) v = v.value;
    const hit = find(v, 0);
    if (!hit || hit.valid === false) return null;
    let lat = hit.lat, lon = hit.lon;
    // scaled integers (1e-7 degrees and the like), if the struct isn't in degrees after all
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        const k = [1e7, 1e6, 1e5, 3600000].find((s) => Math.abs(lat / s) <= 90 && Math.abs(lon / s) <= 180 && (Math.abs(lat / s) >= 1 || Math.abs(lon / s) >= 1));
        if (!k) return null;
        lat /= k; lon /= k;
    }
    if (lat === 0 && lon === 0) return null;
    const ft = fixType(v);
    if (ft === 0) return null;
    return { lat, lon, heading: heading(v, 0), valid: hit.valid !== false, fixType: ft };
}

/** metres between two { lat, lon } (haversine) */
function distance(a, b) {
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    const h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

class Position {
    constructor(opts) {
        this.now = (opts && opts.now) || Date.now;
        this.primary = null;        // currentLocation's last fix
        this.raw = null;            // rawPositionData's
        this.seen = false;          // any value arrived (the service answers)
    }
    feed(field, value, at) {
        at = at || this.now();
        this.seen = true;
        const d = decode(value);
        if (!d) return null;
        const f = { lat: d.lat, lon: d.lon, heading: d.heading, at, from: field };
        if (field === 'rawPositionData') this.raw = f; else this.primary = f;
        return f;
    }
    /** the fix: currentLocation while fresh, else rawPositionData; none older than maxAgeMs (default 10 min) */
    fix(maxAgeMs) {
        const now = this.now(), max = isNum(maxAgeMs) ? maxAgeMs : 10 * 60000;
        const p = this.primary, r = this.raw;
        let f = p && (!r || now - p.at <= STALE_MS || p.at >= r.at) ? p : r || p;
        if (f && now - f.at > max) f = null;
        return f || null;
    }
}

module.exports = { Position, decode, distance, STALE_MS };

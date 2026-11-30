'use strict';
/**
 * presets.js - the six light sequences (Sequencer tab; from Exterior Lights by Paget96, PR #254): each 16 beats, each beat the light functions lit in it (the
 * functions strobe.js F names: high beam, cornering left / right, front fog, indicators, parking lights, brake,
 * reverse, rear fog), and how long a beat is. Kept in the app's data folder (presets.json); a slot never saved holds
 * its starting sequence.
 *
 *   load(file) -> [{ name, beatMs, beats: [[fn, ...] x BEATS] } x SLOTS]    save(file, list)
 *   toggle(p, beat, fn)    lit(p, beat) -> Set of fn
 *   EFFECTS    fill(p, id): the slot's 16 beats made by one of Light Show's effects (NamelsMissing's light_show,
 *              cauliflowermossgrape/idrive7-8-ssh-root, MIT) on the car's sides, front and rear
 */
const fs = require('fs');

const BEATS = 16, SLOTS = 6;
const LIGHTS = [
    ['high', 'High beam'], ['cornL', 'Cornering left'], ['cornR', 'Cornering right'], ['fog', 'Front fog'],
    ['indL', 'Indicator left'], ['indR', 'Indicator right'], ['parkL', 'Parking left'], ['parkR', 'Parking right'],
    ['brake', 'Brake'], ['reverse', 'Reverse'], ['rearFog', 'Rear fog'],
];
const KNOWN = LIGHTS.map((l) => l[0]);
const mk = (f) => Array.from({ length: BEATS }, (_, i) => f(i));
const DEFAULTS = [
    { name: 'Welcome', beatMs: 250, beats: mk((i) => [['parkL', 'parkR'], ['cornL', 'cornR'], ['fog'], ['high'], ['brake'], ['reverse']][Math.floor(i / 3) % 6].concat(i >= 12 ? ['high', 'brake'] : [])) },
    { name: 'Left right', beatMs: 300, beats: mk((i) => (i % 2 ? ['cornR', 'indR'] : ['cornL', 'indL'])) },
    { name: 'Pulse', beatMs: 250, beats: mk((i) => (i % 4 === 0 ? ['high', 'fog', 'brake'] : i % 4 === 2 ? ['parkL', 'parkR'] : [])) },
    { name: 'Rear only', beatMs: 300, beats: mk((i) => (i % 2 ? ['reverse'] : ['brake', 'rearFog'])) },
    { name: 'Wave', beatMs: 200, beats: mk((i) => [['indL'], ['cornL'], ['high'], ['cornR'], ['indR'], ['cornR'], ['high'], ['cornL']][i % 8]) },
    { name: 'Hazard style', beatMs: 400, beats: mk((i) => (i % 2 ? [] : ['indL', 'indR'])) },
];

const LEFT = ['indL', 'cornL', 'parkL'], RIGHT = ['indR', 'cornR', 'parkR'];
const FRONT = ['high', 'cornL', 'cornR', 'fog'], REAR = ['brake', 'reverse', 'rearFog'];
const ROW = ['indL', 'parkL', 'cornL', 'fog', 'high', 'cornR', 'parkR', 'indR'];   // the car's front, left to right
const EFFECTS = [
    ['wigwag', 'Wig-Wag', (i) => (i % 2 ? RIGHT : LEFT)],
    ['dual', 'Dual Flash', (i) => (i % 2 ? [] : i % 8 < 4 ? LEFT : RIGHT)],
    ['chase', 'Chase', (i) => [ROW[i % ROW.length]]],
    ['pingpong', 'Knight Rider', (i) => { const n = ROW.length, k = i % (2 * n - 2); return [ROW[k < n ? k : 2 * n - 2 - k]]; }],
    ['wave', 'Front-Rear Wave', (i) => [FRONT, ['parkL', 'parkR', 'indL', 'indR'], REAR, []][i % 4]],
    ['strobe', 'All Flash', (i) => (i % 2 ? [] : KNOWN)],
    ['alternate', 'Alternating', (i) => ROW.filter((_, k) => k % 2 === i % 2)],
    ['heartbeat', 'Heartbeat', (i) => ([0, 2].indexOf(i % 8) >= 0 ? FRONT.concat(REAR) : [])],
    ['sparkle', 'Sparkle', (i) => [KNOWN[(i * 7 + 3) % KNOWN.length]]],
];

function fill(p, id) {
    const e = EFFECTS.find((x) => x[0] === id);
    if (!e) return false;
    p.name = e[1];
    p.beats = mk((i) => Array.from(new Set(e[2](i))));
    return true;
}

function clean(p, d) {
    const beats = Array.isArray(p && p.beats) ? p.beats : d.beats;
    return {
        name: p && typeof p.name === 'string' && p.name.length < 24 ? p.name : d.name,
        beatMs: [200, 250, 300, 400, 500].indexOf(p && p.beatMs) >= 0 ? p.beatMs : d.beatMs,
        beats: mk((i) => (Array.isArray(beats[i]) ? beats[i].filter((f) => KNOWN.indexOf(f) >= 0) : [])),
    };
}

function load(file) {
    let saved = [];
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { saved = []; }
    return DEFAULTS.map((d, i) => clean(saved[i], d));
}

function save(file, list) {
    try { fs.writeFileSync(file, JSON.stringify(list)); return true; } catch (e) { return false; }
}

function toggle(p, beat, fn) {
    const b = p.beats[beat], i = b.indexOf(fn);
    if (i >= 0) b.splice(i, 1); else b.push(fn);
}

const lit = (p, beat) => new Set(p && p.beats[beat] ? p.beats[beat] : []);

module.exports = { BEATS, SLOTS, LIGHTS, DEFAULTS, EFFECTS, load, save, toggle, lit, clean, fill };

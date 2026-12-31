'use strict';
/**
 * theme_share.js - one colour theme for every app of the kit, with Settings > Same theme in all apps (off until
 * switched on; switched in one app, it is switched in all): the theme picked last, in any app's settings.
 *
 * Each app writes only its own file, /tmp/mgu-theme-<app id>.json ({ id, at, all }), as panic.js does; the newest file of
 * any app is the theme (all: false: from then on each app keeps its own). An app that finds a newer one than its own keeps it in its settings with its time ("_themeAt")
 * and hands it on in a file of its own, also at each start: /tmp is empty after the head unit restarts, and the apps
 * that start with the car bring the theme back for the others. Until a theme is picked, each app keeps its own.
 *
 * Looked at when the app starts, when one of its screens opens, and every 30 s (an app in the background: its widget,
 * and so that it can hand the theme on). MGU_THEME_DIR overrides the folder (tests).
 */
const fs = require('fs');
const path = require('path');

const KEY = 'themeAll', SETTING = { key: KEY, label: 'Same theme in all apps', type: 'bool', default: false };
/** An app's settings with the switch after its theme's. */
function withSwitch(schema) {
    const i = (schema || []).findIndex((s) => s.key === 'theme');
    return i < 0 || schema.some((s) => s.key === KEY) ? schema : schema.slice(0, i + 1).concat(Object.assign({}, SETTING, schema[i].group ? { group: schema[i].group } : {}), schema.slice(i + 1));
}

const PREFIX = 'mgu-theme-', LOOK_MS = 30000;
const dir = () => process.env.MGU_THEME_DIR || '/tmp';

/** The newest theme of any app: { id, at, all }, or null. */
function read(ids) {
    let best = null, names = [];
    try { names = fs.readdirSync(dir()); } catch (e) { return null; }
    names.forEach((n) => {
        if (n.indexOf(PREFIX) !== 0 || !/\.json$/.test(n)) return;
        try {
            const s = JSON.parse(fs.readFileSync(path.join(dir(), n), 'utf8'));
            if (s && typeof s.at === 'number' && typeof s.all === 'boolean' && ids.indexOf(s.id) >= 0 && (!best || s.at > best.at)) best = { id: s.id, at: s.at, all: s.all };
        } catch (e) { /* half written or not ours */ }
    });
    return best;
}

class ThemeShare {
    /** settings: mgu.js Settings; o: { ids: the themes there are, log, now } */
    constructor(appId, settings, o) {
        this.file = path.join(dir(), PREFIX + String(appId || 'app').replace(/[^\w.-]/g, '_') + '.json');
        this.s = settings; this.ids = o.ids; this.log = o.log; this.now = o.now || Date.now;
        this.taking = false; this.timer = null;
    }

    /** From now on; nothing for an app without the setting. */
    start() {
        if (!this.s.item('theme')) return this;
        if (this.at() > 0 && this.on()) this.write();
        this.look();
        this.s.onChange((k) => {
            if (this.taking || !(k === KEY || (k === 'theme' && this.on()))) return;
            // picked here: newer than any other, also with a clock that went back
            const other = read(this.ids);
            this.keep(Math.max(this.now(), (other ? other.at : 0) + 1));
        });
        this.timer = setInterval(() => this.look(), LOOK_MS);
        if (this.timer.unref) this.timer.unref();
        return this;
    }
    close() { if (this.timer) clearInterval(this.timer); this.timer = null; }
    at() { return this.s.values._themeAt || 0; }
    on() { return this.s.get(KEY) === true; }

    keep(at) { this.s.values._themeAt = at; this.s._save(); this.write(); }
    write() {
        try {
            fs.writeFileSync(this.file + '.tmp', JSON.stringify({ id: this.s.get('theme'), at: this.at(), all: this.on() }));
            try { fs.chmodSync(this.file + '.tmp', 0o644); } catch (e) { /* not on this file system */ }
            fs.renameSync(this.file + '.tmp', this.file);
        } catch (e) { /* this app's theme stays its own */ }
    }

    /** Another app's theme taken over if it was picked after ours. */
    look() {
        if (!this.s.item('theme')) return;
        const o = read(this.ids);
        if (!o || o.at <= this.at()) return;
        const other = o.all && o.id !== this.s.get('theme');
        this.s.values[KEY] = o.all;
        if (o.all) this.s.values.theme = o.id;
        this.keep(o.at);
        if (!other) return;
        if (this.log) this.log.info('colour theme from another app: ' + o.id);
        this.taking = true;
        this.s.listeners.forEach((fn) => { try { fn('theme', o.id); } catch (e) { if (this.log) this.log.error('theme', e); } });
        this.taking = false;
    }
}

module.exports = { ThemeShare, withSwitch, read, LOOK_MS };

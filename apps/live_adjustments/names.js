'use strict';
/**
 * names.js - the driver's own names for the maps and burble slots ("Pump 95", "Stock"), kept per tuner in the hidden
 * setting mapNames: { bm3: { map: ['Stock', ...] }, mgf: { map: [...], burb: [...] } }. An empty name is the number's own.
 *
 *   n.list('bm3')                  { map: [...], burb: [...] }
 *   n.open('bm3', 'map', 4, 1)     the editor over the page: four of them, numbered from 1
 *   n.view()                       what ui.js draws, or null; n.key(k), n.pick(i), n.done()
 */
const MAX = 16;
const LETTERS = ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];

class Names {
    constructor(o) { this.get = o.get; this.set = o.set; this.cur = null; }

    list(tuner) {
        const all = this.get('mapNames') || {}, mine = all[tuner] || {}, arr = (x) => (Array.isArray(x) ? x.map((s) => String(s || '').slice(0, MAX)) : []);
        return { map: arr(mine.map), burb: arr(mine.burb) };
    }

    open(tuner, what, count, first) {
        const names = this.list(tuner)[what];
        this.cur = { tuner, what, first, items: Array.from({ length: count }, (_, i) => names[i] || ''), at: 0, shift: !names[0] };
    }

    pick(i) { const c = this.cur; if (!c || i === c.at) return; this._save(); c.at = i; c.shift = !c.items[i]; }

    key(k) {
        const c = this.cur;
        if (!c) return;
        let s = c.items[c.at];
        if (k === 'shift') { c.shift = !c.shift; return; }
        if (k === 'del') s = s.slice(0, -1);
        else if (s.length < MAX && !(k === ' ' && (!s || s.slice(-1) === ' '))) s += c.shift ? k.toUpperCase() : k.toLowerCase();
        c.items[c.at] = s;
        c.shift = !s;
    }

    /** the editor closed (Done, another tab, the app left the screen): what was typed is kept */
    done() { if (this.cur) this._save(); this.cur = null; }

    _save() {
        const c = this.cur, all = Object.assign({}, this.get('mapNames')), mine = Object.assign({}, all[c.tuner]), names = c.items.map((s) => s.trim());
        if (JSON.stringify(mine[c.what] || []) === JSON.stringify(names)) return;
        mine[c.what] = names; all[c.tuner] = mine;
        this.set('mapNames', all);
    }

    view() {
        const c = this.cur;
        if (!c) return null;
        const l = LETTERS.map((r) => r.split('').map((k) => (c.shift ? k : k.toLowerCase())));
        return { items: c.items, first: c.first, at: c.at, text: c.items[c.at], shift: c.shift,
            keys: ['1234567890'.split(''), l[0], l[1], ['shift'].concat(l[2], ['del']), ['+', '-', ' ', '.', '%']] };
    }
}

module.exports = { Names, MAX };

'use strict';
/**
 * watches.js - Live Data's car signals, only the fields wanted now.
 *
 *   const w = new Watches({ signals, log, feed: (iface, field, value) => {}, poll: { iface: ms } });
 *   w.need({ iface: [fields] })   these from now on: an interface whose fields changed is watched anew (the old watch let
 *                                 go first: two at a time share one subscription in the car's middleware), one not named is let go
 *   w.list()                      the watches that are up
 */
class Watches {
    constructor(o) {
        this.signals = o.signals; this.log = o.log; this.feed = o.feed; this.poll = o.poll || {};
        this.at = {};
    }

    need(want) {
        Object.keys(Object.assign({}, this.at, want)).forEach((i) => {
            const fields = want[i] || [], cur = this.at[i], had = cur ? cur.fields : [];
            if (fields.length === had.length && fields.every((f) => had.indexOf(f) >= 0)) return;
            const next = this.at[i] = { fields: fields.slice(), sub: null, ready: null }, h = {};
            // a value still on its way from a watch replaced meanwhile counts for nothing
            fields.forEach((f) => { h[f] = (v) => { if (this.at[i] === next) this.feed(i, f, v); }; });
            const open = () => {
                if (this.at[i] !== next || !fields.length) return null;
                return this.signals.watch(i, '1', h, this.log, this.poll[i] ? { pollMs: this.poll[i] } : undefined).then((s) => { next.sub = s; return s; });
            };
            const drop = (s) => s && s.shutdown && s.shutdown();
            next.ready = (cur ? cur.ready.then(drop).catch(() => {}).then(open) : Promise.resolve(open()))
                .catch((e) => { this.log.warn('car signals ' + i.split('.').pop() + ': ' + (e && e.message || e)); return null; });
        });
    }

    ready() { return Promise.all(Object.keys(this.at).map((i) => this.at[i].ready)); }
    list() { return Object.keys(this.at).map((i) => this.at[i].sub).filter(Boolean); }
}

module.exports = { Watches };

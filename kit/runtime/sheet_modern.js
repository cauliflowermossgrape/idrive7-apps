'use strict';
/**
 * sheet.js - pages the kit draws over an app's own page with the GPU renderer (full-screen
 * layout, mgu-render/1): the settings and cards such as the Service app's item details.
 *
 * A sheet is driven by the display (display.js openSheet):
 *   draw(r, t)  draw on r (a 1600 x 520 Recorder, the app's page coordinates); returns the touch
 *               targets [{ x, y, w, h, act }] (act(): what a tap does; 'close' closes the sheet)
 *   move(d)     controller knob: d clicks (+ = clockwise)
 *   press()     controller press; back(): tilt left. Both return 'close' to close the sheet.
 *   moving()    (optional) something glides: drawn again at once; without it, always
 *   top()       (optional) the controller is at the sheet's top: pushed up, it goes to the header's tabs
 *   title       the header's text
 *
 *   listSheet(settings)     the app's settings: a row per setting, beside it the values to pick from
 *   cardSheet(spec)         a card: title, rows of label and value, action buttons
 */
const { withAlpha } = require('./canvas');
const { ordered } = require('./design');
const G = require('./gauges');
const K = require('./look');
const { t: translate } = require('./i18n');

const W = 1600, TOP = 46, BOTTOM = 512;
// the settings on the left, what the one in hand can be on the right
const LX = 24, LW = 880, RX = 960, RW = 604, ROW_H = 72, VALUE_H = 62, SWITCH_W = 66;

/* ---------------- drawing helpers ---------------- */
/** A word over a line of light (look.js button); on: lit in the theme's colour; opts.color: its own. */
function pill(r, t, x, y, w, h, label, on, opts) {
    const c = opts && opts.color;
    K.use(t.id);
    K.button(r, G, x, y, w, h, label, null, label, { main: on });
    if (c) r.fillRect(x + w * 0.2, y + h - 3, w * 0.6, 3, withAlpha(c, on ? 1 : 0.7));
}
/* A switch, its right edge at xr. */
function toggle(r, xr, cy, on) {
    const x = xr - SWITCH_W;
    r.roundRect(x, cy - 4, SWITCH_W, 8, 4, K.white(0.16));
    if (on) { K.glow(r, x + SWITCH_W / 2, cy, 46, K.C.glow, 0.34); r.roundRect(x, cy - 4, SWITCH_W - 13, 8, 4, K.C.accent); }
    r.circle(on ? xr - 13 : x + 13, cy, 14, on ? '#ffffff' : '#a3abb7');
}
const chevron = (r, x, cy, c) => r.polyline([[x, cy - 9], [x + 9, cy], [x, cy + 9]], 2.8, c);

/**
 * A scrolling column of rows, n of them, h high each: draw(i, y) draws one. Row `focus` is kept in view (it glides there;
 * a finger moves the list at once). Returns the rows' rects.
 */
function column(r, key, n, focus, x, y0, w, h, draw) {
    // (r.extra: the page reaches lower on screen, display.js)
    const bottom = BOTTOM + (r.extra || 0), H = bottom - y0, total = n * h, fy = focus * h;
    // st.y: where the list should be; st.show: where it is drawn.
    // The focused row is brought into view when the focus moves, so a finger can scroll it away.
    const st = column.scroll[key] || (column.scroll[key] = { y: 0, show: 0, focus: -1, drag: false });
    column.drawn.push(st);
    if (st.focus !== focus) {
        st.focus = focus;
        if (fy < st.y) st.y = fy;
        if (fy + h > st.y + H) st.y = fy + h - H;
    }
    st.y = Math.max(0, Math.min(st.y, Math.max(0, total - H)));
    st.show = st.drag || Math.abs(st.y - st.show) < 0.5 ? st.y : st.show + (st.y - st.show) * 0.35;
    const rects = [];
    r.clip(x - 40, y0, w + 80, H);
    for (let i = 0; i < n; i++) {
        const y = y0 + i * h - st.show;
        if (y + h < y0 || y > bottom) continue;
        draw(i, y);
        rects.push({ i, x, y: Math.max(y, y0), w, h: Math.min(y + h, bottom) - Math.max(y, y0) });
    }
    r.noclip();
    if (total > H) {
        // scroll position
        const bh = Math.max(40, H * H / total), by = y0 + (H - bh) * (st.show / (total - H));
        r.roundRect(x + w + 12, by, 4, bh, 2, K.white(0.3));
    }
    return rects;
}
column.scroll = {};
// the lists of the frame drawn last
column.drawn = [];
const gliding = () => column.drawn.some((st) => st.show !== st.y);

/** A row: { label, value, kind: 'toggle' | 'more' | 'radio', on, color }; here: the one in hand, a blade this strong. */
function row(r, o, x, y, w, here, strength, maxValue) {
    const cy = y + ROW_H / 2;
    if (here) K.blade(r, x, y + 3, w, ROW_H - 6, strength, 0); else K.hair(r, x + 14, y + ROW_H - 1, w - 20, 0.17);
    let right = x + w - 18;
    if (o.kind === 'toggle') { toggle(r, right, cy, o.on); right -= SWITCH_W + 22; } else if (o.kind === 'more') { chevron(r, right - 9, cy, here ? K.WHITE : K.DIM); right -= 34; } else if (o.kind === 'radio') { if (o.on) K.tick(r, right - 14, cy, 10, here ? K.WHITE : K.C.accent); right -= 44; }
    const vw = o.value != null ? Math.min(maxValue, r.textWidth(translate(String(o.value)), 24)) : 0;
    if (o.value != null) K.text(r, o.value, right, cy + 9, 24, here ? K.white(0.88) : K.DIM, { align: 'right', max: maxValue });
    K.text(r, o.label, x + 24, cy + 10, 27, o.color && !here ? o.color : K.white(here ? 1 : 0.86), { bold: here || !!o.color, max: right - vw - 24 - (x + 24) });
}
/** A list over the whole width: rows as row() takes them, from y0 down; returns their rects. */
function list(r, t, key, rows, focus, y0, controller) {
    return column(r, key, rows.length, focus, LX, y0, W - 2 * LX - 12, ROW_H, (i, y) => row(r, rows[i], LX, y, W - 2 * LX - 12, i === focus, controller ? 1 : 0.5, 560));
}
list.scroll = column.scroll;

/* ---------------- settings ---------------- */
function values(s, settings) {
    if (s.type === 'choice') return (s.options || []).map((o) => [o[0], o[1]]);
    if (s.type === 'number') {
        // a value's text in the unit chosen (mgu.js Settings.numberText: "labels", "unitBy")
        const text = (v) => (settings && settings.numberText ? settings.numberText(s, v)
            : s.labels && s.labels[String(v)] !== undefined ? s.labels[String(v)] : String(v) + (s.unit ? ' ' + s.unit : ''));
        return (s.steps || []).map((v) => [v, text(v) + (s.markDefault && v === s.default ? ' (default)' : '')]);
    }
    return null;
}

/**
 * opts: { version (the app's, shown at the settings' top), extra (() => the app's own rows at the bottom),
 *         first (() => the kit's own rows at the very top, e.g. Stop all) }
 */
function listSheet(settings, title, opts) {
    const version = opts && opts.version;
    // the app's own rows after its settings (top level only): [{ label, value (text or () => text), open(), color }]
    const extra = () => { try { return (opts && opts.extra && opts.extra()) || []; } catch (e) { return []; } };
    const first = () => { try { return (opts && opts.first && opts.first()) || []; } catch (e) { return []; } };
    const valueOf = (x) => (typeof x.value === 'function' ? x.value() : x.value);
    // the settings offered now (settings.shown: "hidden", "when"); those with one "group" are one row that
    // opens their own list ({ group, items })
    const offered = () => ordered(settings.schema).filter((s) => (settings.shown ? settings.shown(s) : !s.hidden));
    const entries = (group) => {
        const out = group ? [] : first().map((x) => ({ extra: x }));
        offered().forEach((s) => {
            if (group) { if (s.group === group) out.push(s); return; }
            if (!s.group) { out.push(s); return; }
            if (!out.some((e) => e.group === s.group)) out.push({ group: s.group, items: [] });
        });
        if (!group) extra().forEach((x) => out.push({ extra: x }));
        return out;
    };
    const sh = {
        title: title || 'Settings',
        focus: 0, open: null, sub: 0,        // open: the setting whose values are listed
        group: null, gfocus: 0,              // group: the group whose settings are listed (focus kept in gfocus)
        controller: false,                  // the controller was used: show where it is
        child: null,                         // an extra row's own sheet, shown in the settings' place
        rows() {
            return entries(this.group).map((s) => (s.extra ? { label: s.extra.label, value: valueOf(s.extra), kind: s.extra.color ? null : 'more', color: s.extra.color }
                : s.group && !s.key ? { label: s.group, kind: 'more' }
                    : s.type === 'bool' ? { label: s.label, kind: 'toggle', on: !!settings.get(s.key) }
                        : { label: s.label, value: settings.display(s.key), kind: values(s) ? 'more' : null }));
        },
        draw(r, t) {
            column.drawn = [];
            // (its taps through fromChild too, so its Back / 'close' comes back here)
            // (a child that fails to draw is dropped, and the error goes to display.js's log: the settings come
            // back on the next frame rather than a blank sheet)
            if (this.child) {
                try { return (this.child.draw(r, t) || []).map((q) => Object.assign({}, q, { act: () => this.fromChild(q.act && q.act()) })); } catch (e) { this.child = null; throw e; }
            }
            K.stage(r, t);
            const rows = this.rows();
            // a switch that hid settings below the focus ("when"): the focus stays on the list
            if (!this.open) this.focus = Math.min(this.focus, rows.length - 1);
            const targets = [], at = this.controller, top = TOP + 74;
            const s = this.open || entries(this.group)[Math.max(0, this.focus)] || null, bool = !!s && s.type === 'bool';
            // the header's tab names the sheet; a group names itself here
            if (this.group) K.text(r, this.group, LX + 14, TOP + 44, 36, K.WHITE, { bold: true, max: LW - 20 });
            else if (version) K.text(r, 'Version ' + version, LX + 14, TOP + 42, 24, K.DIM, { max: LW - 20 });
            // the settings: the one the controller is on (or tapped last) is the blade, dimmer while its values are picked from
            const act = (i) => () => { this.open = null; this.focus = i; return this.choose(); };
            column(r, this.listKey(), rows.length, this.focus, LX, top, LW, ROW_H, (i, y) => {
                row(r, rows[i], LX, y, LW, i === this.focus, at && !this.open ? 1 : 0.5, 360);
            }).forEach((q) => targets.push(Object.assign(q, { act: act(q.i) })));
            // Back (values, a group) / Done (the settings): top right (the controller reaches it turning up from the first
            // row: place -1)
            const bw = 150, bx = RX + RW - bw, by = TOP + 6, h = 50, end = this.open || this.group ? 'Back' : 'Done';
            const lit = at && (this.open ? this.sub : this.focus) === -1;
            K.button(r, G, bx, by, bw, h, end, null, end, { main: lit });
            targets.push({ x: bx - 10, y: by - 6, w: bw + 20, h: h + 12, act: () => this.back() });
            if (!s) return targets;
            // beside them what the setting can be: its values, or the settings of its group
            const name = s.extra ? s.extra.label : s.key ? s.label : s.group;
            K.text(r, name, RX + 14, TOP + 42, 30, K.WHITE, { bold: true, max: RW - bw - 40 });
            K.hair(r, RX, top - 6, RW, 0.4);
            const vals = s.key ? values(s, settings) : null, cur = s.key ? settings.get(s.key) : null;
            if (s.extra) {
                if (s.extra.value) K.text(r, valueOf(s.extra), RX + 24, top + 42, 24, K.SOFT, { max: RW - 40 });
            } else if (!s.key) entries(s.group).slice(0, 7).forEach((m, i) => K.text(r, m.label, RX + 24, top + 42 + i * 46, 24, K.SOFT, { max: RW - 40 }));
            else if (bool || vals) {
                const list = bool ? [[true, 'On'], [false, 'Off']] : vals, picked = list.findIndex((v) => (bool ? v[0] === !!cur : v[0] === cur));
                column(r, 'v_' + s.key, list.length, this.open ? Math.max(0, this.sub) : Math.max(0, picked), RX, top, RW, VALUE_H, (i, y) => {
                    const on = i === picked, here = !!this.open && i === this.sub, cy = y + VALUE_H / 2;
                    if (here) K.blade(r, RX, y + 3, RW, VALUE_H - 6, 1, 0); else K.hair(r, RX + 14, y + VALUE_H - 1, RW - 20, 0.13);
                    K.text(r, list[i][1], RX + 24, cy + 9, 26, here || on ? K.WHITE : K.SOFT, { bold: on, max: RW - 90 });
                    if (on) K.tick(r, RX + RW - 34, cy, 10, here ? K.WHITE : K.C.accent);
                }).forEach((q) => targets.push(Object.assign(q, { act: () => { this.pick(s, list[q.i][0]); } })));
            }
            return targets;
        },
        /** Something glides: display.js draws it again at once, else about once a second. A child sheet says it itself, or is always drawn. */
        moving() { return this.child ? !this.child.moving || this.child.moving() : gliding(); },
        listKey() { return this.group ? 'g_' + this.group : 'settings'; },
        pick(s, v) { if (v !== settings.get(s.key)) settings.set(s.key, v, 'user'); this.open = null; },
        /** the list a finger at x is on: the settings, or right of them the values */
        listAt(x) {
            const s = this.open || entries(this.group)[Math.max(0, this.focus)];
            return s && s.key && (x == null ? this.open : x >= RX - 20) ? 'v_' + s.key : this.listKey();
        },
        /** the controller is on Done / Back: pushed up from here it goes to the header's tabs */
        top() { if (this.child) return this.child.top ? this.child.top() : false; return (this.open ? this.sub : this.focus) === -1; },
        /** touch: the list under the finger (x) moved by dy (px, + = further down the list) while the finger is on it */
        scroll(dy, x) {
            if (this.child) { if (this.child.scroll) this.child.scroll(dy, x); return; }
            const st = column.scroll[this.listAt(x)];
            if (st) { st.y += dy; st.drag = true; this.dragged = st; }
        },
        release() {
            if (this.child) { if (this.child.release) this.child.release(); return; }
            if (this.dragged) this.dragged.drag = false;
            this.dragged = null;
        },
        /** what the child sheet's press / back / tap returned: its 'close' brings the settings back */
        fromChild(res) { return Promise.resolve(res).then((v) => { if (v === 'close') this.child = null; return null; }); },
        move(d) {
            if (this.child) { this.child.move(d); return; }
            this.controller = true;
            const n = (this.open ? values(this.open, settings) : this.rows()).length;
            if (this.open) this.sub = Math.max(-1, Math.min(n - 1, this.sub + d));
            else this.focus = Math.max(-1, Math.min(n - 1, this.focus + d));
        },
        press() {
            if (this.child) return this.fromChild(this.child.press());
            this.controller = true;
            if ((this.open ? this.sub : this.focus) === -1) { const r = this.back(); if (this.open === null) this.focus = Math.max(0, this.focus); return r; }
            return this.choose();
        },
        choose() {
            if (this.open) {
                const v = values(this.open, settings)[this.sub];
                if (v) this.pick(this.open, v[0]); else this.open = null;
                return null;
            }
            const s = entries(this.group)[this.focus];
            if (!s) return null;
            // (an open() that throws leaves the settings as they are; display.js logs it)
            if (s.extra) { const c = s.extra.open && s.extra.open(); if (c) this.child = c; return null; }
            if (s.group && !s.key) { this.group = s.group; this.gfocus = this.focus; this.focus = 0; return null; }
            if (s.type === 'bool') settings.set(s.key, !settings.get(s.key), 'user');
            else if (values(s)) {
                this.open = s;
                this.sub = Math.max(0, values(s).findIndex((v) => v[0] === settings.get(s.key)));
            } else settings.cycle(s.key, 'user');
            return null;
        },
        back() {
            if (this.child) return this.fromChild(this.child.back());
            if (this.open) { this.open = null; return null; }
            if (this.group) { this.group = null; this.focus = this.gfocus; return null; }
            return 'close';
        },
    };
    return sh;
}

/* ---------------- card ---------------- */
/**
 * spec: { title, heading, subtitle, color, rows: [[label, value]], note, actions: [{ label, run, color, primary }] }
 * (rows / note / actions may be functions, read on each frame). An action's run() may return
 * 'close' (or a promise of it).
 */
function cardSheet(spec) {
    const get = (k) => (typeof spec[k] === 'function' ? spec[k]() : spec[k]);
    const sh = {
        title: spec.title || '',
        focus: 0, controller: false, onClose: null,
        draw(r, t) {
            K.stage(r, t);
            const targets = [], actions = get('actions') || [], x = LX + 14, w = W - 2 * x, bottom = BOTTOM + (r.extra || 0) - 14;
            this.focus = Math.max(-1, Math.min(this.focus, actions.length - 1));
            const cw = 150, cx = W - LX - 12 - cw, cy = TOP + 6;
            K.text(r, get('heading') || '', x, TOP + 48, 40, K.WHITE, { bold: true, max: w - cw - 40 });
            const sub = get('subtitle');
            if (sub) K.text(r, sub, x, TOP + 86, 25, get('color') || K.SOFT, { max: w - cw - 40 });
            K.button(r, G, cx, cy, cw, 50, 'Close', null, 'close', { main: this.controller && this.focus === -1 });
            targets.push({ x: cx - 10, y: cy - 6, w: cw + 20, h: 62, act: () => 'close' });
            // label / value tiles
            const rows = (get('rows') || []).filter(Boolean), gap = 14, tw = (w - (rows.length - 1) * gap) / Math.max(1, rows.length), ty = TOP + 124, th = 132;
            rows.forEach((rw, i) => {
                const tx = x + i * (tw + gap);
                K.tile(r, tx, ty, tw, th);
                K.text(r, rw[0], tx + 18, ty + 36, 22, K.DIM, { max: tw - 30 });
                K.text(r, rw[1] == null ? '--' : rw[1], tx + 18, ty + 100, 44, rw[2] || K.WHITE, { bold: true, max: tw - 30 });
            });
            const note = get('note');
            if (note) K.text(r, note, x, ty + th + 46, 24, K.SOFT, { max: w });
            // actions: bottom right
            let ax = W - LX - 12;
            const ay = bottom - 60;
            for (let i = actions.length - 1; i >= 0; i--) {
                const a = actions[i], aw = Math.max(220, r.textWidth(translate(a.label), 25, { font: 'bold' }) + 70);
                ax -= aw;
                pill(r, t, ax, ay, aw, 58, a.label, this.controller ? i === this.focus : !!a.primary, { color: a.color });   // (-1: Close)
                targets.push({ x: ax, y: ay, w: aw, h: 58, act: () => a.run && a.run() });
                ax -= 20;
            }
            return targets;
        },
        move(d) {
            this.controller = true;
            const n = (get('actions') || []).length;
            this.focus = Math.max(-1, Math.min(n - 1, this.focus + d));     // -1: Close
        },
        press() {
            this.controller = true;
            if (this.focus === -1) return 'close';
            const a = (get('actions') || [])[this.focus];
            return a && a.run ? a.run() : null;
        },
        back() { return 'close'; },
        /** drawn again once a second, and after a press or a turn */
        moving() { return false; },
        /** on Close: pushed up, the controller goes to the header's tabs */
        top() { return this.focus === -1; },
    };
    return sh;
}

module.exports = { listSheet, cardSheet, list, pill, TOP };

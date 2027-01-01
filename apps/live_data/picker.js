'use strict';
/**
 * picker.js - Live Data's sheets (kit/sheet.js: drawn over the page where the kit runs the screen), in the pages' look.
 *
 *   valueSheet(o)  a gauge's value on one screen: the groups on the left, the values of the one shown on the right
 *                  with what each reads now; a tap on a value takes it. o:
 *                    title             the sheet's heading ('Gauge 2')
 *                    groups()          [{ name, items: [{ key, fav, name, text() -> { text, dim } }] }]
 *                    current           the key the gauge has (null: none)
 *                    choose(c)         c = [key, fav] or null (an empty gauge)
 *   layoutSheet(o) a screen's layout from small pictures of them, and the screen's removal. o:
 *                    title, layouts    the heading, [{ id, name, slots }]
 *                    boxes(l, x, y, w, h)  where layout l has its gauges
 *                    layout, setLayout(id)
 *                    remove()          (optional) removes the screen (pressed twice)
 *   priceSheet(o)  the fuel price: buttons 10 / 1.00 / 0.10 / 0.01, the knob a step that fits the price (0.10
 *                  under 20, 1 under 200, else 10: HUF, CZK or JPY prices in hundreds). o:
 *                    price(), nudge(by), keep(), currency()
 *
 * All: a finger drags the list (scroll / release), the knob moves the choice (move), press takes it,
 * push left (back) goes from the values to the groups or closes.
 */
const L = require('./kit/look');
const { WHITE, DIM, SOFT, ORANGE, white, hair } = L;

const X0 = 40, X1 = 1560, TOP = 112, FLOOR = 512;
const NAV = 340, GROUP_H = 45, VX = X0 + NAV + 24, VW = (X1 - VX) / 2, VALUE_H = 50;
const T = (r, s, x, y, size, colour, o) => L.text(r, s, x, y, size, colour, o);

/** a word over a line of light; on: the knob is on it */
function button(r, targets, x, y, w, h, label, on, act, main) {
    if (on) L.blade(r, x, y, w, h);
    else {
        L.ramp(r, x, y, w, h, main ? L.R.red : L.R.pale, main ? 0.3 : 0.09);
        L.ramp(r, x, y + h - 3, w, 3, main ? L.R.redLine : L.R.pale, main ? 0.95 : 0.38);
    }
    T(r, label, x + w / 2, y + h / 2 + 9, 25, on || main ? WHITE : '#d5dde8', { bold: true, align: 'center', max: w - 16 });
    targets.push({ x, y, w, h, act });
}
/** a list's place: glides to where it should be, follows a finger at once; row at (h high) is brought into view when it moves */
function slide(st, at, h, total, room) {
    if (st.at !== at) {
        st.at = at;
        if (at >= 0) { if (at * h < st.y) st.y = at * h; if ((at + 1) * h > st.y + room) st.y = (at + 1) * h - room; }
    }
    st.y = Math.max(0, Math.min(st.y, Math.max(0, total - room)));
    st.show = st.show === undefined || st.drag || Math.abs(st.y - st.show) < 0.5 ? st.y : st.show + (st.y - st.show) * 0.35;
    return st.show;
}
function bar(r, x, room, total, y) {
    if (total <= room) return;
    const h = Math.max(40, room * room / total);
    r.roundRect(x, TOP, 5, room, 2, white(0.1)); r.roundRect(x, TOP + (room - h) * y / (total - room), 5, h, 2, white(0.4));
}

function valueSheet(o) {
    const groups = o.groups();
    // where the gauge's value is: that group, that value
    let gi = 0, ii = 0, had = false;
    if (o.current !== null) groups.forEach((g, i) => g.items.forEach((it, j) => { if (!had && it.key === o.current) { gi = i; ii = j; had = true; } }));
    const lists = {}, left = { y: 0 };
    let room = FLOOR - TOP;
    return {
        title: o.title,
        group: gi,                       // the group shown
        sub: ii,                         // in the values: -1 = Empty gauge / Close above them
        inValues: groups.length > 0,     // the knob moves in the values (else in the groups)
        controller: false,
        items() { const g = groups[this.group]; return g ? g.items : []; },
        place() { const k = this.group; return lists[k] || (lists[k] = { y: 0 }); },
        draw(r, t) {
            L.stage(r, t);
            const targets = [], knob = this.controller;
            room = FLOOR + (r.extra || 0) - TOP;
            T(r, o.title, X0, 97, 36, WHITE, { bold: true, max: 640 });
            button(r, targets, X1 - 150, 56, 150, 46, 'Close', knob && this.inValues && this.sub === -1, () => 'close');
            if (o.current !== null) button(r, targets, X1 - 150 - 12 - 210, 56, 210, 46, 'Empty gauge', knob && this.inValues && this.sub === -2, () => { o.choose(null); return 'close'; });
            // the groups
            const gy = slide(left, this.group, GROUP_H, groups.length * GROUP_H, room);
            r.clip(X0 - 6, TOP, NAV + 10, room);
            groups.forEach((g, i) => {
                const y = TOP + i * GROUP_H - gy, on = i === this.group;
                if (y + GROUP_H < TOP || y > TOP + room) return;
                if (on) { if (!knob || !this.inValues) L.blade(r, X0, y + 2, NAV - 10, GROUP_H - 4); else L.ramp(r, X0, y + 2, NAV - 10, GROUP_H - 4, L.R.red, 0.3); }
                else if (i && i - 1 !== this.group) hair(r, X0 + 16, y, NAV - 50, 0.17);
                T(r, g.name, X0 + (on ? 24 : 18), y + GROUP_H / 2 + 9, 26, on ? WHITE : white(0.7), { bold: true, max: NAV - 50 });
                const a = Math.max(y, TOP), b = Math.min(y + GROUP_H, TOP + room);
                if (b - a > 16) targets.push({ x: X0, y: a, w: NAV - 10, h: b - a, act: () => { this.controller = false; this.group = i; this.sub = 0; this.inValues = true; return null; } });
            });
            r.noclip();
            // its values, side by side
            const items = this.items(), lines = Math.ceil(items.length / 2), at = this.sub < 0 ? -1 : Math.floor(this.sub / 2);
            const vy = slide(this.place(), at, VALUE_H, lines * VALUE_H, room);
            if (!items.length) T(r, 'Nothing to show', VX + VW, 300, 29, DIM, { align: 'center' });
            r.clip(VX - 6, TOP, X1 - VX + 12, room);
            items.forEach((it, i) => {
                const x = VX + (i % 2) * VW, y = TOP + Math.floor(i / 2) * VALUE_H - vy, w = VW - 16;
                if (y + VALUE_H < TOP || y > TOP + room) return;
                const has = it.key === o.current, on = knob ? this.inValues && i === this.sub : has, v = it.text(), cy = y + VALUE_H / 2;
                if (on) L.blade(r, x, y + 2, w, VALUE_H - 4); else if (i > 1) hair(r, x + 14, y, w - 30, 0.2);
                if (has) L.tick(r, x + 24, cy, 9, WHITE);
                const tx = x + (has ? 46 : on ? 22 : 14), vw = T(r, v.text, x + w - 14, cy + 9, 26, on ? WHITE : v.dim ? DIM : v.warn ? ORANGE : WHITE, { lit: true, bold: !v.dim, align: 'right', max: 180 });
                T(r, it.name, tx, cy + 9, 26, on || has ? WHITE : SOFT, { max: x + w - 34 - vw - tx, cut: true });
                const a = Math.max(y, TOP), b = Math.min(y + VALUE_H, TOP + room);
                if (b - a > 16) targets.push({ x, y: a, w, h: b - a, act: () => this.choose(i) });
            });
            r.noclip();
            bar(r, X1 - 5, room, lines * VALUE_H, vy);
            return targets;
        },
        /** the values in sight (read while the sheet shows them) */
        listed() { const st = this.place(), from = Math.max(0, Math.floor(st.y / VALUE_H)); return this.items().slice(from * 2, (from + Math.ceil(room / VALUE_H) + 1) * 2); },
        top() { return this.inValues && this.sub < 0; },
        // (x: where the finger is; the groups or the values follow it)
        scroll(dy, x) { const st = x !== undefined && x < VX - 12 ? left : this.place(); st.y += dy; st.drag = true; },
        release() { left.drag = false; this.place().drag = false; },
        move(d) {
            const first = !this.controller;
            this.controller = true;
            if (first) return;                        // the first click shows where it is
            const n = this.items().length;
            if (this.inValues) this.sub = Math.max(o.current !== null ? -2 : -1, Math.min(n - 1, this.sub + d));
            else { this.group = Math.max(0, Math.min(groups.length - 1, this.group + d)); this.sub = 0; }
        },
        press() {
            this.controller = true;
            if (!this.inValues) { this.inValues = true; this.sub = Math.max(0, this.items().findIndex((it) => it.key === o.current)); return null; }
            if (this.sub === -1) return 'close';
            if (this.sub === -2) { o.choose(null); return 'close'; }
            return this.choose(this.sub);
        },
        choose(i) {
            const it = this.items()[i];
            if (!it) return null;
            o.choose([it.key, it.fav]);
            return 'close';
        },
        back() {
            if (this.inValues && this.controller) { this.inValues = false; return null; }
            return 'close';
        },
    };
}

function layoutSheet(o) {
    const COLS = 5, w = (X1 - X0) / COLS, h = 196;
    return {
        title: o.title,
        focus: Math.max(0, o.layouts.findIndex((l) => l.id === o.layout)),      // -1 Close, -2 Remove this screen
        controller: false,
        armedAt: 0,
        armed() { return Date.now() - this.armedAt < 5000; },
        draw(r, t) {
            L.stage(r, t);
            const targets = [], knob = this.controller;
            T(r, o.title, X0, 97, 36, WHITE, { bold: true, max: 640 });
            button(r, targets, X1 - 150, 56, 150, 46, 'Close', knob && this.focus === -1, () => 'close');
            if (o.remove) button(r, targets, X1 - 150 - 12 - 420, 56, 420, 46, this.armed() ? 'Press again to remove this screen' : 'Remove this screen', knob && this.focus === -2, () => this.remove(), this.armed());
            o.layouts.forEach((l, i) => {
                const x = X0 + (i % COLS) * w, y = TOP + 6 + Math.floor(i / COLS) * h, has = l.id === o.layout, on = knob ? i === this.focus : has;
                const c = on ? WHITE : white(0.62), pw = w - 60, ph = h - 70;
                if (on) { L.ramp(r, x + 4, y, w - 16, h - 12, L.R.red, 0.3); L.ramp(r, x + 4, y + h - 15, w - 16, 3, L.R.redLine, 0.95); }
                o.boxes(l, x + 24, y + 12, pw, ph).forEach((b, k) => {
                    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
                    if (l.slots[k] === 'dial') { const q = Math.min(b.w, b.h) / 2 - 6; r.arc(cx, cy + 3, q - 4, q, -135, 135, white(0.2)); r.arc(cx, cy + 3, q - 4, q, -135, 50, on ? WHITE : L.C.line); } else {
                        L.tile(r, b.x + 2, b.y + 2, b.w - 4, b.h - 4);
                        if (l.slots[k] === 'bar') { r.fillRect(b.x + 14, cy + 4, b.w - 28, 5, white(0.2)); r.fillRect(b.x + 14, cy + 4, (b.w - 28) * 0.65, 5, on ? WHITE : L.C.line); } else r.fillRect(b.x + 14, cy - 3, Math.min(44, b.w - 28), 7, c);
                    }
                });
                T(r, l.name, x + w / 2 - 4, y + h - 28, 24, c, { bold: true, align: 'center', max: w - 40 });
                targets.push({ x: x + 4, y, w: w - 16, h: h - 12, act: () => this.take(i) });
            });
            return targets;
        },
        remove() {
            // once marks it, again within 5 s removes it (a touch can't remove a screen by chance)
            if (this.armed()) { o.remove(); return 'close'; }
            this.armedAt = Date.now();
            return null;
        },
        take(i) { o.setLayout(o.layouts[i].id); return 'close'; },
        top() { return this.focus < 0; },
        move(d) { this.controller = true; this.focus = Math.max(o.remove ? -2 : -1, Math.min(o.layouts.length - 1, this.focus + d)); },
        press() { this.controller = true; return this.focus === -1 ? 'close' : this.focus === -2 ? this.remove() : this.take(this.focus); },
        back() { return 'close'; },
    };
}

function priceSheet(o) {
    const steps = [[-10, '-10'], [-1, '-1.00'], [-0.1, '-0.10'], [-0.01, '-0.01'], [0.01, '+0.01'], [0.1, '+0.10'], [1, '+1.00'], [10, '+10']];
    const knob = () => (o.price() < 20 ? 0.1 : o.price() < 200 ? 1 : 10);
    const keep = () => { o.keep(); return 'close'; };
    return {
        title: 'Fuel price',
        draw(r, t) {
            L.stage(r, t);
            const targets = [], bw = 168, gap = 12, x0 = 800 - (steps.length * bw + (steps.length - 1) * gap) / 2;
            T(r, 'Fuel price', X0, 97, 36, WHITE, { bold: true });
            T(r, o.price().toFixed(2), 800, 232, 120, WHITE, { bold: true, lit: true, align: 'center' });
            T(r, o.currency() + ' a litre', 800, 278, 26, DIM, { align: 'center' });
            steps.forEach(([d, label], i) => button(r, targets, x0 + i * (bw + gap), 318, bw, 60, label, false, () => { o.nudge(d); return null; }));
            button(r, targets, 670, 404, 260, 60, 'Keep', false, keep, true);
            const k = knob();
            T(r, 'Knob: ±' + (k < 1 ? k.toFixed(2) : k) + '  ·  press: keep  ·  this trip, and trips that had no price, follow it; the others keep theirs', 800, 500, 20, DIM, { align: 'center', max: 1480 });
            return targets;
        },
        move(d) { o.nudge(d * knob()); },
        press: keep,
        back: keep,
        top() { return true; },
    };
}

module.exports = { valueSheet, layoutSheet, priceSheet };

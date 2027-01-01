'use strict';

const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const K = require('./kit/look');
const { modern } = require('./kit/design');
const { withAlpha, mix } = require('./kit/canvas');
const { fitText } = require('./kit/text-layout');
const { t: translate, getLanguage, plural } = require('./kit/i18n');
const C = require('./catalog');
const E = require('./egs');
const Reader = require('./reader');
const DEMO = require('./demo');

// the classic theme's pages, all always there
const CLASSIC_PAGES = { live: 'Live', clutches: 'Clutches', shifts: 'Shifts', map: 'Map', temps: 'Thermal', details: 'Details', gears: 'Reference' };
// the modern theme's pages; those in OPTION are shown when switched on in Settings
const PAGES = { live: 'Gearbox', graph: 'Temperatures', shifts: 'Shifts', table: 'Shift table', clutches: 'Clutches', temps: 'Heat history', details: 'Details', gears: 'Gears', help: 'Understanding the data' };
const OPTION = { graph: 'graphPage', table: 'tablePage', help: 'helpPage', temps: 'tempPage', details: 'detailPage', gears: 'gearPage' };
// a page only one theme has: where the other theme goes on
const NEAREST = { map: 'shifts', table: 'shifts', graph: 'live', help: 'gears' };
const PACKS = ['A', 'B', 'C', 'D', 'E'];
const BLUE = '#81c4ff', TEAL = '#49c9ba';
const CLUTCH_DIDS = ['413A', '4140', '4130', '4131', '418A', '4189', '418B', '418C'];
const DETAIL_DIDS = ['41A0', '41A1', '41B3', '41B4', '412F', '415F', '41B0', '41B1', '6081', '6090', 'DB03', 'DB04'];
const n = (v, digits) => E.finite(v) ? v.toFixed(digits || 0) : '--';
const signed = (v, digits) => E.finite(v) ? (v > 0 ? '+' : '') + n(v, digits) : '--';
function age(rec) {
    if (!rec || !rec.at) return 'not read';
    const seconds = Math.max(0, Math.round((Date.now() - rec.at) / 1000));
    return (rec.cached ? translate('saved') + ' ' : rec.error ? translate('last good') + ' ' : '')
        + (seconds < 60 ? seconds + translate('s ago') : seconds < 3600 ? Math.floor(seconds / 60) + translate('m ago') : Math.floor(seconds / 3600) + translate('h ago'));
}
function fit(cv, s, max, size) {
    if (getLanguage() === 'zh-CN') return fitText(cv, String(s || ''), size, max);
    s = String(s || '');
    while (s.length > 4 && cv.textWidth(s, size) > max) s = s.slice(0, -4) + '..';
    return s;
}

// the converter clutch as a driver would say it (egs.js TCC: the EGS's own states)
const CONVERTER = { 0: 'Open', 1: 'Slipping', 2: 'Slipping', 3: 'Locked', 4: 'Locked', 8: 'Opening', 9: 'Closing', 10: 'Closing', 11: 'Closing', 12: 'Closing' };
const MAPS = [['1', 'Map 1'], ['2', 'Map 2'], ['cold1', 'Cold 1'], ['cold2', 'Cold 2']];

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const reader = new Reader(ctx);
        // temperatures come from the EGS in °C; shown in the unit picked in Settings (as M Vitals)
        const fahr = () => settings.get('tempUnit') === 'f';
        const tU = () => (fahr() ? '°F' : '°C');
        const T = (c) => (E.finite(c) ? (fahr() ? c * 9 / 5 + 32 : c) : null);
        const tN = (c, digits) => n(T(c), digits);
        // "-40..-20" / ">160" (°C bands from the catalog) in the picked unit
        const tRange = (s) => String(s).split('..').map((part) => part.replace(/-?\d+/, (x) => tN(Number(x)))).join(modern() ? ' – ' : '..');
        let page = 'live', shift = 0, thermal = 0, thermalTable = false, detailMode = 0;
        const names = () => (modern() ? PAGES : CLASSIC_PAGES);
        const pages = () => Object.keys(names()).filter((k) => !modern() || !OPTION[k] || settings.get(OPTION[k]) === true);
        // px below the page where the kit runs the screen with no bar (G.pageBottom), else 0: the pages space their
        // rows with it so the last one ends G.MARGIN over the panels' bottom (512 + ex)
        let ex = 0;
        // the Details lists scroll (scrolled): their offsets, and the records in view (read)
        const scroll = { faults: { y: 0, max: 0 }, records: { y: 0, max: 0 } };
        let recordIds = null;
        // demo data: Always, or Auto while the diagnostic link is not up (no car)
        const demo = () => settings.get('demo') === 'on' || (settings.get('demo') === 'auto' && !(reader.diag && reader.diag.available));
        // the records, gear names and maps of the EGS on the car (reader.js: a variant's own catalog, else GSZFBCE's)
        const cat = () => (demo() ? C : reader.catalog);
        const records = () => demo() ? DEMO.records : reader.records;
        const rec = (d) => records()[d];
        const values = (d) => rec(d) && rec(d).ok ? rec(d).values : [];
        const value = (d, i) => values(d)[i || 0];
        // the cold maps: in the modern theme only with their option on
        const families = () => MAPS.filter((f) => !modern() || !/cold/.test(f[0]) || settings.get('coldMaps') === true);
        const family = () => { const f = String(settings.get('mapFamily')); return families().some((x) => x[0] === f) ? f : '1'; };
        const maps = () => E.shiftRecords(family(), settings.get('shiftGroup'), cat());
        const chosen = () => { const xs = maps(); if (shift >= xs.length) shift = 0; return xs[shift]; };
        const thermalDid = () => thermal % 2 ? '4440' : '4441';
        // a shift table with maps in this family: cold maps hold single upshifts only, map 2 has no skip downshifts
        const groupHas = (f, g) => !(/cold/.test(f) && g !== 'up') && E.shiftRecords(f, g, cat()).length > 0;
        // another map, and the upshifts where it has no table for the current group
        function setFamily(f) {
            if (f === family()) return;
            settings.set('mapFamily', f);
            if (!groupHas(f, settings.get('shiftGroup'))) settings.set('shiftGroup', 'up');
        }

        const SESSION = ['6000', '6005', '601D'];
        /** What the modern theme's open page shows, the oil first (the chips too where they are drawn). */
        function wantedModern() {
            let ds = ['6000'];
            if (page === 'live' || page === 'graph') ds = SESSION.concat(['DA2E', 'DA2A', 'DA34', 'DA22']);
            if (page === 'graph') ds = ds.concat(['DB03']);
            if (page === 'clutches') ds = ds.concat(CLUTCH_DIDS);
            if (page === 'shifts' || page === 'table') {
                ds = ds.concat(maps().map((x) => x.did), ['4133', '4134', '4136', '4137', '41B9', '41BA']);
                if (/cold/.test(family())) ds = ds.concat([family() === 'cold2' ? '41B7' : '41B6']);
            }
            if (page === 'temps') ds = ds.concat([thermalDid(), '4441', '4440']);
            if (page === 'details') {
                if (detailMode === 0) ds = ds.concat(DETAIL_DIDS);
                if (detailMode === 2) ds = ds.concat(recordIds || Object.keys(cat().records).sort().slice(0, 10));
            }
            return ds;
        }
        /**
         * What the EGS is asked for: what the open page shows; after it, in either theme and on every page, the gear and
         * the temperatures, so the session's graph goes on.
         */
        function wanted() {
            const at = pages();
            if (at.indexOf(page) < 0) page = at.indexOf(NEAREST[page]) >= 0 ? NEAREST[page] : at[0];
            reader.wantFaults = page === 'details' && detailMode === 1;
            reader.setWanted((modern() ? wantedModern() : classic.wanted()).concat('DA2E', SESSION));
        }
        const go = (k) => { if (k && k !== page) { page = k; wanted(); } };

        ui.onClick('BTN_PAGE', () => { const p = pages(); go(p[(p.indexOf(page) + 1) % p.length]); });
        // a finger dragged on a Details list, or the controller turned on it (cv.scroll): that list moves
        ctx.onScroll((dy) => {
            const s = page !== 'details' ? null : detailMode === 1 ? scroll.faults : detailMode === 2 ? scroll.records : null;
            if (!s) return false;
            const y = G.clamp(s.y + dy, 0, s.max), moved = y !== s.y;
            s.y = y;
            return moved;
        });
        // the current tab tapped again reads its page again, unless the tap closed Settings
        ctx.onTab((i, closedSheet) => { const k = pages()[i]; if (k !== page) go(k); else if (!closedSheet) reader.refresh(); });
        ui.onClick('BTN_SELECT', () => {
            if (!modern()) { classic.select(); wanted(); return; }
            if (page === 'shifts' || page === 'table') shift = (shift + 1) % Math.max(1, maps().length);
            if (page === 'temps') { if (thermalTable) thermal = (thermal + 1) % 2; thermalTable = !thermalTable; }
            if (page === 'details') {
                // the records a page at a time first, then the next view
                const s = scroll.records;
                if (detailMode === 2 && s.y < s.max) s.y = Math.min(s.max, s.y + 380);
                else { detailMode = (detailMode + 1) % 3; s.y = 0; }
            }
            wanted();
        });
        ui.onClick('BTN_ACTION', () => {
            if (!modern()) { classic.action(); return; }
            if (page !== 'shifts' && page !== 'table') { reader.refresh(); return; }
            const f = families().map((x) => x[0]);
            setFamily(f[(f.indexOf(family()) + 1) % f.length]);
        });
        // where the kit runs the screen every page picks its items itself (and the tabs refresh): no bar
        ['BTN_SELECT', 'BTN_ACTION'].forEach((b) => ctx.hideButton(b));
        // another map keeps the shift (its tables list the same shifts in the same order); another table starts at its first
        settings.onChange((key) => { if (key === 'shiftGroup' || shift >= maps().length) shift = 0; wanted(); });

        /* ---------- for both themes' pages ---------- */
        function counterFor(s) {
            if (!s) return null;
            const f = family() === '2' || family() === 'cold2' ? 2 : 1;
            if (/cold/.test(family()) && s.toGear - s.fromGear === 1) return value(f === 2 ? '41BA' : '41B9', s.fromGear - 1);
            if (s.toGear > s.fromGear) return value(f === 2 ? '4136' : '4133', s.fromGear - 1);
            const xs = cat().shifts.filter((m) => m.family === f && m.toGear < m.fromGear);
            return value(f === 2 ? '4137' : '4134', xs.findIndex((m) => m.did === s.did));
        }
        function recordRow(cv, t, d, y) {
            const r = rec(d), meta = cat().records[d];
            cv.text(d, 44, y, 28, modern() ? t.text : BLUE, { font: 'num' });
            cv.text(fit(cv, meta.name.replace(/^_/, ''), 690, 24), 160, y, 24, t.text);
            const deg = meta.fields[0] && meta.fields[0].unit === '°C';
            const v = r && r.ok ? (r.decoded ? r.values.slice(0, 5).map((x) => deg ? tN(x) : n(x, meta.fields[0] && meta.fields[0].unit === 'bar' ? 2 : 0)).join(' / ') + (deg ? ' ' + tU() : '') : r.bytes + ' bytes / raw') : r && r.error || 'not read';
            cv.text(fit(cv, v, 440, 27), 1320, y, 27, t.text, { align: 'right' });
            cv.text(age(r), 1554, y, 21, t.dim, { align: 'right' });
        }
        /**
         * A list in panel p scrolled by s (as Fault Scanner's): its rows from y top (unscrolled), height px in all, cut
         * to the panel from y clipTop. draw(sy, from, to) draws them moved up by sy, only those between from and to.
         */
        function scrolled(cv, t, p, s, key, clipTop, top, height, draw) {
            const end = p.y + p.h - 12;                  // the list's last row ends 12 over the panel's bottom
            s.max = Math.max(0, top + height - end);
            s.y = G.clamp(s.y, 0, s.max);
            const sy = G.smooth('zf8Scroll:' + key, s.y, 22);
            cv.clip(p.x, clipTop, p.w, p.y + p.h - 4 - clipTop);
            draw(sy, clipTop, p.y + p.h - 4);
            cv.noclip();
            if (!s.max) return;
            // where the list is: a bar at the panel's right edge
            const vis = end - clipTop, bh = Math.max(40, vis * vis / (vis + s.max));
            const bar = { x: p.x + p.w - 11, y: clipTop + (vis - bh) * sy / s.max, w: 6, h: bh };
            cv.roundRect(bar.x, bar.y, bar.w, bar.h, 3, withAlpha(t.text, 0.3));
            // the controller: the title's button first, then the list (its bar in the selection colour while on it)
            cv.scroll = { y: clipTop, bar };
        }
        /* ---------- the classic theme's pages (design.js) ---------- */
        const classic = (() => {
            let pack = 0, graphMetric = 0, recordPage = 0;
            // row height for count G.table rows from top (rows start under its header) down to 4 over the panel's bottom,
            // their text in their middle (G.table's middle, rowList)
            const tableRow = (top, count) => Math.floor((508 + ex - top) / Math.max(1, count));

            /** What the open page shows, the oil and the gear first. */
            function shown() {
                let ds = ['6000', 'DA2E'];
                if (page === 'live') ds = ds.concat(['DA2A', 'DA34', '6005', '601D', 'DA22', 'DB03']);
                if (page === 'clutches') ds = ds.concat(CLUTCH_DIDS);
                if (page === 'shifts') {
                    ds = ds.concat(maps().map((x) => x.did), ['4133', '4134', '4136', '4137', '41B9', '41BA']);
                    if (/cold/.test(family())) ds = ds.concat([family() === 'cold2' ? '41B7' : '41B6']);
                }
                if (page === 'map' && chosen()) ds = ds.concat([E.mapValues(records(), chosen(), family()).did]);
                if (page === 'temps') ds = ds.concat(['4441', '4440', '6005', '601D']);
                if (page === 'details') {
                    if (detailMode === 0) ds = ds.concat(DETAIL_DIDS);
                    if (detailMode === 2) ds = ds.concat(recordIds || Object.keys(cat().records).sort().slice(recordPage * 7, recordPage * 7 + 7));
                }
                return ds;
            }
            /** The bar's Next item. */
            function select() {
                if (page === 'live') graphMetric = (graphMetric + 1) % 3;
                if (page === 'clutches') pack = (pack + 1) % 5;
                if (page === 'shifts' || page === 'map') shift = (shift + 1) % Math.max(1, maps().length);
                if (page === 'temps') thermal = (thermal + 1) % 2;
                if (page === 'details') {
                    if (detailMode === 2) recordPage = (recordPage + 1) % Math.ceil(Object.keys(cat().records).length / 7);
                    else detailMode = (detailMode + 1) % 3;
                }
            }
            /** The bar's View / refresh. */
            function action() {
                if (page === 'shifts') { go('map'); return; }
                if (page === 'map') {
                    const options = ['1', '2', 'cold1', 'cold2'];
                    setFamily(options[(options.indexOf(family()) + 1) % options.length]);
                    return;
                }
                if (page === 'details' && detailMode === 2) { detailMode = 0; wanted(); return; }
                reader.refresh();
            }

            function subtitle(cv, t, left, right) {
                cv.text(left, 26, 76, 24, t.text, { font: 'bold' });
                if (right) cv.text(right, 1574, 76, 19, t.dim, { align: 'right' });
            }
            /** A dim note after the page's title head (the data's age, or the bar's hint where the HMI has the bar), cut at x end. */
            function afterHead(cv, t, head, note, end) {
                const x = 26 + cv.textWidth(head, 24, { font: 'bold' }) + 30;
                cv.text(fit(cv, note, end - x, 19), x, 76, 19, t.dim);
            }
            /** Where the kit runs the screen: pills of w px from x, the current one filled; a tap or the controller picks one. Returns the end x. */
            function choices(cv, t, x, y, labels, w, current, pick, key) {
                labels.forEach((label, i) => { x += G.button(cv, t, x, y, w, 40, label, () => pick(i), { key: key + i, primary: i === current }) + 10; });
                return x;
            }
            /**
             * A panel's label / value rows from y top, rh px each: one per row, striped as G.table's, the text in the
             * middle of the row (level with a G.table with middle beside them).
             */
            function rowList(cv, t, x, w, top, rh, rows) {
                rows.forEach((r, i) => {
                    const ry = top + i * rh, ty = ry + rh / 2 + 10;
                    if (i % 2) cv.fillRect(x + 10, ry, w - 20, rh, withAlpha('#ffffff', 0.03));
                    cv.text(r[0], x + 18, ty, 24, t.dim);
                    cv.text(r[1], x + w - 26, ty, 30, t.text, { align: 'right' });
                });
            }
            function freshness(ids) {
                if (demo()) return 'synthetic demo';
                const rs = ids.map(rec), missing = rs.filter((r) => !r || !r.ok).length;
                const old = rs.filter((r) => r && r.at).sort((a, b) => a.at - b.at)[0];
                const errors = rs.filter((r) => r && r.error).length;
                return (missing ? missing + ' pending  /  ' : '') + (errors ? errors + ' read error  /  ' : '') + (old ? age(old) : 'waiting for EGS');
            }
            function card(cv, t, x, w, title, text, unit, sub, color) {
                G.panel(cv, t, x, 44, w, 147, title);
                cv.text(text, x + 18, 145, 55, color || t.text, { font: 'num' });
                if (unit) cv.text(unit, x + w - 18, 142, 23, t.dim, { align: 'right' });
                if (sub) cv.text(sub, x + 18, 177, 17, t.dim);
            }
            function live(cv, t) {
                const oil = value('6000'), gear = cat().gearNames[value('DA2E')], selector = cat().selectorNames[value('DA2E', 1)];
                card(cv, t, 24, 374, 'Transmission oil', tN(oil), tU(), age(rec('6000')), BLUE);
                card(cv, t, 418, 374, 'Actual gear', gear || '--', selector || '', age(rec('DA2E')));
                card(cv, t, 812, 374, 'Turbine / input', n(value('DA2A')), 'rpm', age(rec('DA2A')));
                card(cv, t, 1206, 370, 'Output shaft', n(value('DA2A', 1)), 'rpm', 'Measured at the transmission');
                const names = ['ATF', 'EGS chip 1', 'EGS chip 2'], keys = ['oil', 'chip1', 'chip2'];
                G.panel(cv, t, 24, 210, 960, 302, (cv.own ? 'Temperature' : names[graphMetric]) + ' / current session');
                // where the kit runs the screen the plotted temperature is picked here (a tap or the controller), else Next item
                if (cv.own) choices(cv, t, 584, 222, ['ATF', 'Chip 1', 'Chip 2'], 120, graphMetric, (i) => { graphMetric = i; }, 'graph');
                else cv.text('Next item: next temperature', 966, 252, 19, t.dim, { align: 'right' });
                const hist = demo() ? DEMO.history : reader.history, points = hist.filter((p) => E.finite(p[keys[graphMetric]]));
                const px = 82, py = 284, pw = 864, ph = 172 + ex;
                [0, 0.5, 1].forEach((f) => {
                    const y = py + ph * (1 - f);
                    cv.line(px, y, px + pw, y, 1, withAlpha(t.text, 0.13));
                    cv.text(tN(f * 140), px - 12, y + 6, 18, t.dim, { align: 'right' });
                });
                if (points.length > 1) {
                    const start = points[0].t, end = Math.max(start + 1000, points[points.length - 1].t);
                    cv.polyline(points.map((p) => [px + (p.t - start) / (end - start) * pw, py + ph * (1 - Math.max(0, Math.min(140, p[keys[graphMetric]])) / 140)]), 3, BLUE);
                    cv.text(Math.round((end - start) / 60000) + ' min recorded', px, 488 + ex, 19, t.dim);
                } else cv.text('Waiting for fresh temperature samples', px + pw / 2, py + ph / 2 + 8, 24, t.dim, { align: 'center' });
                G.panel(cv, t, 1004, 210, 572, 302, 'Mechatronics / converter');
                // its records' age (saved values show as such) in its title line
                cv.text(fit(cv, freshness(['6005', '601D', 'DA34', 'DA22', 'DB03']), 220, 19), 1558, 252, 19, t.dim, { align: 'right' });
                const win = values('DB03');
                const rows = [['EGS chip 1', tN(value('6005')) + ' ' + tU()], ['EGS chip 2', tN(value('601D')) + ' ' + tU()],
                    ['Engine speed', n(value('DA34')) + ' rpm'], ['Converter clutch', E.TCC[value('DA22')] || '--'],
                    ['Reported oil-service window', win.length === 2 ? tN(win[0]) + '..' + tN(win[1]) + ' ' + tU() : '--']];
                rowList(cv, t, 1004, 572, 266, tableRow(266, rows.length), rows);
            }
            function clutches(cv, t) {
                // the page's title over the table, the pack's over its panel (so its rows have the whole panel), the data's age between
                const head = 'Clutch fill adaptation / A - E';
                subtitle(cv, t, head, null);
                afterHead(cv, t, head, freshness(CLUTCH_DIDS), 1076);
                cv.text('Pack ' + PACKS[pack] + ' / cold adaptation', 1126, 76, 24, t.text, { font: 'bold' });
                G.panel(cv, t, 24, 94, 1080, 418, 'Learned offsets');
                if (!cv.own) cv.text('Next item: next pack', 1086, 136, 19, t.dim, { align: 'right' });
                const cols = [{ label: 'Pack', w: 115 }, { label: 'Pressure mbar', w: 245, align: 'right' },
                    { label: 'Fast fill ms', w: 230, align: 'right' }, { label: 'Time eval.', w: 225, align: 'right' }, { label: 'Pressure eval.', w: 225, align: 'right' }];
                const rows = PACKS.map((p, i) => [{ text: p, color: i === pack ? BLUE : t.text, font: 'bold' }, signed(value('413A', i)),
                    signed(value('4140', i)), n(value('4130', i)), n(value('4131', i))]);
                // the selected pack's row (G.table's rows start 32 px under its top); where the kit runs the screen a row
                // tapped, or pressed with the controller, selects its pack, else Next item
                const rh = tableRow(189, PACKS.length);
                cv.roundRect(36, 189 + pack * rh, 1056, rh, 8, withAlpha(BLUE, 0.14));
                if (cv.own) PACKS.forEach((p, i) => cv.target(36, 189 + i * rh, 1056, rh, () => { pack = i; }, 'pack' + p, 8));
                G.table(cv, t, 44, 157, 1040, cols, rows, { rowH: rh, headerSize: 18, size: 29, middle: true });
                G.panel(cv, t, 1124, 94, 452, 418, null);
                const details = [['Cold correction (raw units)', signed(value('418A', pack))], ['Cold evaluations', n(value('4189', pack))],
                    ['Cold shift counter', n(value('418B', pack))], ['Start evaluations', n(value('418C', pack))]];
                // its rows from under its top line down to its bottom (14 over it, as the lists'), the text in their middle
                rowList(cv, t, 1124, 452, 104, (394 + ex) / details.length, details);
            }
            /** Where the kit runs the screen: the map family picked on the page (else in Settings or with View). Returns the end x. */
            function familyButtons(cv, t, x, y) {
                [['1', 'KF1'], ['2', 'KF2'], ['cold1', 'Cold KF1'], ['cold2', 'Cold KF2']].forEach((f) => {
                    x += G.button(cv, t, x, y, 120, 40, f[1], () => setFamily(f[0]), { key: 'family' + f[0], primary: family() === f[0] }) + 10;
                });
                return x;
            }
            function shifts(cv, t) {
                const xs = maps(), familyLabel = /cold/.test(family()) ? 'Cold KF' + family().slice(-1) : 'KF' + family();
                // where the kit runs the screen every shift of the table (rows are lower for KF1's 11 skip downshifts); where
                // the HMI has the bar the seven around the selected one (Next item)
                const first = cv.own ? 0 : Math.floor(shift / 7) * 7, shown = cv.own ? xs : xs.slice(first, first + 7);
                // where the kit runs the screen the family and table show on the panel's buttons: no page title, the panel
                // from the page's top; else the title says them
                const py = cv.own ? 44 : 94;
                if (!cv.own) subtitle(cv, t, 'Shift adaptation / ' + familyLabel + ' / ' + translate(settings.get('shiftGroup')), 'View / refresh: open selected map');
                G.panel(cv, t, 24, py, 1552, 512 - py, 'Per-shift map summary' + (shown.length < xs.length ? ' / ' + (first + 1) + '-' + (first + shown.length) + ' of ' + xs.length : ''));
                if (cv.own) {
                    let bx = familyButtons(cv, t, 666, py + 12) + 20;
                    [['up', 'Up'], ['down', 'Down'], ['skip', 'Skip']].forEach((g) => {
                        // (Settings.set tells its listeners even of the same value, which would reset the shift)
                        bx += G.button(cv, t, bx, py + 12, 110, 40, g[1], () => { if (settings.get('shiftGroup') !== g[0]) settings.set('shiftGroup', g[0]); },
                            { key: 'group' + g[0], primary: settings.get('shiftGroup') === g[0], busy: !groupHas(family(), g[0]) }) + 10;
                    });
                }
                const top = py + 104, rh = Math.min(60, tableRow(top, shown.length));
                const rows = shown.map((s, i) => {
                    const m = E.mapValues(records(), s, family()), z = E.summary(m.values);
                    return [{ text: s.label, color: first + i === shift ? BLUE : t.text, font: 'bold' }, n(counterFor(s)),
                        z ? signed(z.min) : '--', z ? signed(z.mean, 1) : '--', z ? signed(z.max) : '--', z ? z.count + ' ' + plural(z.count, 'cells', 'cells') : 'not read', age(m.record)];
                });
                const cols = [{ label: 'Shift', w: 160 }, { label: 'Adapt. count', w: 220, align: 'right' }, { label: 'Min mbar', w: 220, align: 'right' },
                    { label: 'Mean mbar', w: 220, align: 'right' }, { label: 'Max mbar', w: 220, align: 'right' }, { label: 'Map', w: 220, align: 'right' }, { label: 'Age', w: 240, align: 'right' }];
                // the selected shift's row; where the kit runs the screen a row tapped, or pressed with the controller, opens its map
                if (xs.length) cv.roundRect(36, top + (shift - first) * rh, 1528, rh, 8, withAlpha(BLUE, 0.14));
                if (cv.own) xs.forEach((s, i) => cv.target(36, top + i * rh, 1528, rh, () => { shift = i; page = 'map'; wanted(); }, 'shift' + s.did, 8));
                G.table(cv, t, 44, py + 70, 1512, cols, rows, { rowH: rh, size: Math.min(30, rh - 8), headerSize: 20, middle: true });
                if (!xs.length) cv.text('This map family has no selected shift group', 800, (py + 512 + ex) / 2 + 12, 28, t.dim, { align: 'center' });
            }
            function heatmap(cv, t) {
                const s = chosen(), m = E.mapValues(records(), s, family()), z = E.summary(m.values);
                const cold = /cold/.test(family()), fam = cold ? 'Cold KF' + family().slice(-1) : 'KF' + family();
                // where the kit runs the screen the family and shift show on the panels' buttons: no page title, the panels
                // from the page's top. Else the page's title over the map, the summary's over its panel (so the panel's
                // content has all of it), the bar's hint between
                const py = cv.own ? 44 : 94;
                if (!cv.own) {
                    const head = 'Shift ' + (s ? s.label : '--') + ' / ' + fam;
                    subtitle(cv, t, head, null);
                    afterHead(cv, t, head, 'Next item: shift   /   View: map family', 1080);
                    cv.text('Map summary', 1102, 76, 24, t.text, { font: 'bold' });
                }
                G.panel(cv, t, 24, py, 1056, 512 - py, 'Learned pressure offset / mbar');
                if (cv.own) familyButtons(cv, t, 550, py + 12);
                // the cells down to the panel's bottom: 8 rows of 8, or 4 of 6 (24-cell maps) twice as high
                const cols = m.values.length === 24 ? 6 : 8, rows = Math.ceil(m.values.length / cols), x0 = 112, y0 = py + 89, cw = 112;
                const ch = Math.floor((405 - py + ex) / Math.max(1, rows));
                for (let x = 0; x < cols; x++) cv.text(String(x + 1), x0 + x * cw + 51, py + 78, 19, t.dim, { align: 'center' });
                for (let y = 0; y < rows; y++) {
                    cv.text(String(y + 1), 82, y0 + y * ch + Math.round(ch / 2) + 7, 19, t.dim, { align: 'right' });
                    for (let x = 0; x < cols; x++) {
                        const v = m.values[y * cols + x];
                        if (!E.finite(v)) continue;
                        const a = Math.min(1, Math.abs(v) / Math.max(50, z ? Math.max(Math.abs(z.min), Math.abs(z.max)) : 50));
                        cv.fillRect(x0 + x * cw, y0 + y * ch, cw - 5, ch - 4, mix(t.panelBottom, v < 0 ? '#245d92' : '#217368', 0.12 + a * 0.7));
                        cv.text(signed(v), x0 + x * cw + 51, y0 + y * ch + Math.round(ch / 2) + 6, 21, t.text, { align: 'center', font: 'num' });
                    }
                }
                if (!m.values.length) cv.text(m.error || 'Waiting for the selected map', 552, (py + 512 + ex) / 2 + 7, 25, t.dim, { align: 'center' });
                // its title in the panel where the kit runs the screen (over its line where the HMI has the bar)
                G.panel(cv, t, 1100, py, 476, 512 - py, cv.own ? 'Map summary' : null);
                const summary = [['Minimum', z ? signed(z.min) + ' mbar' : '--'], ['Mean', z ? signed(z.mean, 1) + ' mbar' : '--'],
                    ['Maximum', z ? signed(z.max) + ' mbar' : '--'], ['Adaptation count', n(counterFor(s))], ['Updated', age(m.record)]];
                // where the kit runs the screen: every shift of the table under the panel's title, four a row, the one shown filled
                // (else Next item); the summary's rows from under them down to the panel's bottom, the text in their middle
                const xs = cv.own ? maps() : [];
                xs.forEach((x, i) => G.button(cv, t, 1118 + (i % 4) * 112, py + 62 + Math.floor(i / 4) * 50, 102, 40, x.label,
                    () => { shift = i; wanted(); }, { key: 'mapShift' + x.did, primary: i === shift }));
                const top = xs.length ? py + 62 + Math.ceil(xs.length / 4) * 50 : py + 10;
                rowList(cv, t, 1100, 476, top, (498 + ex - top) / summary.length, summary);
            }
            function temperatures(cv, t) {
                const d = thermalDid(), vs = values(d), total = vs.reduce((a, b) => a + b, 0), max = Math.max.apply(null, [1].concat(vs));
                const totalText = 'Total recorded ' + n(total / 3600, 1) + ' h / ' + age(rec(d));
                const head = (thermal % 2 ? 'EGS electronics' : 'Transmission oil') + ' / lifetime temperature distribution';
                subtitle(cv, t, head, cv.own ? '' : totalText);
                // where the kit runs the screen: oil or electronics picked here (else Next item), the total left of it
                if (cv.own) {
                    choices(cv, t, 1266, 48, ['Oil', 'Electronics'], 150, thermal, (i) => { thermal = i; wanted(); }, 'thermal');
                    cv.text(totalText, 1246, 76, 19, t.dim, { align: 'right' });
                } else afterHead(cv, t, head, 'Next item: oil / electronics', 1574 - 30 - cv.textWidth(totalText, 19));
                for (let col = 0; col < 3; col++) {
                    const x = 24 + col * 524;
                    G.panel(cv, t, x, 94, 504, 418, col === 0 ? 'Cold / warm' : col === 1 ? 'Temperature bands' : 'Upper temperature bands');
                    for (let row = 0; row < 8; row++) {
                        const i = col * 8 + row;
                        if (i >= cat().ranges.length) continue;
                        const y = Math.round(180 + row * (304 + ex) / 7), v = vs[i];
                        cv.fillRect(x + 14, y - 23, 474 * (E.finite(v) ? v / max : 0), 29, withAlpha(BLUE, 0.14));
                        cv.text(tRange(cat().ranges[i]) + ' ' + tU(), x + 18, y, 22, t.text);
                        cv.text(E.finite(v) ? n(v / 3600, 2) + ' h' : '--', x + 356, y, 23, t.text, { align: 'right', font: 'num' });
                        cv.text(E.finite(v) && total ? n(v / total * 100, 1) + '%' : '--', x + 484, y, 19, t.dim, { align: 'right' });
                    }
                }
            }
            function faultRow(cv, t, r, y) {
                cv.text(r.code, 50, y, 28, t.text, { font: 'num' });
                cv.text('status 0x' + r.status.toString(16).toUpperCase(), 330, y, 24, t.dim);
            }
            function details(cv, t) {
                const ids = Object.keys(cat().records).sort(), all = ids.length;
                const head = ['Converter / learning / service data', 'EGS fault memory', 'All available diagnostic records'][detailMode];
                subtitle(cv, t, head, cv.own ? '' : detailMode === 2 ? 'Next item: next records / View: return to summary' : 'Next item: next details view');
                // the summary's age after its title, left of the view's pills (or the bar's hint)
                if (detailMode === 0) afterHead(cv, t, head, freshness(DETAIL_DIDS), cv.own ? 1136 : 1250);
                // the summary: three panels (below); the fault and record lists: one
                const p = detailMode === 0 ? null : G.panel(cv, t, 24, 94, 1552, 418, ['', 'Pending and confirmed faults / read only',
                    cv.own ? translate('All') + ' ' + all + ' ' + plural(all, 'records', 'records') : 'Records ' + (recordPage * 7 + 1) + '-' + Math.min(all, recordPage * 7 + 7) + ' of ' + all][detailMode]);
                // where the kit runs the screen: the view picked here and its action in the panel (else Next item and View)
                if (cv.own) choices(cv, t, 1166, 48, ['Summary', 'Faults', 'Records'], 130, detailMode, (i) => { detailMode = i; wanted(); }, 'details');
                if (detailMode === 1) {
                    // a read asked for (refresh) or under way: Read again waits for it; when the list was last read, left of it
                    const reading = !demo() && reader.checked && (!reader.faultAttempt || (reader.faultAttempt > reader.faultsAt && Date.now() - reader.faultAttempt < 7000));
                    if (cv.own) G.button(cv, t, 1396, 106, 160, 40, 'Read again', () => { reader.refresh(); }, { key: 'faults', busy: demo() || reading });
                    const note = demo() ? 'synthetic demo' : reading ? 'reading' : reader.faultsAt ? 'read ' + age({ at: reader.faultsAt }) : 'not read yet';
                    cv.text(note, cv.own ? 1376 : 1558, 136, 19, t.dim, { align: 'right' });
                }
                if (detailMode === 0) {
                    // three panels side by side, their rows level: the converter clutch's learning, the gear engagement and
                    // release learning (a column each for D1, D2 and R), the EGS's own data
                    const w = 504, xs = [24, 548, 1072], top = 184, rh = tableRow(top, 4);
                    G.panel(cv, t, xs[0], 94, w, 418, 'Converter clutch');
                    G.panel(cv, t, xs[1], 94, w, 418, 'Gear engagement / release');
                    G.panel(cv, t, xs[2], 94, w, 418, 'EGS / oil service');
                    const list = (x, rows) => rowList(cv, t, x, w, top, rh, rows);
                    list(xs[0], [['Fast-fill correction', signed(value('41A0'), 1) + ' ms'], ['Fast-fill evaluations', n(value('41A1'))],
                        ['Base-point adaptation', signed(value('41B3')) + ' mA'], ['Base-point evaluations', n(value('41B4'))]]);
                    const dr = (label, d, fmt) => [{ text: label, color: t.dim }].concat([0, 1, 2].map((i) => fmt(value(d, i))));
                    G.table(cv, t, xs[1] + 18, 152, w - 36, [{ label: '', w: 252, size: 24 }, { label: 'D1', w: 72, align: 'right' },
                        { label: 'D2', w: 72, align: 'right' }, { label: 'R', w: 72, align: 'right' }],
                        [dr('Engage, mbar', '412F', signed), dr('Engage evaluations', '415F', n),
                            dr('Release, mbar', '41B0', signed), dr('Release evaluations', '41B1', n)], { rowH: rh, size: 30, headerSize: 18, middle: true });
                    const lt = value('6081'), win = values('DB03'), rpm = values('DB04');
                    list(xs[2], [['Operating time (no standby)', n(E.finite(lt) ? lt / 60 : null, 1) + ' h'], ['Stationary adaptations', n(value('6090'))],
                        ['Oil-service temperature', win.length ? win.map((v) => tN(v)).join('..') + ' ' + tU() : '--'],
                        ['Oil-service speed', rpm.length ? rpm.join('..') + ' rpm' : '--']]);
                } else if (detailMode === 1) {
                    const faults = demo() ? [] : reader.faults;
                    if (faults === null) cv.text('Waiting for an EGS fault-memory response', 800, 310 + ex / 2, 29, t.dim, { align: 'center' });
                    else if (!faults.length) cv.text('No pending or confirmed EGS faults returned', 800, 310 + ex / 2, 29, TEAL, { align: 'center' });
                    // where the kit runs the screen every fault in one list, scrolled; else the first seven
                    else if (cv.own) scrolled(cv, t, p, scroll.faults, 'faults', 152, 158, faults.length * 46 - 6, (sy, from, to) => faults.forEach((r, i) => {
                        const y = 158 + i * 46 - sy;
                        if (y + 40 < from || y > to) return;
                        faultRow(cv, t, r, y + 30);
                        if (i < faults.length - 1) cv.fillRect(44, y + 41, 1512, 1, withAlpha(t.text, 0.1));
                    }));
                    else faults.slice(0, 7).forEach((r, i) => faultRow(cv, t, r, 182 + i * 44));
                } else if (cv.own) {
                    // every record in one list, scrolled; the ones in view (and one either side) are the ones read
                    const RH = 56, top = 158;
                    scrolled(cv, t, p, scroll.records, 'records', 152, top, all * RH - 6, (sy, from, to) => ids.forEach((d, i) => {
                        const y = top + i * RH - sy;
                        if (y + RH < from || y > to) return;
                        recordRow(cv, t, d, y + 35);
                        if (i < all - 1) cv.fillRect(44, y + 50, 1512, 1, withAlpha(t.text, 0.1));
                    }));
                    const first = Math.max(0, Math.floor(scroll.records.y / RH) - 1);
                    const inView = ids.slice(first, first + Math.ceil((p.y + p.h - top) / RH) + 2);
                    if (!recordIds || inView.join() !== recordIds.join()) { recordIds = inView; wanted(); }
                } else {
                    if (recordIds) { recordIds = null; wanted(); }
                    ids.slice(recordPage * 7, recordPage * 7 + 7).forEach((d, i) => recordRow(cv, t, d, 186 + i * 50));
                }
            }
            function reference(cv, t) {
                // no page title: the panels from the page's top, the controller on this car at the right of the matrix's title
                // the gear the EGS reports now (ISTGANG, read live; not a saved value): its row highlighted, none in P / N.
                // Read every live interval: one older than two of them (and 5 s) is not now, as with Refresh while visible off
                const gs = ['R', '1', '2', '3', '4', '5', '6', '7', '8'], r = rec('DA2E');
                const liveMs = Math.max(1, Number(settings.get('liveInterval')) || 2) * 1000;
                const fresh = demo() || (r && r.ok && !r.cached && Date.now() - r.at < Math.max(10000, 2 * liveMs + 5000));
                const cur = fresh ? gs.indexOf(cat().gearNames[value('DA2E')]) : -1, title = 'Applied elements';
                G.panel(cv, t, 24, 44, 795, 468, title);
                cv.text(fit(cv, 'Controller ' + (demo() ? '0F25D0' : reader.sgbd || 'not identified'), 795 - 66 - cv.textWidth(title, 26, { font: 'bold' }), 19),
                    801, 86, 19, t.dim, { align: 'right' });
                const rows = gs.map((g, i) => [{ text: g, color: i === cur ? BLUE : t.text }].concat(PACKS.map((p) => cat().clutchMatrix[g].indexOf(p) >= 0 ? { text: 'On', color: BLUE } : '-')));
                const rh = tableRow(135, gs.length);
                if (cur >= 0) cv.roundRect(36, 135 + cur * rh, 766, rh, 8, withAlpha(BLUE, 0.14));
                G.table(cv, t, 44, 103, 750, [{ label: 'Gear', w: 125 }].concat(PACKS.map((p) => ({ label: p, w: 125, align: 'center' }))), rows,
                    { rowH: rh, size: 22, headerSize: 18, middle: true });
                G.panel(cv, t, 839, 44, 737, 468, 'Understanding the data');
                const lines = ['A / B: brakes. C / D / E: clutches.', 'Three elements transmit each forward ratio.',
                    'Fill pressure and time: learned corrections.', 'Positive / negative offsets are both possible.',
                    'KF1 / KF2 keep separate adaptation maps.', 'Cell indices do not reveal RPM/torque limits.',
                    'Temperature tables show accumulated time.', 'Data source: BMW/ZF GSZFBCE rev. 15.000.'];
                lines.forEach((s, i) => cv.text(s, 859, 128 + i * (358 + ex) / 7, 23, i === 2 ? BLUE : t.text));
            }
            /** Another EGS: its message in place of the page. */
            function other(cv, t) {
                cv.text('This EGS variant is not supported by the verified decoder', 800, 260 + ex / 2, 32, t.warn, { align: 'center' });
                cv.text('Unsupported EGS variant: ' + reader.sgbd, 800, 315 + ex / 2, 25, t.dim, { align: 'center' });
                cv.text('Settings: EGS variant, Try any (unverified) reads it anyway; values that don\'t fit show as errors', 800, 360 + ex / 2, 22, t.dim, { align: 'center' });
            }
            return { wanted: shown, select, action, other, draw: { live, clutches, shifts, map: heatmap, temps: temperatures, details, gears: reference } };
        })();

        /* ---------- the modern theme's pages ---------- */
        /** How old the page's values are; empty while they are fresh. */
        function freshness(ids) {
            if (demo()) return '';
            const rs = ids.map(rec), missing = rs.filter((r) => !r || (!r.ok && !r.error)).length;
            const errors = rs.filter((r) => r && r.error).length, bad = errors ? K.fill('{n} not read', { n: errors }) : '';
            if (missing) return translate('Reading') + ' ' + (ids.length - missing) + ' / ' + ids.length;
            const old = rs.filter((r) => r && r.at).sort((a, b) => a.at - b.at)[0];
            return !old ? bad || 'Waiting for the gearbox' : [bad, old.cached || Date.now() - old.at > 60000 ? age(old) : ''].filter(Boolean).join(', ');
        }
        /** A learned correction: the bar runs from the middle, left when less is needed, right when more. */
        function correction(cv, t, x, y, w, h, v, max, color) {
            const mid = x + w / 2, c = color || G.hue(t);
            cv.roundRect(x, y, w, h, 5, withAlpha('#ffffff', 0.07));
            cv.fillRect(mid - 1, y - 5, 2, h + 10, withAlpha('#ffffff', 0.4));
            const s = G.smooth('corr|' + x + '|' + y, E.finite(v) ? v : 0, 14);
            if (!E.finite(v)) return;
            const fw = Math.min(1, Math.abs(s) / max) * w / 2, ends = [withAlpha(c, 0.22), withAlpha(c, 0.7), c];
            if (fw > 1) cv.rampRect(s < 0 ? mid - fw : mid, y, fw, h, 4, s < 0 ? ends.reverse() : ends);
            const e = s < 0 ? mid - fw : mid + fw;
            K.glow(cv, e, y + h / 2, 34, c, 0.5);
            cv.roundRect(e - 2.5, y - 4, 5, h + 8, 2.5, '#ffffff');
        }
        /** A scale a little over the largest correction shown, so the bars compare. */
        const scaleFor = (vs, least) => Math.max.apply(null, [least].concat(vs.filter(E.finite).map((v) => Math.ceil(Math.abs(v) * 1.15 / 10) * 10)));

        function live(cv, t) {
            const oil = value('6000'), gear = cat().gearNames[value('DA2E')], sel = cat().selectorNames[value('DA2E', 1)];
            const zones = [{ from: T(-60), to: T(40), color: 'dim', tintOnly: true }, { from: T(110), to: T(125), color: 'warn' }, { from: T(125), to: T(160), color: 'crit' }];
            const s = !E.finite(oil) ? ['Waiting for the gearbox', 'Is the ignition on?', 'dim'] : oil >= 125 ? ['Too hot', 'Drive gently and let it cool', 'crit']
                : oil >= 110 ? ['Hot', 'Give it a short rest', 'warn'] : oil < 40 ? ['Warming up', 'Shift gently until it is warm', 'warn'] : ['Warm and ready', 'The oil is at its working temperature', 'ok'];
            K.tile(cv, 24, 44, 452, 468 + ex);
            G.dial(cv, t, 250, 250 + ex / 3, 176, { id: 'oil', label: 'Gearbox oil', value: T(oil), unit: tU(), min: T(0), max: T(150), zones, ready: T(40) });
            // the gear, then the state
            const moving = sel === 'D' || sel === 'M' ? sel : '', g = gear ? (/\d/.test(gear) ? moving + gear : gear) : '--';
            cv.text(g, 524, 150, 110, t.text, { font: 'num' });
            const x = 524 + Math.max(150, cv.textWidth(g, 110, { font: 'num' }) + 40);
            K.glow(cv, x + 110, 100, 170, t[s[2]] || t.dim, 0.13);
            K.text(cv, s[0], x, 108, 44, t[s[2]] || t.dim, { bold: true });
            K.text(cv, s[1], x, 146, 24, t.dim);
            const note = freshness(['6000', 'DA2E', 'DA2A', 'DA34', 'DA22']);
            if (note) K.text(cv, note, 1556, 76, 20, t.dim, { align: 'right' });
            const eng = value('DA34'), tur = value('DA2A'), out = value('DA2A', 1), lock = CONVERTER[value('DA22')];
            const rh = 70, y0 = 178;
            const row = (i, name, sub, v, max, last) => G.meter(cv, t, 500, y0 + i * rh, 1076, rh, { name, sub, value: v, unit: 'rpm', min: 0, max, last });
            row(0, 'Engine', null, eng, 7000);
            row(1, 'Into the gearbox', null, tur, 7000);
            row(2, 'To the wheels', null, out, 7000);
            const cy = y0 + 3 * rh, slip = E.finite(eng) && E.finite(tur) ? eng - tur : null;
            K.text(cv, 'Converter', 524, cy + 44, 25, '#ffffff', { bold: true });
            const lw = K.text(cv, lock || '--', 790, cy + 45, 28, lock === 'Locked' ? t.ok : lock ? t.text : t.dim, { bold: true }), exact = E.TCC[value('DA22')];
            if (exact && exact !== lock) K.text(cv, exact, 790 + lw + 22, cy + 45, 23, t.dim, { max: 300 });
            if (slip !== null) K.text(cv, K.fill('{n} rpm slip', { n: Math.round(slip) }), 1552, cy + 45, 25, t.dim, { align: 'right' });
            // the oil over this session, where the page has the room for it
            const hist = demo() ? DEMO.history : reader.history, h = 512 + ex - (cy + 74);
            if (h > 60 && hist.length > 1) {
                const t0 = hist[0].t, t1 = Math.max(t0 + 60000, hist[hist.length - 1].t);
                K.text(cv, 'Oil, this drive', 524, cy + 74 + h / 2 + 8, 25, '#ffffff', { bold: true });
                const pts = hist.map((p) => [790 + (p.t - t0) / (t1 - t0) * 762, cy + 70 + h - 14 - G.clamp(p.oil / 130, 0, 1) * (h - 24)]);
                cv.polyline(pts, 3, G.hue(t));
            }
        }

        const shiftName = (s) => s ? s.fromGear + ' - ' + s.toGear : '--';
        function shifts(cv, t) {
            const xs = maps(), sel = chosen(), group = settings.get('shiftGroup');
            const sums = xs.map((s) => E.summary(E.mapValues(records(), s, family()).values));
            const top = scaleFor(sums.map((z) => z && z.mean), 50);
            // the shifts: each one's average correction
            K.tile(cv, 24, 44, 560, 468 + ex);
            const seg = [['up', 'Up'], ['down', 'Down'], ['skip', 'Skip']].filter((g) => groupHas(family(), g[0]) || g[0] === group);
            G.segment(cv, t, 44, 56, 520, 44, seg.map((g) => ({ label: g[1], on: group === g[0], key: 'group' + g[0],
                // (Settings.set tells its listeners even of the same value, which would reset the shift)
                run: () => { if (group !== g[0]) settings.set('shiftGroup', g[0]); } })));
            const y0 = 112, rh = Math.min(58, Math.floor((504 + ex - y0) / Math.max(1, xs.length)));
            xs.forEach((s, i) => {
                const y = y0 + i * rh, on = i === shift, mid = y + rh / 2, z = sums[i];
                if (on) K.blade(cv, 24, y + 1, 560, rh - 2);
                else if (i < xs.length - 1 && i + 1 !== shift) K.hair(cv, 44, y + rh, 520, 0.14);
                K.text(cv, shiftName(s), 52, mid + 9, 26, '#ffffff', { bold: true });
                correction(cv, t, 180, Math.round(mid - 9), 250, 18, z ? z.mean : null, top);
                cv.text(z ? signed(z.mean) : '--', 564, mid + 10, 30, z ? t.text : t.dim, { align: 'right', font: 'num' });
                if (cv.own) cv.target(24, y + 1, 560, rh - 2, () => { shift = i; }, 'shift' + s.did, 0, 'line');
            });
            if (!xs.length) K.text(cv, 'No maps in this list', 304, 290, 25, t.dim, { align: 'center' });
            // the chosen shift: its map
            const m = E.mapValues(records(), sel, family()), z = E.summary(m.values), fam = families();
            const hx = 616 + K.text(cv, sel ? K.fill('Shift {n}', { n: shiftName(sel) }) : '--', 616, 92, 40, t.text, { bold: true }) + 24;
            const note = m.values.length ? (demo() || !m.record || Date.now() - m.record.at < 60000 && !m.record.cached ? '' : age(m.record)) : '';
            if (note) K.text(cv, note, hx, 92, 20, t.dim);
            const fw = fam.length * 120;
            G.segment(cv, t, 1556 - fw, 56, fw, 44, fam.map((f) => ({ label: f[1], on: family() === f[0], key: 'family' + f[0], run: () => setFamily(f[0]) })));
            const facts = [['Average', z ? signed(z.mean) + ' mbar' : '--'], ['Lowest', z ? signed(z.min) + ' mbar' : '--'], ['Highest', z ? signed(z.max) + ' mbar' : '--'],
                ['Times learned', n(counterFor(sel))]];
            facts.forEach((f, i) => {
                K.text(cv, f[0], 616 + i * 240, 130, 20, t.dim, { max: 230 });
                K.text(cv, f[1], 616 + i * 240, 160, 28, f[1] === '--' ? t.dim : t.text, { bold: true, max: 230 });
            });
            const x0 = 640, gy = 200, gw = 916, gh = 500 + ex - gy;
            if (!m.values.length) {
                K.text(cv, m.error ? 'This map could not be read' : 'Reading this map', x0 + gw / 2, gy + gh / 2, 26, t.dim, { align: 'center' });
                if (m.error) K.text(cv, m.error, x0 + gw / 2, gy + gh / 2 + 34, 21, t.dim, { align: 'center', max: gw });
                return;
            }
            // 8 rows of 8, or 4 of 6 (24-cell maps): blue where less pressure is needed, the theme's red where more
            const cols = m.values.length === 24 ? 6 : 8, rows = Math.ceil(m.values.length / cols), cw = gw / cols, ch = gh / rows;
            const big = Math.max(50, Math.abs(z.min), Math.abs(z.max));
            for (let i = 0; i < cols; i++) cv.text(String(i + 1), x0 + (i + 0.5) * cw, gy - 6, 17, t.dim, { align: 'center' });
            for (let i = 0; i < rows; i++) cv.text(String(i + 1), x0 - 8, gy + (i + 0.5) * ch + 6, 17, t.dim, { align: 'right' });
            m.values.forEach((v, i) => {
                const cx = x0 + (i % cols) * cw, cy = gy + Math.floor(i / cols) * ch;
                if (!E.finite(v)) { cv.roundRect(cx + 2, cy + 2, cw - 4, ch - 4, 4, withAlpha('#ffffff', 0.03)); return; }
                cv.roundRect(cx + 2, cy + 2, cw - 4, ch - 4, 4, withAlpha('#ffffff', 0.05));
                if (v) cv.roundRect(cx + 2, cy + 2, cw - 4, ch - 4, 4, withAlpha(v < 0 ? '#2f8cff' : '#ff8a3c', 0.08 + 0.62 * Math.abs(v) / big));
                cv.text(signed(v), cx + cw / 2, cy + ch / 2 + 8, 23, t.text, { align: 'center', font: 'num' });
            });
        }

        /** Every shift of the list in one table: how often it was learned, its corrections, how old they are. */
        function table(cv, t) {
            const xs = maps(), fam = families(), group = settings.get('shiftGroup');
            const seg = [['up', 'Up'], ['down', 'Down'], ['skip', 'Skip']].filter((g) => groupHas(family(), g[0]) || g[0] === group);
            G.segment(cv, t, 44, 56, 420, 44, seg.map((g) => ({ label: g[1], on: group === g[0], key: 'group' + g[0], run: () => { if (group !== g[0]) settings.set('shiftGroup', g[0]); } })));
            const fw = fam.length * 120;
            G.segment(cv, t, 1556 - fw, 56, fw, 44, fam.map((f) => ({ label: f[1], on: family() === f[0], key: 'family' + f[0], run: () => setFamily(f[0]) })));
            const top = 146, rh = Math.min(60, (506 + ex - top) / Math.max(1, xs.length));
            const cols = [{ label: 'Shift', w: 200, font: 'bold' }].concat([['Times learned', 200], ['Lowest (mbar)', 220], ['Average (mbar)', 220], ['Highest (mbar)', 220], ['Cells', 160], ['Read', 270]].map((c) => ({ label: c[0], w: c[1], align: 'right' })));
            if (xs.length) K.blade(cv, 24, top + shift * rh + 1, 1552, rh - 2);
            G.table(cv, t, 48, top - 34, 1504, cols, xs.map((s) => {
                const m = E.mapValues(records(), s, family()), z = E.summary(m.values);
                return [shiftName(s), n(counterFor(s)), z ? signed(z.min) : '--', z ? signed(z.mean, 1) : '--', z ? signed(z.max) : '--', z ? String(z.count) : m.error || 'not read', demo() ? '' : age(m.record)];
            }), { rowH: rh, size: Math.min(27, rh - 8), headerSize: 20, middle: true });
            // a row opens its map
            if (cv.own) xs.forEach((s, i) => cv.target(24, top + i * rh + 1, 1552, rh - 2, () => { shift = i; page = 'shifts'; wanted(); }, 'row' + s.did, 0, 'line'));
            if (!xs.length) K.text(cv, 'No maps in this list', 800, 290, 25, t.dim, { align: 'center' });
        }

        /** The oil's and both chips' temperatures over the session, and the speeds with them. */
        function graph(cv, t) {
            const hist = demo() ? DEMO.history : reader.history, now = hist.length ? hist[hist.length - 1].t : Date.now(), span = Math.max(1, hist.length ? (now - hist[0].t) / 60000 : 1);
            let x = 48;
            const lines = [['Oil', 'oil', '6000', G.hue(t)], ['Chip 1', 'chip1', '6005', t.warn], ['Chip 2', 'chip2', '601D', '#b98cff']];
            lines.forEach(([name, , did, c]) => { cv.roundRect(x, 78, 26, 5, 2, c); x += 36 + K.text(cv, translate(name) + ' ' + tN(value(did)) + ' ' + tU(), x + 36, 88, 25, t.text, { bold: true }) + 40; });
            K.text(cv, K.fill('{n} min recorded', { n: Math.round(hist.length > 1 ? span : 0) }), 1552, 88, 22, t.dim, { align: 'right' });
            G.chart(cv, t, 24, 104, 1552, 322 + ex, { xMin: -span, xMax: 0, xStep: Math.max(1, Math.ceil(span / 6)), xFmt: (v) => (Math.abs(v) < 0.01 ? 'now' : Math.round(v) + ' min'), yMin: T(0), yMax: T(140), yStep: fahr() ? 36 : 20, padLeft: 64,
                series: lines.map(([, k, , c]) => ({ pts: hist.filter((p) => E.finite(p[k])).map((p) => [(p.t - now) / 60000, T(p[k])]), color: c, width: k === 'oil' ? 4 : 3 })), empty: 'The first readings come in a few seconds' });
            const win = values('DB03');
            [['Engine', n(value('DA34')) + ' rpm'], ['Into the gearbox', n(value('DA2A')) + ' rpm'], ['To the wheels', n(value('DA2A', 1)) + ' rpm'], ['Converter', E.TCC[value('DA22')] || '--'],
                ['Oil level check at', win.length ? win.map((v) => tN(v)).join(' – ') + ' ' + tU() : '--']].forEach((f, i) => {
                K.text(cv, f[0], 48 + i * 306, 460 + ex, 21, t.dim, { max: 290 }); K.text(cv, f[1], 48 + i * 306, 496 + ex, 30, t.text, { bold: true, max: 290 });
            });
        }

        /** What the numbers mean, and which control unit they come from. */
        function help(cv, t) {
            K.text(cv, 'Understanding the data', 48, 94, 36, t.text, { bold: true });
            K.text(cv, translate('Controller') + ' ' + (demo() ? '0F25D0' : reader.sgbd || translate('not identified')), 1552, 94, 23, t.dim, { align: 'right' });
            ['A / B: brakes. C / D / E: clutches.', 'Three elements transmit each forward ratio.',
                'Fill pressure and time: learned corrections.', 'Positive / negative offsets are both possible.',
                'KF1 / KF2 keep separate adaptation maps.', 'Cell indices do not reveal RPM/torque limits.',
                'Temperature tables show accumulated time.', 'Data source: BMW/ZF GSZFBCE rev. 15.000.'].forEach((s, i) => {
                const y = 122 + i * (384 + ex) / 8, h = (384 + ex) / 8;
                if (i) K.hair(cv, 32, y, 1536, 0.17);
                K.text(cv, s, 48, y + h / 2 + 9, 27, t.text);
            });
        }

        function clutches(cv, t) {
            const vs = PACKS.map((p, i) => value('413A', i)), top = scaleFor(vs, 150);
            const worst = vs.reduce((a, v, i) => (E.finite(v) && (a < 0 || Math.abs(v) > Math.abs(vs[a])) ? i : a), -1);
            K.text(cv, 'What the gearbox has learned', 48, 94, 40, t.text, { bold: true });
            const note = freshness(CLUTCH_DIDS);
            K.text(cv, note || (worst < 0 ? '' : K.fill('Largest correction: {n}', { n: PACKS[worst] })), 48, 130, 23, t.dim, { max: 330 });
            // with More data each pack's other counters stand beside its correction and filling time
            const all = settings.get('moreData') === true, bw = all ? 330 : 700, vx = all ? 720 : 1090;
            const cols = all ? [['Filling time', '4140', 850], ['Times learned', '4130', 965], ['Pressure learned', '4131', 1085], ['Cold correction', '418A', 1205], ['Cold learned', '4189', 1320], ['Cold shifts', '418B', 1435], ['At start', '418C', 1552]]
                : [['Filling time', '4140', 1290], ['Times learned', '4130', 1552]];
            K.text(cv, 'Pressure (mbar)', 260 + bw / 2, 130, all ? 18 : 21, t.dim, { align: 'center' });
            cols.forEach((c) => K.text(cv, c[0], c[2], 130, all ? 18 : 21, t.dim, { align: 'right', max: all ? 112 : 240 }));
            const y0 = 146, rh = (506 + ex - y0) / PACKS.length;
            PACKS.forEach((p, i) => {
                const y = y0 + i * rh, mid = y + rh / 2;
                if (i) K.hair(cv, 32, y, 1536, 0.17);
                K.text(cv, p, 56, mid + 16, 44, t.text, { bold: true });
                K.text(cv, i < 2 ? 'Brake' : 'Clutch', 116, mid + 9, 25, t.dim);
                correction(cv, t, 260, Math.round(mid - 14), bw, 28, vs[i], top);
                cv.text(signed(vs[i]), vx, mid + 17, all ? 40 : 46, E.finite(vs[i]) ? t.text : t.dim, { align: 'right', font: 'num' });
                cols.forEach((c) => { const v = value(c[1], i); K.text(cv, c[1] === '4140' ? (E.finite(v) ? signed(v) + ' ms' : '--') : c[1] === '418A' ? signed(v) : n(v), c[2], mid + 10, all ? 26 : 28, t.text, { align: 'right', bold: true }); });
            });
        }

        function temperatures(cv, t) {
            const d = thermalDid(), vs = values(d), total = vs.reduce((a, b) => a + (E.finite(b) ? b : 0), 0), max = Math.max.apply(null, [1].concat(vs.filter(E.finite)));
            const top = vs.reduce((a, v, i) => (E.finite(v) && v > (vs[a] || 0) ? i : a), 0);
            K.text(cv, vs.length ? K.fill('Mostly {n}', { n: tRange(cat().ranges[top] || '') + ' ' + tU() }) : 'Waiting for the gearbox', 48, 94, 40, t.text, { bold: true });
            K.text(cv, vs.length ? K.fill('{n} h since new', { n: n(total / 3600, 1) }) : 'Is the ignition on?', 48, 130, 23, t.dim);
            const read = age(rec(d)); if (vs.length && !demo()) K.text(cv, read, 330, 130, 20, t.dim);
            G.segment(cv, t, 1176, 56, 380, 44, ['Oil', 'Electronics'].map((l, i) => ({ label: l, on: thermal === i, key: 'thermal' + i, run: () => { thermal = i; wanted(); } })));
            G.segment(cv, t, 850, 56, 300, 44, ['Chart', 'Hours'].map((l, i) => ({ label: l, on: thermalTable === !!i, key: 'thermalView' + i, run: () => { thermalTable = !!i; } })));
            if (thermalTable) {
                const per = Math.ceil(cat().ranges.length / 3), rh = (512 + ex - 150) / per;
                cat().ranges.forEach((r, i) => {
                    const x = 24 + Math.floor(i / per) * 524, y = 150 + (i % per) * rh, mid = y + rh / 2, v = vs[i], has = E.finite(v);
                    if (i % per) K.hair(cv, x + 16, y, 472, 0.14);
                    cv.text(tRange(r) + ' ' + tU(), x + 24, mid + 8, 23, t.text);
                    if (has) { const w = 120 * v / max; cv.roundRect(x + 186, mid - 7, 120, 14, 3, withAlpha('#ffffff', 0.07)); if (w > 1) cv.roundRect(x + 186, mid - 7, w, 14, 3, G.hue(t)); }
                    cv.text(has ? n(v / 3600, 2) + ' h' : '--', x + 410, mid + 8, 24, has ? t.text : t.dim, { align: 'right', font: 'bold' });
                    cv.text(has && total ? n(v / total * 100, 1) + ' %' : '--', x + 492, mid + 8, 20, t.dim, { align: 'right' });
                });
                return;
            }
            // a column per band, the hours over it
            const x0 = 48, w = 1508, y1 = 456 + ex, h = y1 - 200, cw = w / cat().ranges.length, base = G.hue(t);
            cv.fillRect(x0, y1, w, 2, withAlpha('#ffffff', 0.25));
            cat().ranges.forEach((r, i) => {
                const v = vs[i], x = x0 + i * cw, bh = E.finite(v) ? v / max * h : 0;
                const from = Number((String(r).match(/-?\d+/) || [0])[0]), c = from >= 120 ? t.crit : from >= 110 ? t.warn : base;
                if (bh > 1) {
                    cv.roundRect(x + 6, y1 - bh, cw - 12, bh, 4, withAlpha(c, 0.55));
                    cv.roundRect(x + 6, y1 - bh - 2, cw - 12, 4, 2, '#ffffff');
                }
                if (E.finite(v) && v >= 1800) K.text(cv, n(v / 3600), x + cw / 2, y1 - bh - 14, 20, t.text, { align: 'center', bold: true });
                if (i % 2 === 0) K.text(cv, (/^[<>]/.test(r) ? r[0] : '') + tN(from), x + (/^[<>]/.test(r) ? cw / 2 : 4), y1 + 30, 19, t.dim, { align: 'center' });
            });
            K.text(cv, translate('Hours at each temperature') + ' (' + tU() + ')', 48, 178, 21, t.dim);
        }

        function faultRow(cv, t, r, y) {
            cv.text(r.code, 56, y, 30, t.text, { font: 'num' });
            K.text(cv, r.status & 0x01 ? 'Active now' : 'Stored', 330, y, 25, r.status & 0x01 ? t.warn : t.dim);
            K.text(cv, r.status & 0x08 ? 'Confirmed' : r.status & 0x04 ? 'Pending' : '', 640, y, 25, t.text);
            K.text(cv, translate('Status') + ' 0x' + r.status.toString(16).toUpperCase(), 1552, y, 23, t.dim, { align: 'right' });
        }
        function details(cv, t) {
            const ids = Object.keys(cat().records).sort(), all = ids.length;
            G.segment(cv, t, 44, 56, 560, 44, ['Summary', 'Faults', 'Records'].map((l, i) => ({ label: l, on: detailMode === i, key: 'details' + i, run: () => { detailMode = i; wanted(); } })));
            const p = { x: 24, y: 112, w: 1552, h: 400 + ex }, top = p.y + 8;
            if (detailMode === 0) {
                const note = freshness(DETAIL_DIDS), win = values('DB03'), rpm = values('DB04'), lt = value('6081');
                if (note) K.text(cv, note, 1556, 86, 20, t.dim, { align: 'right' });
                const three = (d, f) => [0, 1, 2].map((i) => f(value(d, i))).join(' / ');
                const cols = [
                    ['Converter clutch', [['Filling time', signed(value('41A0'), 1) + ' ms'], ['Times learned', n(value('41A1'))],
                        ['Base point', signed(value('41B3')) + ' mA'], ['Times learned', n(value('41B4'))]]],
                    ['Into gear (D1 / D2 / R)', [['Engage, mbar', three('412F', signed)], ['Times learned', three('415F', n)],
                        ['Release, mbar', three('41B0', signed)], ['Times learned', three('41B1', n)]]],
                    ['Gearbox', [['Hours in use', n(E.finite(lt) ? lt / 60 : null) + ' h'], ['Electronics', tN(value('6005')) + ' / ' + tN(value('601D')) + ' ' + tU()],
                        ['Oil level check at', win.length ? win.map((v) => tN(v)).join(' – ') + ' ' + tU() : '--'], ['Learned at standstill', n(value('6090'))]]],
                ];
                const rh = Math.min(84, (300 + ex) / 4);
                cols.forEach((c, i) => {
                    const x = 48 + i * 512;
                    K.text(cv, c[0], x, 156, 28, t.text, { bold: true, max: 484 });
                    c[1].forEach((r, j) => G.fact(cv, t, x, 156 + 34 + (j + 0.5) * rh, 484, r[0], /^--( |$)/.test(r[1]) ? '--' : r[1]));
                });
                K.text(cv, translate('Controller') + ' ' + (demo() ? '0F25D0' : reader.sgbd || translate('not identified')), 1552, 500 + ex, 20, t.dim, { align: 'right' });
                if (rpm.length) K.text(cv, K.fill('Oil level check: engine at {n} rpm', { n: rpm.join(' – ') }), 48, 500 + ex, 20, t.dim);
            } else if (detailMode === 1) {
                // a read asked for or under way: Read again waits for it; when the list was last read, left of it
                const reading = !demo() && reader.checked && (!reader.faultAttempt || (reader.faultAttempt > reader.faultsAt && Date.now() - reader.faultAttempt < 7000));
                if (cv.own) G.button(cv, t, 1376, 56, 180, 46, 'Read again', () => { reader.refresh(); }, { key: 'faults', busy: demo() || reading });
                const note = demo() ? '' : reading ? 'Reading' : reader.faultsAt ? 'read ' + age({ at: reader.faultsAt }) : 'not read yet';
                if (note) K.text(cv, note, 1350, 86, 20, t.dim, { align: 'right' });
                const faults = demo() ? [] : reader.faults;
                if (faults === null) K.text(cv, 'Waiting for the gearbox', 800, 320 + ex / 2, 34, t.dim, { align: 'center', bold: true });
                else if (!faults.length) {
                    K.glow(cv, 800, 300 + ex / 2, 260, t.ok, 0.14);
                    K.text(cv, 'No gearbox faults', 800, 320 + ex / 2, 44, t.ok, { align: 'center', bold: true });
                } else scrolled(cv, t, p, scroll.faults, 'faults', p.y, top, faults.length * 56 - 6, (sy, from, to) => faults.forEach((r, i) => {
                    const y = top + i * 56 - sy;
                    if (y + 56 < from || y > to) return;
                    faultRow(cv, t, r, y + 36);
                    if (i < faults.length - 1) K.hair(cv, 40, y + 52, 1512, 0.14);
                }));
            } else {
                // every record in one list, scrolled; the ones in view (and one either side) are the ones read
                const RH = 56;
                K.text(cv, all + ' ' + plural(all, 'records', 'records'), 1556, 86, 20, t.dim, { align: 'right' });
                scrolled(cv, t, p, scroll.records, 'records', p.y, top, all * RH - 6, (sy, from, to) => ids.forEach((d, i) => {
                    const y = top + i * RH - sy;
                    if (y + RH < from || y > to) return;
                    recordRow(cv, t, d, y + 35);
                    if (i < all - 1) K.hair(cv, 40, y + 50, 1512, 0.14);
                }));
                const first = Math.max(0, Math.floor(scroll.records.y / RH) - 1);
                const inView = ids.slice(first, first + Math.ceil(p.h / RH) + 2);
                if (!recordIds || inView.join() !== recordIds.join()) { recordIds = inView; wanted(); }
            }
        }

        function gears(cv, t) {
            // the gear the EGS reports now (read live; not a saved value): its row lit, none in P / N
            const gs = ['R', '1', '2', '3', '4', '5', '6', '7', '8'], r = rec('DA2E');
            const liveMs = Math.max(1, Number(settings.get('liveInterval')) || 2) * 1000;
            const fresh = demo() || (r && r.ok && !r.cached && Date.now() - r.at < Math.max(10000, 2 * liveMs + 5000));
            const cur = fresh ? gs.indexOf(cat().gearNames[value('DA2E')]) : -1;
            const y0 = 104, rh = (504 + ex - y0) / gs.length, X = (i) => 420 + i * 250, base = G.hue(t);
            K.text(cv, 'Gear', 56, 84, 23, t.dim);
            PACKS.forEach((p, i) => { K.text(cv, p, X(i), 76, 32, t.text, { bold: true, align: 'right' }); K.text(cv, i < 2 ? 'Brake' : 'Clutch', X(i) + 12, 76, 21, t.dim); });
            gs.forEach((g, i) => {
                const y = y0 + i * rh, mid = y + rh / 2, on = i === cur;
                if (on) K.blade(cv, 24, y + 1, 1552, rh - 2); else if (i && i - 1 !== cur) K.hair(cv, 40, y, 1512, 0.14);
                K.text(cv, g, 56, mid + 11, 30, t.text, { bold: true });
                PACKS.forEach((p, j) => {
                    const works = cat().clutchMatrix[g].indexOf(p) >= 0;
                    cv.roundRect(X(j) - 60, mid - 8, 150, 16, 5, works ? base : withAlpha('#ffffff', 0.06));
                    if (works && on) K.glow(cv, X(j) + 15, mid, 90, base, 0.35);
                });
            });
        }

        /** Another EGS: its message in place of the page. */
        function other(cv, t) {
            K.text(cv, 'This gearbox is not on the checked list', 800, 250 + ex / 2, 40, t.warn, { align: 'center', bold: true });
            K.text(cv, K.fill('Its control unit: {n}', { n: reader.sgbd }), 800, 304 + ex / 2, 25, t.dim, { align: 'center' });
            K.text(cv, 'To read it anyway: Settings, Other gearboxes, Try any', 800, 346 + ex / 2, 25, t.dim, { align: 'center' });
        }

        const draw = { live, graph, shifts, table, clutches, temps: temperatures, details, gears, help };
        ui.onVisible((name, on) => { if (name === 'MAIN') { reader.setVisible(on); if (on) wanted(); } });
        reader.setVisible(ui.isVisible('MAIN'));
        wanted();
        reader.init().catch((e) => log.warn('EGS diagnostic link: ' + e));

        ctx.loop('MAIN', 5, () => {
            const t = ctx.theme(), cv = G.page(ctx.canvas(1600, 520), t), list = pages();
            if (list.indexOf(page) < 0) wanted();
            ex = G.pageBottom(cv) - G.BOTTOM;
            const state = demo() ? 'DEMO' : reader.status();
            G.frame(cv, t, list.map((k) => names()[k]), list.indexOf(page), modern() ? (state === 'LIVE' ? [] : [{ text: state, color: t.warn }])
                : [{ text: 'EXPERIMENTAL', color: t.warn }, { text: state, color: state === 'LIVE' ? BLUE : t.warn }]);
            // another EGS: its message in place of the page (whose controls would still answer under a cover)
            if (!demo() && reader.checked && !reader.supported) {
                (modern() ? other : classic.other)(cv, t);
            } else (modern() ? draw : classic.draw)[page](cv, t);
            return ui.image('MAIN_GFX', cv);
        });
    },
});

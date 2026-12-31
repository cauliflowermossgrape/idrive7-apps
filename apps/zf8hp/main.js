'use strict';

const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const K = require('./kit/look');
const { withAlpha } = require('./kit/canvas');
const { fitText } = require('./kit/text-layout');
const { t: translate, getLanguage, plural } = require('./kit/i18n');
const C = require('./catalog');
const E = require('./egs');
const Reader = require('./reader');
const DEMO = require('./demo');

// every page; those in OPTION are shown when switched on in Settings
const PAGES = { live: 'Gearbox', graph: 'Temperatures', shifts: 'Shifts', table: 'Shift table', clutches: 'Clutches', temps: 'Heat history', details: 'Details', gears: 'Gears', help: 'Understanding the data' };
const OPTION = { graph: 'graphPage', table: 'tablePage', help: 'helpPage', temps: 'tempPage', details: 'detailPage', gears: 'gearPage' };
const PACKS = ['A', 'B', 'C', 'D', 'E'];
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
        const tRange = (s) => String(s).split('..').map((part) => part.replace(/-?\d+/, (x) => tN(Number(x)))).join(' – ');
        let page = 'live', shift = 0, thermal = 0, thermalTable = false, detailMode = 0;
        const pages = () => Object.keys(PAGES).filter((k) => !OPTION[k] || settings.get(OPTION[k]) === true);
        // px below the page where the kit runs the screen with no bar (G.pageBottom), else 0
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
        // the cold maps only with their option on
        const families = () => MAPS.filter((f) => !/cold/.test(f[0]) || settings.get('coldMaps') === true);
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
        /** What the EGS is asked for: the temperatures, so the session's graph goes on, and what the open page shows. */
        function wanted() {
            const at = pages();
            if (at.indexOf(page) < 0) page = at[0];
            let ds = [];
            if (page === 'live' || page === 'graph') ds = ds.concat(['DA2E', 'DA2A', 'DA34', 'DA22']);
            if (page === 'clutches') ds = CLUTCH_DIDS.slice();
            if (page === 'shifts' || page === 'table') {
                ds = maps().map((x) => x.did).concat(['4133', '4134', '4136', '4137', '41B9', '41BA']);
                if (/cold/.test(family())) ds = ds.concat([family() === 'cold2' ? '41B7' : '41B6']);
            }
            if (page === 'temps') ds = [thermalDid()];
            if (page === 'details') {
                if (detailMode === 0) ds = DETAIL_DIDS.slice();
                if (detailMode === 2) ds = recordIds || Object.keys(cat().records).sort().slice(0, 10);
            }
            if (page === 'gears') ds = ['DA2E'];
            reader.wantFaults = page === 'details' && detailMode === 1;
            reader.setWanted(SESSION.concat(ds.filter((d) => SESSION.indexOf(d) < 0)));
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
            if (page !== 'shifts' && page !== 'table') { reader.refresh(); return; }
            const f = families().map((x) => x[0]);
            setFamily(f[(f.indexOf(family()) + 1) % f.length]);
        });
        ['BTN_SELECT', 'BTN_ACTION'].forEach((b) => ctx.hideButton(b));
        // another map keeps the shift (its tables list the same shifts in the same order); another table starts at its first
        settings.onChange((key) => { if (key === 'shiftGroup' || shift >= maps().length) shift = 0; wanted(); });
        ui.onVisible((name, on) => { if (name === 'MAIN') { reader.setVisible(on); if (on) wanted(); } });
        reader.setVisible(ui.isVisible('MAIN'));
        wanted();
        reader.init().catch((e) => log.warn('EGS diagnostic link: ' + e));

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

        function counterFor(s) {
            if (!s) return null;
            const f = family() === '2' || family() === 'cold2' ? 2 : 1;
            if (/cold/.test(family()) && s.toGear - s.fromGear === 1) return value(f === 2 ? '41BA' : '41B9', s.fromGear - 1);
            if (s.toGear > s.fromGear) return value(f === 2 ? '4136' : '4133', s.fromGear - 1);
            const xs = cat().shifts.filter((m) => m.family === f && m.toGear < m.fromGear);
            return value(f === 2 ? '4137' : '4134', xs.findIndex((m) => m.did === s.did));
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
        function recordRow(cv, t, d, y) {
            const r = rec(d), meta = cat().records[d];
            cv.text(d, 44, y, 28, t.text, { font: 'num' });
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

        const draw = { live, graph, shifts, table, clutches, temps: temperatures, details, gears, help };
        ctx.loop('MAIN', 5, () => {
            const t = ctx.theme(), cv = G.page(ctx.canvas(1600, 520), t), list = pages();
            if (list.indexOf(page) < 0) wanted();
            ex = G.pageBottom(cv) - G.BOTTOM;
            const state = demo() ? 'DEMO' : reader.status();
            G.frame(cv, t, list.map((k) => PAGES[k]), list.indexOf(page), state === 'LIVE' ? [] : [{ text: state, color: t.warn }]);
            // another EGS: its message in place of the page (whose controls would still answer under a cover)
            if (!demo() && reader.checked && !reader.supported) {
                K.text(cv, 'This gearbox is not on the checked list', 800, 250 + ex / 2, 40, t.warn, { align: 'center', bold: true });
                K.text(cv, K.fill('Its control unit: {n}', { n: reader.sgbd }), 800, 304 + ex / 2, 25, t.dim, { align: 'center' });
                K.text(cv, 'To read it anyway: Settings, Other gearboxes, Try any', 800, 346 + ex / 2, 25, t.dim, { align: 'center' });
            } else draw[page](cv, t);
            return ui.image('MAIN_GFX', cv);
        });
    },
});

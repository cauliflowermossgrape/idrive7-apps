'use strict';
/**
 * units.js - the units Live Data shows its values in. Values are read and kept in the car's units (°C, bar, hPa,
 * Nm, kW, km, km/h, l, l/h, l/100 km); one is converted only where it is shown, by Settings:
 *   tempUnit      Celsius / Fahrenheit
 *   pressureUnit  bar / psi / kPa (hPa and kPa values too: ambient pressure, boost control deviation)
 *   torqueUnit    Nm / lb-ft
 *   powerUnit     kW / hp / PS
 *   distUnit      km and km/h / miles and mph
 *   volumeUnit    litres / US gallons / UK gallons (l/h too)
 *   lambdaAs      lambda / AFR (air-fuel ratio: lambda x 14.7 on a petrol engine, x 14.5 on a diesel)
 * Fuel consumption in l/100 km becomes mpg with miles and gallons both set (US or UK gallons), else it stays.
 * Values the car already sends in its own display units (mph, mpg) are left as they come.
 *
 *   const U = units((key) => settings.get(key), () => diesel);
 *   U.shown({ n, u, d }, item) -> the value in the unit Settings names (d: the decimals that fit it); item.lambda:
 *                                 a lambda value (no unit), shown as AFR with lambdaAs 'afr'
 *   U.unit(u)                  -> the unit a value in u is shown in
 *   U.decimals(u, d)           -> the decimals for a value of u shown with d
 *   back(shownUnit)            -> { base, k, o } (shown = base x k + o) for a linear one, { base, inverse: true } for
 *                                 mpg, or null: the gauges' scales are kept in the car's units (screens.js)
 */
const KEYS = ['tempUnit', 'pressureUnit', 'torqueUnit', 'powerUnit', 'distUnit', 'volumeUnit', 'lambdaAs'];
const PSI = 14.5037738, MI = 0.621371192, GAL_US = 0.264172052, GAL_UK = 0.219969157;
// per setting and choice: the car's unit -> [shown unit, factor, offset, decimals more (+) or fewer (-)]
const RULES = {
    tempUnit: { f: { '°C': ['°F', 1.8, 32, 0] } },
    pressureUnit: {
        psi: { bar: ['psi', PSI, 0, -1], hPa: ['psi', PSI / 1000, 0, 2], mbar: ['psi', PSI / 1000, 0, 2], kPa: ['psi', PSI / 100, 0, 1], MPa: ['psi', PSI * 10, 0, -2] },
        kpa: { bar: ['kPa', 100, 0, -2], hPa: ['kPa', 0.1, 0, 1], mbar: ['kPa', 0.1, 0, 1], MPa: ['kPa', 1000, 0, -3] },
    },
    torqueUnit: { lbft: { Nm: ['lb-ft', 0.737562149, 0, 0] } },
    powerUnit: { hp: { kW: ['hp', 1.34102209, 0, 0] }, ps: { kW: ['PS', 1.35962162, 0, 0] } },
    distUnit: { mi: { km: ['mi', MI, 0, 0], 'km/h': ['mph', MI, 0, 0] } },
    volumeUnit: {
        gal: { l: ['gal', GAL_US, 0, 1], 'l/h': ['gal/h', GAL_US, 0, 1] },
        galuk: { l: ['gal', GAL_UK, 0, 1], 'l/h': ['gal/h', GAL_UK, 0, 1] },
    },
};
const PER100 = { 'l/100km': 1, 'l/100 km': 1 };
// mpg = MPG / (l/100 km): 100 km in miles over 1 l in gallons
const MPG = { gal: 100 * MI / GAL_US, galuk: 100 * MI / GAL_UK };
const MPG_MAX = 99.9;               // as the car's own display: coasting reads "99.9", not thousands
const STOICH = { petrol: 14.7, diesel: 14.5 };

// every shown unit -> its car unit and the line between them (screens.js: a scale kept in the car's unit)
const BACK = {};
Object.keys(RULES).forEach((key) => Object.keys(RULES[key]).forEach((choice) => {
    const r = RULES[key][choice];
    Object.keys(r).forEach((base) => { if (!BACK[r[base][0]]) BACK[r[base][0]] = { base, k: r[base][1], o: r[base][2] }; });
}));
BACK.mpg = { base: 'l/100 km', inverse: true };
const back = (u) => BACK[u] || null;

function units(get, diesel) {
    const rule = (u) => {
        for (const key of KEYS) {
            const r = RULES[key] && RULES[key][get(key)];
            if (r && r[u]) return r[u];
        }
        return null;
    };
    const mpg = () => (get('distUnit') === 'mi' ? MPG[get('volumeUnit')] || null : null);
    const afr = (item) => !!(item && item.lambda) && get('lambdaAs') === 'afr';
    const stoich = () => (diesel && diesel() ? STOICH.diesel : STOICH.petrol);

    function unit(u) {
        if (PER100[u] && mpg()) return 'mpg';
        const r = rule(u);
        return r ? r[0] : u;
    }
    function decimals(u, d) {
        if (PER100[u] && mpg()) return 1;
        const r = rule(u);
        return r ? Math.max(0, (d == null ? 0 : d) + r[3]) : d;
    }
    function shown(v, item) {
        if (!v || typeof v.n !== 'number') return v;
        if (afr(item) && !v.u) return Object.assign({}, v, { n: v.n * stoich(), u: 'AFR', d: v.d == null ? undefined : Math.max(1, v.d - 1) });
        if (PER100[v.u] && mpg()) {
            // (no fuel used: the most the display shows)
            const n = v.n > 0 ? Math.min(MPG_MAX, mpg() / v.n) : MPG_MAX;
            return Object.assign({}, v, { n, u: 'mpg', d: v.d == null ? undefined : 1 });
        }
        const r = rule(v.u);
        if (!r) return v;
        return Object.assign({}, v, { n: v.n * r[1] + r[2], u: r[0], d: v.d == null ? undefined : Math.max(0, v.d + r[3]) });
    }
    return { shown, unit, decimals, afr };
}

module.exports = { units, back, KEYS, RULES, MPG, MPG_MAX, STOICH };

# Live Data

Live values from the car and its control units, a trip computer with the fuel cost, and gauge
screens of your own, one of them as the home-screen widget. It only reads: nothing is written,
coded, reset or actuated.

## Pages

| Tab | What it shows |
|---|---|
| **Gauges** | Screens of your own: dials, sport-display bars and big numbers (with the last 5 minutes as a trace and their min / max). Tap or press a gauge to choose its value: a group, then the value, with what each one reads now. The layout and the removal of a screen are in the same sheet. A new install starts with two screens: *Engine* (engine speed, oil, coolant, boost) and *Trip* (fuel consumption, and this trip's consumption, distance and cost). Up to 6; the next one starts on the page after the last. *Misfires, all cylinders* (Engine unit: Ignition and knock) shows every cylinder's misfire counter side by side on one gauge, the total big, a cylinder well ahead of the others in yellow. Values show in the units Settings names (km or miles, psi, lb-ft, hp, gallons, AFR ...); the scales follow. |
| **Trips** | The trip computer: this trip (or the last), the last 5 trips, today, the last 7 and 30 days and everything recorded: distance, fuel, consumption, cost, time, average and top speed, tank and odometer. A trip runs from the engine start until the engine has been off for 10 minutes, and it is counted in the background: the app starts with the car, so it need not be opened. The fuel price (1.80 a litre to start with, in Settings' currency, EUR by default) is set on the Totals page. |
| **Log** | Records values as a table (CSV): Start log, Stop log. *Values* picks which: Pull (rpm, pedal, speed, boost, ignition, knock retard, intake air, fuel pressure, lambda, as far as the engine unit has them), one Gauges screen or all of them. Shown while it runs with each value's lowest and highest, and kept with every saved log; tap one to see them, copy it to a USB stick (folder `LiveData`) or delete it. A line up to 20 times a second whenever a value changed; the engine unit's own values as fast as it answers. It stops by itself after an hour, at 8 MB, when the storage is nearly full or a minute after the app was left; nothing is deleted by itself. The files: `data/logs/*.csv` in the app's folder |
| **Signals** | What the car sends the head unit on its own over SOME/IP (`signals.js`), with no request to any unit: engine speed, torque and power, the sport display's power / torque / boost, pedal, temperatures, fuel in the tank and range, odometer, the board computer's averages, speed, gear, driving mode, accelerations, yaw / roll / pitch rates, steering angle, outside temperature, battery, tyre pressures and temperatures. |
| **Engine: Energy** | The DME's 12 V battery and charging values; when the scan identifies supported units, the BATT48 battery's voltage, current, SOC, SOH and temperature, and the PCU48 converter's 12 V / 48 V voltage, current, power and energy-flow mode. Only values in view are read. A missing unit or unsupported layout is not evidence that the car lacks a 48 V system. |
| **Engine** | The engine unit's values worth a look, in groups (`useful.js`): engine, temperatures, oil (pressure, level, life, fuel in the oil), fuel (rail pressures, consumption, ethanol), fuel quality (the adapted octane, the time since refuelling, how many refuellings the engine unit counted as low, medium and high quality, and the last five with their mileage and quality: identifier 4035, also on the S63's master unit), boost and air, ignition and knock per cylinder, VANOS and Valvetronic, mixture and injector corrections, wear and service (spark plugs, particulate filter). The 12 V group is on its Energy pages, after the engine's own. Each value comes from the first identifier the car answers, and one the car doesn't have is left out. Per-cylinder values stop at the engine's own cylinder count, from the engine unit's list of its misfire monitors (asked once a start; a B48's engine unit also answers the cylinder 5 and 6 identifiers), so a 4-cylinder lists four; while the list isn't known all six are listed. A V8 with two engine units (N63, S63, S68: the engine unit's SGBD index says so, asked once and remembered for 90 days (asked again at once if the second unit stops answering), or a scan finds the second unit) also has misfires and rough running of cylinders 7 and 8, the master's ignition angles and injector corrections for bank 1 only, and *Bank 2* groups read from the second unit (`0x13`): its cylinders' ignition angles and injector corrections, knock, boost, VANOS, mixture, fuel consumption and exhaust. Its fuel figure for the trip computer is both units' added (never one bank's). Not yet checked on a car. |
| **Units** | *Scan units* asks every control unit at once for its type (UDS `22 F1 50`). A unit's page has its identification (VIN, part, hardware and software numbers: ISO 14229 `22 F1xx`), the engine unit's also the OBD-II data it supports (SAE J1979 service 01 and 09), and every identifier its catalog lists except the curated built-in battery/converter values reserved for Energy. Full local catalogs retain their normal unit-page and *Read all* behavior. *Read all* asks each one once and keeps what answered in `data/scan-<address>.json`. |
| **Hunter** | A developer tab, shown only with *Settings > Advanced settings > Signal Hunter tab (developer)*: which value moves when you do something in the car. *Mark before*, then open a door, switch the A/C or press a button, and *What changed* lists every value the car sent differently since, before and now, with how often and a trace. *Live* shows what is moving right now, *Found* the values you labelled (*Label it*, the label chosen in Settings), *Playback* a saved window (*Save window*: by default 20 s before and 10 s after) step by step, *How it works* the same in words. It listens, read only, to every status field the apps in this repo declare (`hunter_fields.js`, written by `kit/tools/gen_signal_hunter.js`): what the car already sends the head unit, not raw CAN. Nothing is sent to the car. It listens only while the setting is on and a Hunter page is on screen (never in the background or for the widget); labels and windows are kept in `data/hunter/`. Noise (values that flap in the first 10 quiet seconds, counters, checksums and clocks by name) is learned and hidden. |

*Settings > App theme* picks how the app looks. *Classic* (the default) is described above. *Modern* shows the same
data with larger gauges and shorter lists:

- **Gauges**: *Screen 1*, *Screen 2* and *+* are over the gauges. The sheet for a gauge's value has the groups on the
  left (*Most used* first) and their values on the right; *Layout* shows the layouts as pictures and removes a screen.
- **Trips**: the periods are on the left, with *Compare* for all of them in one table. The consumption counts the fuel
  burned at 5 km/h or more; *With standing* is the one over all the fuel, as in Classic and in a log.
- **Engine**: *Overview* with nine values large, then a group at a time.
- **Battery** (Classic: Engine, Energy), **Log**, **Car signals** and **Control units** are switched on in *Settings >
  More pages and data*. A page that is off asks nothing and is not subscribed to (a log that is still running keeps its
  page). *All engine values* there adds the seldom used ones to the Engine page and to the list for a gauge.

**This drive's misfires and knocks** (issues #327, #344). *Misfires this drive* (per cylinder, and all
cylinders on one gauge) first asks the engine unit's own count: its OBD misfire monitor per cylinder
(service 06, monitor A2 = cylinder 1 .., test 0C = this driving cycle; or the same as UDS `22 F6A2` ..),
which the engine unit keeps since the engine was started, the way M Vitals reads it. The first reading of
a drive is that drive's so far, and each rise after it is added. An engine unit that answers neither
falls back to its live misfire counters, which count over a moving window (they rise and fall back):
every rise between two readings is added (a fall adds nothing), so misfires that come and go between two
readings are missed. *Knocks this drive* (Engine unit: Ignition and knock, also on the Engine page) adds
up every knock the same way Redline's knock warning sees one: *Knock detected* going from *no* to *YES*,
or knock control pulling the ignition 2.25° or more (*Knock control retard (mean)*, identifier 554C, read
along with it, on the DME8FF engine units: B58, S58 and their V8 pairs). Each start of either counts once.
The flag is only set for a moment and is seldom caught between two readings, the retard stays a while
(before 1.2.22 only the flag counted, so Redline could warn while this stayed at 0). The app keeps these totals itself from the readings it takes anyway, so they
only cover the time the values were being read (on the Engine page, a gauge on screen or the widget):
nothing is read for them in the background. A knock that comes and goes between two readings is still
missed; the totals are a lower bound.

**Knock sensors and superknock** (issue #344, read only; each value only on the engine units whose BMW
SGBD gives its identifier that meaning, since older engine units use some of the same numbers for other
values). Ignition and knock also has each cylinder's *Knock sensor signal* and the *Knock reference level*
knock control compares it with (V·ms, identifiers 5883 .. 5895 and 4A37 .. 4A3C; DME8FF engine units: B58,
S58 and the G-series S63 / S68). *Superknock (pre-ignition)* has how often superknock made the engine cut
injection, by engine speed range and load range (4B10 .. 4B22, ranges 1 .. 3), on the engine units
DME8FF_R / DME8FF_L, DME_BX8 (B48, B46), MEVD1724, MEVD1725, MEVD172Y, N55_ALP, S55, N63TU and S63TU; a
V8's bank 2 from its own engine unit. Not on MSD85 / MSD87 (N63, S63 before TU) or MEVD172, where these
identifiers are injector values or not there. The DME8FF units also give their count of superknocks over all drives and cylinders (identifier
407F, its total). These are the engine unit's own counters: nothing is reset. A new drive
starts them at 0: the trip computer's next trip (a stop to refuel is the same drive), or with the trip
computer off, each time the car is switched on. *Reset drive totals* on the Engine page (where the
lists are paged: *Browse*, then press on one of the totals) starts them again. They are the app's own
numbers: nothing in the car is reset, and they are not kept when the head unit sleeps.

The **home-screen widget** shows the screen *Settings > Home-screen widget shows* names: the big
widget as a picture of its gauges, the small one as text lines.

Where the kit runs the screen (the GPU renderer, *Screen layout: Full screen*) a finger or the
controller scrolls the lists and the sheets are drawn over the page. Elsewhere the lists are paged
(*Next page*) and *Browse* gives the knob the same jobs.

## How it reads

- **Only reading.** The diagnostic link the app has (`kit/runtime/readonly-diag.js`) refuses every
  service but `22` ReadDataByIdentifier and OBD-II `01` / `09`, and every functional request but
  `22 F1 50`, before anything reaches the transport. No session change, no tester present, no
  routine, no write, no clear. Car signals are only watched, never set or called.
- **Gently.** One request at a time, at least 25 ms apart, while the app's screen or its widget is
  shown; the values in sight only, up to 8 identifiers of one unit in a request once their reply
  lengths are known. A value a unit doesn't have (NRC 31) is asked again after 30 s at the soonest.
  In the background only the trip computer's fuel figure, once a second while the engine runs, until
  the car's fuel signal has learned its scaling.
- **Small files.** `data/trips.json` (a few kB that never grow), `screens.json`, `signals.json` (the
  fuel signal's scaling), `units.json` and the scans.

### Direct engine link (beta)

Settings, off by default. The engine unit's reads go over the car's own network (HSFZ, as BMW's OBD cable) instead of
through the head unit's diagnostic service, for more values a second. It is used only where the gateway answers on the
169.254 network, the engine unit gives the same VIN both ways and eight test reads were at least a fifth quicker; else,
or when it stops answering, everything goes the usual way. The same read-only check is in front of it. The log says
whether it is in use ("direct link: ..."). Not tried on a car yet: some head units may not reach the gateway at all.
Code: `direct.js`, test: `kit/tools/test_live_log.js`.

### Energy flow

On Energy, the converter mode indicates `48 V -> 12 V (buck)` or `12 V -> 48 V (boost)`.
This is the reported operating mode, not proof of actual power transfer or recuperation.
Both sides' signed currents and powers are shown separately, without inferring their sign convention.
For BATT48, a negative battery current means charging. The existing DME 12 V current remains
uninterpreted. Use *Scan units* to identify the 48 V controllers; `PCU48_2` has no supported mapping.
No battery-health verdict, efficiency estimate or vehicle-wide energy balance is calculated.

## Catalogs

A catalog tells how to decode a unit type's replies (the `kit/runtime/sgbd.js` format).

- **Built in** (`builtin/`, in git): the engine unit's identifiers that the Engine page uses
  (`DME8FF_R`, the B58 / B48 / B38 engines of the G series and a V8's two units; 123 identifiers), the curated BATT48
  and PCU48 identifiers used by Energy, and the SGBD index that names unit types. Battery and
  converter layouts are static source mappings and have not yet been qualified on a vehicle.
- **Full** (`catalog/`, not in git): every readable identifier of a unit type, made from the public
  [EdiabasX SGBD reference](https://emdzej.github.io/ediabasx-docs-sgbd/) with
  `python3 kit/tools/sgbd_catalog.py <sgbd>` (and `--index`). With it, a unit's page lists every
  identifier of its type (1789 for `DME8FF_R`), and a gauge can show any value that answered.

The standard identification and OBD-II values (`std.js`) are public standards and work on any unit.

## Settings

| Setting | Default | |
|---|---|---|
| Unit pages show | What the unit may have | or only what answered, or everything its catalog lists |
| Scan units when opened | on | |
| Home-screen widget shows | Gauges 1 | and its picture size and redraws a second |
| Trip computer | on | counts every drive in the background |
| Currency | EUR | of the fuel price |
| Temperature unit | Celsius | every temperature, its gauge scale included, in °C or °F |
| Pressure unit | bar | boost, oil, fuel and tyre pressures (and the ambient pressure) in bar, psi or kPa |
| Torque unit, Power unit | Nm, kW | lb-ft; hp or PS |
| Distance and speed | km, km/h | or miles and mph |
| Fuel volume | litres | or US / UK gallons; with miles too, consumption in mpg (US or UK) instead of l/100 km |
| Lambda shown as | lambda | or AFR, the air-fuel ratio (lambda x 14.7, x 14.5 on a diesel) |
| Show sources and unverified values | off | the identifier or signal each value comes from, car signals whose scaling isn't known yet (raw numbers), the units' refusals |
| Signal Hunter tab (developer) | off | with *Advanced settings* on; then its label, window length (10 / 20 / 30 s), play speed (0.25x / 1x) and whether noisy values show |

## Build and test

```sh
python3 kit/tools/build.py live_data
node kit/tools/test_live_data.js          # read-only link, decoding, built-in catalog, defaults, picker, trip computer
node kit/tools/test_signal_hunter.js      # the Signal Hunter tab
node kit/tools/gen_signal_hunter.js       # rewrite its field list after an app declares new signals (--check: CI)
node kit/tools/emu.js live_data           # the live emulator, with demo data
```

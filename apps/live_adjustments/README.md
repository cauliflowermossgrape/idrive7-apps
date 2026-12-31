# Engine Config

Live tweaks over the head unit's own diagnostic link (InternalTasu, DME `0x12`), one tab
each. Opening the app only reads; a command leaves only on a button press (or, with Drive
mode chosen on the Exhaust Flap tab, on a driving mode change).

*Settings > App theme* picks how it looks; the features, settings and commands are the same in both:

- **Classic** (default): each tab with its big state word and the buttons under it.
- **Modern**: the choices on the left and the car on the right; the top right corner stays free for the HMI's
  time and status icons.

The files:

| | |
|---|---|
| `ui_classic.js`, `logpage_classic.js`, `muffler_img.js` | the Classic theme's pages and the Data Log's |
| `ui.js` | the Modern theme's pages: which rows each has, what a press runs, the line with the DME's answer |
| `look.js` | how Modern looks: rows, buttons, tiles, the car, its light, valves and flames |
| `motion.js` | what moves, by the clock. With nothing moving the page is drawn a few times a second only |
| `pics.js`, `car.pics`, `jpeg.js` | the pictures, unpacked when a page first draws them |
| `names.js` | names of your own for the maps and burble slots (*Edit names*) |
| `datalog.js`, `logpage.js`, `meter.js`, `logger.js`, `phonelog.js` | the Data Log |

Settings of the Modern theme: *Car colour* (five) and *Car animations* (off: the pages change without movement).

**The car** is "2021 BMW M3 (G80)" by [twr422](https://sketchfab.com/3d-models/2021-bmw-m3-g80-f153f11578314facb9f03ff96b3eed7a),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), rendered to pictures; colour changed, BMW logo removed. The app
names it under Settings, *Credits*. The pages
only name the tuning software that was picked: no logos of its makers.

## Exhaust Flap

BMW's own `0x2F` job on DID `0x60FD` (Bosch MG1 / DME8): `2F 60FD 03 03E8` open,
`2F 60FD 03 2328` close, `2F 60FD 00` hands the flap back to the DME. The *Exhaust Flap*
setting is the arm switch and ships **Disarmed** (simulated, nothing is sent). Tested on one
car with an MG1 and on a G20 320i (B48).

G-series V8s (DME8FF_R at `0x12`, DME8FF_L at `0x13`: N63TU2/3, S63TU4, e.g. M550i, M50i, M5 F90):
each engine unit drives its bank's flap, so the command goes to both (the master's SGBD index
says it is a V8, then `0x13` is probed). BMW's SGBD takes the same `60FD` values there (1000 /
9000). A unit that refuses `60FD` but answers `22 631E` runs the controlled flap
(`GER_EL_AGK`): `2F 611E 03 <% x 81.92>` (open 100 %, closed 0 %), `2F 611E 00` hands it back.
Not yet tried on a V8 (#214).

A DME that answers `conditions not correct` (NRC `22`) has the command but does not take it at that
moment: the tab says the engine refuses it right now, and *Hold* asks again. The controlled flap's
refusal is named only by a DME that has it.

The tab shows the exhaust with its flap (Modern: the car's four tailpipes, the valves turning in the outer two), and four buttons:

| Button | What it does |
|---|---|
| Open | the flap open |
| Close | the flap closed (the rpm guard below) |
| OEM | the flap handed back to the DME |
| Drive mode | the flap follows the driving mode (FES) on every change: Sport / Sport+ / Sport Individual → Open; Comfort / Comfort+ / Comfort Individual / Adaptive → OEM; Eco Pro / Eco Pro+ / Eco Pro Individual → Close. On a plug-in hybrid (330e, X5 45e ...): Sport / Sport Individual / Sport+ / Boost → Open; Hybrid / Hybrid Comfort → OEM; Hybrid Eco / Electric / Electric Individual → Close. The line under the state word names the driving mode. Open, Close or OEM stop following it. Saved with the settings (key `driveLink`, not in the menu), so it is still on after the next start |

**With MHD picked** (*Tuning software*, below; still behind the *Exhaust Flap* arm switch) the tab uses MHD's own flap
setting instead, the one in MHD's menu in the cluster: `2F 02 00` OEM, `2F 02 01` open, `2F 02 02` closed, sent once.
The DME keeps it, so *Hold* and *Close: hand back above* do not apply. The DME's setting is read whenever the app looks
for the DME, and every 2 s while the tab is on screen with the ignition on (`mhd.js`). Until it has been read, nothing
is selected. A DME that doesn't have MHD's flap command (a tune without it) gets BMW's job instead, with *Hold* and
*Close: hand back above* as without a tune.

What the flap should do is `auto.js`; every command still goes through `controller.js`.

| Setting | Default | |
|---|---|---|
| Hold Open / Close | On | the DME lets a tester's command go after ~20 s: On sends Open / Close again every 15 s, or every 5 s (so the flap opens again sooner after the engine starts on its own strategy, issue #342) (armed only); Off lets the car take over |
| Open after every start | Off | the flap opens by itself after every start and is held, without opening the app (issue #364; armed, with Hold on). Open, Close or OEM pressed later counts until the next start. Drive mode, when chosen, is followed instead; MHD's flap keeps its own setting. The app starts with the car for this and stays idle, sending nothing, while it is off |
| Close: hand back above | 4,000 rpm | 2,500 – 5,500 rpm or Never: Close is paused (OEM sent, the DME opens the flap as it needs) while the live engine speed is above it, and resumed 500 rpm below it. Open and OEM are never paused |

**No engine speed** (armed, a Close limit set, no live engine speed for 5 s): a manual Close
becomes OEM and stays OEM until Close is pressed again; Drive mode's Eco Pro becomes OEM and
Close comes back by itself once a live engine speed below the limit is back. Demo data never
counts as an engine speed. Tests: `kit/tools/test_live_adjustments_exhaust.js`.

## Tuned DME: BM3, MHD and MG Flasher

Engine Map, Burbles, Active Sound and Max Cooling are **not BMW jobs**: the tuner's code in
the DME handles them. Pick the tuning software the car runs in Settings, *Tuning software*,
and its tabs appear. It ships **Off**, and then nothing at all is sent — no detection, no
command — and no extra tab appears. Code: `tune.js`.

| Tab | BM3 | MHD | MG Flasher |
|---|---|---|---|
| Exhaust Flap | BMW's job, as without a tune | `2F 02 <0 OEM, 1 open, 2 closed>`, read back; BMW's job when the DME doesn't have it | BMW's job |
| Engine Map | maps 1–4, memory write, confirmed by read-back where the DME allows it | `2F 01 <map-1>`, accepted on the DME's echo, read back; each map's fuel and power, or the tune's name | slots 0–4, `2E 69 45` |
| Burbles | aggression 0–12 in 0.5 steps, read-back where the DME allows it, Off | — | slots 0–5, `2E 69 46` |
| Active Sound | ASD on / off (`2E 5FFD 00` / `01`), accepted, not read back | — | — |
| Max Cooling | — | `2F 03 01` / `2F 03 00`, accepted on the echo; **On only with the engine running** (live engine speed over 500 rpm, demo data never counts); Off always | `2E 69 47 01` / `00`, On only with the engine running |
| Valet | — | — | `2E 69 4A 01` / `00`, less power |

**BM3** (this replaces the separate BM3 Live app; `bm3_protocol.js`, `bm3_profiles.js`): when
BM3 is picked, the app reads the CustomROM marker and it must match a known ROM profile in
`bm3_profiles.js`. Unknown ROMs are rejected and no memory is written. `config.bm3MarkerAddress`
in `app.json` is the firmware-dependent marker location (limited validation). Some CustomROMs refuse to have it read
(`2C`: NRC 33, `23`: NRC 10). The ROM then comes from the calibration's info text (`31 01 02 05` and the calibration's
entry of `22 F1 01`), which holds the marker too, and after that everything is asked again as tester `F4`, as
bootmod3's own app does. A map or burbles read or write refused to the head unit is sent again as `F4` in the same way; a
change the DME takes but doesn't let be read back shows as *accepted*, not *confirmed*. **The info text and `F4` have
not been seen working with BM3 on a car yet.** The log says which way worked. The profiles
hold only ROM identifiers and address / scale metadata, no tune contents. This app is
independent of and unaffiliated with bootmod3.

**MHD** commands come from captures a1-mapping attached to PR #23. MHD's own marker sits at a
ROM-dependent address (`0x807FF750` in that capture; another MG1 answered `7F 23 72` there),
so it is not read: a press counts only when the DME echoes it back. An untuned DME refuses it
and the tab says *Not available on this car*.

The flap and the active map are read from the DME's memory (`mhd.js`), so both show without pressing anything (the map
while its tab is on screen with the ignition on):
`23 24 B0 00 60 E5 00 01` (flap: 0 OEM, 1 open, 2 closed) and `23 24 B0 00 60 FD 00 01` (map - 1). They are only read
when the DME's software list (`22 F1 01`) names `00005C64` or `00005D55`. With other software, or when the DME refuses
the read, nothing is selected until something is pressed. One car (`00005D55`) answered both; that they follow a change
in MHD's menu is not confirmed yet.

The map tab also shows what each map is for. Once the active map has been read, the DME is asked for the tune's name
(`31 01 02 05` and the calibration's entry of `22 F1 01`: its info text, the name in the last 64 bytes), once each time
the app is opened. An MHD multi-map names the fuel and power of its four maps, shown under them; for a single map or a
custom tune the name itself is shown. Read on one car with an MHD Stage 1 multi-map.

**MG Flasher** (experimental; Custom Code 6.9 and later): the engine map (slots 0 to 4), burbles, Max Cooling and valet.
The map's command is `2E 69 45 <slot> <sum of the three bytes>`, the others' `46`, `47` and `4A` in the same form, as published in
[mlurker/bmw-idrive7-advokat](https://github.com/mlurker/bmw-idrive7-advokat), sent as tester `F4`. **It has not been seen
working from the head unit yet**: that project's changelog tells of a car that refused every write sent as the head unit's own
`F2` (`7F 2E 69`). The active map isn't read back: only `6E 69 45` selects a map (the others alike), and after a refusal or no answer the page
says that it may not have changed. A busy DME is asked again for 2 s. Independent of and unaffiliated with MG Flasher.

**V8 and V12: no map or burbles changes** (`one_unit.js`, all three tunes). They have two engine units, `0x12` and `0x13`,
one for each bank, and the commands here go to `0x12` only. Before the first change after a start the app makes sure there is only one: the DME's
index (`22 F1 50`) has to be one of BMW's single units, `0x13` has to stay silent twice, and the DME has to answer
again after that. Whatever isn't certain is not sent, and the tab says why. MG Flasher's valet and Max Cooling on are held to the same; Max Cooling off always goes out.

**Validated on a car** (one MG1 with MHD multi-map): Engine Map and Max Cooling work from the
app. Over ENET, `2F 01 01` was echoed and the engine note changed (map 2), and `2F 01 02` made
the check engine light flash (MHD's map-change indication) — the map page says that is
normal. None of the DIDs MHD reads (`22 3010/3020/3030/3031/3032/37FE/586A/4098`) changed
between map 1 and map 2. BM3: limited smoke testing on one G22 (as the former BM3 Live app).

**PIN for Engine Map and Burbles** (setting, off by default): the Engine Map and Burbles tabs show a keypad
until the PIN is entered (one PIN, one unlock for both). Turned on, it asks for a new 4-digit PIN twice. It locks again whenever the app leaves the screen;
5 wrong PINs block it for 60 s. Turning the setting off asks for the PIN first. Only a salted hash is saved
(`mapPinCode`). Forgot it: delete the app's `settings.json` or reinstall the app.

**Other tuning software**: add a choice to the `tuner` setting in
`app.json`, its tabs to `FEATURES` in `tune.js` and its commands there, with a test case in
`kit/tools/test_live_adjustments.js`. Contributions from owners who can capture the commands
on their own car are welcome; please test in the live emulator (`node kit/tools/emu.js
live_adjustments`) before opening a PR.

## Data Log

Records up to six of fourteen engine values up to ten times a second. Stopped, the log is saved and its page opens.

- **Reading** (`meter.js`): `22` and OBD-II `01` to the engine unit `0x12` through the kit's `ReadOnlyDiag`, only while the
  page is shown or a log runs, the ignition is on and no other request of the app is out. A value the engine unit doesn't
  have is marked in the list. Recording goes on over the other pages and with the app in the background.
- **Files** (`logger.js`): CSV in the app's own data, on the car only. The last **5** logs stay, the oldest goes. A log ends
  by itself after 30 minutes, at 3 MB, without values for 30 s or with the storage nearly full.
- **To the phone** (`phonelog.js`): the saved page's QR code *is* the log, packed into a link behind the `#`, the part of an
  address a browser never sends. [docs/log](../../docs/log/index.html) unpacks it in the phone's browser, draws it and saves
  it as CSV, so it needs no connection between phone and car and works with CarPlay and Android Auto in use. A long log is
  spread over up to four codes with fewer values a second.
- **To a USB stick**: the CSV in the folder `EngineConfig`.

## xDrive (experimental)

Switches xDrive off (rear-wheel drive) until the next ignition cycle, using the DSC's own
diagnostic job `LMV_FUNKTION` (issue #28). The *xDrive (experimental)* setting ships **Off**:
then no tab appears and nothing is sent. Code: `xdrive.js`.

- DSC, diagnostic address `0x29`, DID `0xDBE1`: `22 DB E1` reads it (1 = xDrive on, 0 = off),
  `2E DB E1 00` switches xDrive off. A full ignition cycle (terminal 15 off, then on) brings
  xDrive back. On the DSC variants where `2E DB E1 01` was measured to bring it back at once
  (`ON_INDEX` in `xdrive.js`: DSC_G30N `0F2850`, G01 X3 M40i) the tab also has an **xDrive on**
  button - the same write with `01`, the same checks and double press. Elsewhere no "on" command
  is sent.
- The same job is in BMW's descriptions of both G-series DSC families (DSC_G20 and DSC_G30N), so
  the tab works on any G car whose DSC answers `22 DB E1`. If the DSC answers the write with "not
  in this session" (NRC `7E` / `7F`), the app opens the extended session (`10 03`) and sends the
  same write once more.
- The DBE1 path covers DSC_G20, DSC_G30N, DSC_G11, DSC_I1 and IB_G2X (and an unidentified DSC
  that answers the read). A car with another unit at `0x29` and a G VIP (`0x39`, VIP_G05 /
  VIP_G30N) uses the VIP's job instead: `2E DB 2F 00` (`STEUERN_LMV_FUNKTION_QDM`), sent with
  the engine running or the car READY, stationary in P. `22 DB 44` is read and logged but not
  shown as the mode (it read 0 in both modes on a G22); the front-axle torque shows the effect.
  This is the G05 xDrive45e (IB_G05, `0F2500`), where the DBE1 write was accepted and did nothing
  (issue #52).
  On an ICE G05 (diesel X5: IB_G05 `0F2500`, VIP `0F2520`, LMV `0F2180`) the VIP takes the same
  job with the engine **off** instead, as the DSC's DBE1: ignition on, P, stationary (measured:
  xDrive to RWD, front-axle torque ~0, back after an ignition cycle). With the engine running it
  answers NRC `33`, which there means the engine runs; the tab says to switch it off.
- The DSC accepts the DBE1 write only with the ignition on, engine **off**, selector in P, parking
  brake on and the car stationary; on a hybrid, READY with the engine stopped is allowed. The app
  also refuses unless live data shows the ignition on, the engine off, the car stationary and the
  selector not in R/N/D (it can't read the parking brake). Exception, measured on a G01 X3 M40i
  (DSC_G30N `0F2850`, `ENGINE_RUNNING_OK` in `xdrive.js`): that DSC takes the write with the
  engine **running** (P, parking brake, stationary) - and also in D during an auto start/stop
  engine stop with the parking brake off, and stationary in D on the brake with the engine running
  (owner's report): there the selector may be P or D (not R / N; `ANY_SELECTOR_OK` in `xdrive.js`),
  "Stationary" stays the gate, and the "Engine off" check is left out on that variant. With the car reporting ignition on
  (not READY) the engine counts as off whatever the rpm says: on some cars the rpm signal stays
  above 50 for minutes after switching off (issue #28). The button has to be pressed twice
  within 6 s.
- The G05 xDrive45e has the same VIP (`0F2520`) and takes the job the same way, with the engine off
  and the ignition on (confirmed in diagnostic mode, issue #52). Another VIP that answers NRC `33`
  may want an unlock this app doesn't do; the tab suggests diagnostic mode first.
- **Diagnostic mode:** where the DSC answers NRC `33` (security access) with every check green,
  switch the ignition on in diagnostic mode (press Start three times quickly, without the brake)
  and press again. That is how the write went through on a G26 (DSC_G20 `0F2510`, issue #63) and
  a G20 330e (issue #52); the tab says so.
- The mode comes from the transfer case itself when it has been read: the requested-torque
  qualifier in `22 DB 32` (bytes 7-8, also the last byte of `DB31`) is `0x20` / `0x21` while the
  LMV is active and `0xE8` after the OFF write (`(q & 0xC0) == 0xC0` = off; the same two values are
  in ezl0l's G22 samples and in the G01 logs), engine on or off. Right after an accepted write the
  LMV is read once more and the `command_accepted` line says `physicalEffect: verified_by_lmv`
  when its qualifier agrees. Without a DB32 answer the old rule holds: with the engine off DBE1
  reads 0 on the DSC_G20, so AWD / RWD from DBE1 is shown only once the engine is running (on the
  DSC_G30N `0F2850` DBE1 reads 1 with the engine off too). Started in the same ignition cycle, the
  cluster shows an all-wheel-drive notice. While xDrive is off the DSC stores DTC `480724` (LMV
  function unavailable, sub-function inactive); after the ON write it stays as a historic entry.
- Only the tab reads the DSC: the SGBD index (`22 F1 50`) once, then DBE1 every 4 s. A DSC that
  refuses the read (a rear-wheel-drive car) is never written to.
- Front-axle torque, to see the effect while driving: the transfer case (LMV, `0x19`), `22 DB 32`
  (`LMV_MOMENT`: actual and requested Nm, raw / 4), every second while the tab is shown (the Nm
  are shown with the engine running), plus the highest requested value while moving. With xDrive
  off it stays at 0 Nm (−1.75…−2.5 Nm on every launch to 66 km/h on the G01, against 256…433 Nm
  peaks before the write).
- Transfer case variant: one `22 F1 50` (SGBD index) to the LMV when the tab opens, shown next to
  the DSC variant. Known G-series units: `0F2180` (LMV-G ATC13, MPC5643L) and `0F29E0`
  (LMV-G ATC13_2, TC233L). Read only: the app never codes or flashes the transfer case, so there
  is no permanent xDrive off.

Research: ezl0l's G22 M440i tests (DSC_G20, SGBD index `0F2510`; gist linked on issue #28),
including a short closed-area drive where the LMV's front-axle torque request stayed at 0;
IterioDev confirmed it on a 2023 230i xDrive. G01 X3 M40i LCI 2022 (DSC_G30N `0F2850`, LMV
`0F29E0`): two closed-area drives with DB32 logged every 250 ms - write accepted with the engine
running, `2E DB E1 01` restores AWD at once, front torque −1.75 Nm after / 433 Nm before, RWD
persists after an engine start in the same ignition cycle. **Not established:** physical clutch
state, ABS / stability control in motion, other DSC variants, prolonged use. Use at your own risk.

### The exhaust flap by the steering wheel (experimental)

Setting *Steering wheel: hold Cancel* → *Exhaust flap* (ships **Off**, issue #342). Holding the cruise
control's **Cancel** key for 4 s (or 2 or 3 s: *Steering wheel: how long Cancel is held*) opens the flap; holding it again goes back to what was chosen before
(Close, OEM or Drive mode; OEM when it was open already). It is the same as pressing the tab's buttons, so
*Exhaust Flap* has to be **Armed** for the real valve and Stop all still wins. The keys are read the same way as
for xDrive (below), but with the ignition on at any speed, xDrive on or off: only reads go to the BDC, and the
flap's command is the app's usual one. The Exhaust Flap tab shows its state in the top left corner. A Cancel
hold while the cruise control runs also cancels the cruise control, as it always does.

### xDrive by the steering wheel (experimental)

Setting *Steering wheel: hold Cancel* → *xDrive* (ships **Off**; only with *xDrive (experimental)* on). Holding the
cruise control's **Cancel** key for 4 s while stationary switches xDrive off; holding it again
switches it back on (only where *xDrive on* is offered). It is the same request as the tab's
buttons - one hold stands for both presses - and the same gate, so nothing is sent while moving.
Code: `cancel_hold.js`.

- The head unit gets no event for the cruise keys. The BDC (`0x40`) reads them over LIN and
  reports them by `22`: `0xE4B4` `LENKRAD_MFL_TASTEN` on BDC_G05 (18 bytes; `STAT_FGR_OFF`, the
  Cancel key, is byte 6: `00` / `01`), `0xD081` `LENKRAD_MFL` on BDC_G11. `D081` is asked first,
  `E4B4` when it is refused. A G01 X3 M40i answered `22 D0 81` with `7F 22 31` and works on `E4B4`.
- Polled every 250 ms through the kit's `ReadOnlyDiag` (reads only), starting 3 s after the app is up,
  only while the setting and xDrive are on, the ignition is on and the car is stationary (the gate's
  speed check): nothing is read while driving or with the ignition off. A hold shorter than 4 s does nothing; LIM is not used
  (it switches the speed limiter on).
- *Learn*: hold Cancel ~3 s and release; the bytes that changed and went back become the key (for
  `D081`, where no field is documented as Cancel, or a wheel whose `E4B4` byte differs). Every change
  of the BDC's bytes is logged (`wheel E4B4 ...`).
- Works while the app runs, also hidden after it was opened once (the head unit starts it on opening).
- Seen working on one car (G01 X3 M40i, BDC answering `E4B4`); other BDC variants are untested.

## xDrive diagnostic logging

Lines prefixed `xdrive-diagnostic ` contain JSON for both DSC and VIP paths, including
unknown variants. They record identification, blocked/confirmation presses, each existing
write and session request, and the raw result (positive, negative, pending, unexpected,
no response or transport error). Exchange IDs pair requests and results; attempt IDs group
the two-press action. NRC names describe the response, not a diagnosis of its root cause.
In particular, `33` alone does not prove that the engine is running or establish the unlock
required by a particular ECU.

Snapshots include the app version, route/target, ECU indexes, available vehicle values,
the existing checks and recent read evidence with its age. Missing values are `null`;
the parking brake and per-signal freshness are explicitly unknown. The SDK does not
provide per-signal timestamps, so cached vehicle values must not be assumed fresh.
An accepted write is logged as `physicalEffect: "not_verified"`: neither DBE1 nor a
zero torque sample independently establishes the physical clutch state.

Successful polling replies are included for 60 seconds after the first confirmation
press; identification and failed exchanges are always recorded. Only the app's existing
polls are observed, while the tab is shown: logging adds no ECU requests, retries, security
unlock, reset or changes to the safety checks. It does not expose intermediate transport
frames consumed internally by `Diag.physical()`. Failed reads replace the last evidence
for that request with an explicit failure, not a cached successful value.

For an issue, share the `xdrive-diagnostic` lines from identification through the refusal
and subsequent normal reads, including `uds_request`/`uds_result` exchange IDs. These
records deliberately omit VIN, ECU serial numbers and arbitrary vehicle/config objects.
Review the rest of the app log for personal information before sharing it.

## Build and test

```sh
python3 kit/tools/build.py live_adjustments
node kit/tools/test_live_adjustments.js     # in-memory DMEs: off / MHD / BM3 / MG Flasher / wrong tune / untuned; in-memory DSC: xDrive
node kit/tools/test_engine_config.js        # the pages, what moves, names, the Data Log and its codes
node kit/tools/test_bm3_protocol.js         # BM3 protocol and ROM profiles
```

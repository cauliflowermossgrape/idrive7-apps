<!-- SPDX-License-Identifier: MIT -->
# Flex Fuel

Shows your fuel's ethanol content (E%) as the engine unit (DME) reports it, for cars with a flex fuel
kit that feeds the DME: **MHD**, **bootmod3** or any other. Its pages:

- **Ethanol:** E% big, on a 0-100 bar (E10, E30, E50, E85 marked), against your target, the fuel in
  the tank and the last 24 hours.
- **Fill-up:** how much E85 and how much pump fuel (93 octane, ...) to put in to reach your target
  blend with a full tank. It works from the E% measured now, the fuel in the tank (from the car, or
  set with +/- when the car doesn't send it) and your tank size, and accounts for the ethanol in your
  station's E85 (often 70-85 %) and in the pump fuel (E10). Also what E85 only or pump fuel only would
  give. **Litres or US gallons** (setting *Volume unit*).
- **Tank size: Auto or set by hand** (setting *Fuel tank size*). The car doesn't report its tank's
  size, so *Auto* learns it from the fuel level the car reports: after a fill-up (the level held 20 s,
  8 l or more above the level before), the tank holds at least that much. Fill up to full once with
  the ignition on and the app running (open it after filling up). A partial fill-up gives a size too
  small at first, and the next fuller one raises it; it never goes down. Until then, and in *Set by
  hand*, the size set in Settings is used (in your unit; BMW sizes marked). *Relearn* on the Fill-up
  page starts again.

- **Fill up:** a full tank (the default), **to an amount** in the tank (for example to 10 gal), or **adding an
  amount** (for example 8 gal). The button on the Fill-up page's right panel switches between them, − and +
  set the amount; the same choices are in Settings (*Fill up*, *Fill amount*, in the volume unit). The planner
  then works out the E85 and pump fuel for that amount, whatever the tank's size.
- **History:** E% over the last 1 to 365 days (setting), lowest and highest.
- **Source:** what the DME answered to each way of asking, with the raw bytes, and whether the DME
  lists PID 52 as supported (OBD `01 40`): that shows whether your tune switched the value on.
- **Find:** the places in bootmod3's memory that read like your flex gauge, live (experimental, see below).
- **Ready (Send Check):** one word, **READY** or **WAIT**, and the one reason holding the engine back from a
  hard pull right now (oil not hot long enough, blend still settling after a fill-up, heat-soaked intake air,
  the last pull's STOP, a low tyre). See below.
- **Pulls (Pull Guard):** a verdict after every full-throttle pull, **OK**, **WATCH** or **STOP**, with the
  reasons, tagged with the E% of the fuel in the tank. See below.
- **Stations (Station Truth):** how much ethanol each station's fuel really had, measured by the car at
  every fill-up, and whether the DME pulls timing on it. See below.

**Pull Guard.** With the Flex Fuel screen open, a pull starts when the engine makes full-load torque above
2000 rpm and ends when it lets off. Both come from the car's own engine torque and engine speed broadcasts
(FES `statusActualValueTorque2`, as Redline and Warm-Up read it); nothing is asked for that. The pedal broadcast
isn't used: its scaling is unknown (Live Data's guess reads 60-96 % at a light touch, which made Pull Guard start
and stop "pulls" at part throttle). The app learns the car's full-load torque at each engine speed (500 rpm
bands) from the torque it sends. A pull starts at 85 % of that (and at least 250 Nm), held 0.25 s; it ends when
torque stays under 60 % of the pull's own highest, or the revs under 1500, for 0.8 s, long enough to ride
through a shift's torque cut. As a pull starts, Flex Fuel drops its own queued E% reads, so the pull's first
readings aren't held up. During the pull the app reads the DME over the same read-only link, in turn, as fast
as it answers: boost and its target, lambda and its target, rail pressure and its target, knock retard, the
ignition angle of each cylinder, low pressure fuel, intake and charge air temperature. Pulls shorter than
1.5 s are dropped; only readings above 2500 rpm count. A single bad reading doesn't trip a check: each one
uses the 2nd or 3rd worst value.

| Check | WATCH from | STOP from |
|---|---|---|
| knock retard | 3° | 6° |
| one cylinder's timing below the others' median | 2.5° | 4.5° |
| lambda above (leaner than) its target | 0.04 | 0.07 |
| rail pressure under its target | 10 % | 20 % |
| low pressure fuel drop from the pull's start | 30 % | 45 % |
| boost over its target | 150 hPa | 250 hPa |
| intake air | 60 °C | 70 °C |

The page shows the last verdict big. The boost and lambda charts against target, and the earlier pulls,
show only when the car stands (the verdict alone while driving). There is no OK without knock retard,
lambda and rail pressure: when the engine unit doesn't send one of them, the pull shows NO VERDICT and which. The last 50 pulls are kept on the head
unit. Nothing is read while the screen is hidden, in Stop all or in the demo; setting *Pull Guard* turns
it off. The identifiers and scalings are the DME8FF ones Live Data uses (`4205`, `4AB0`, `5889`, `5816`,
`58EF`, `5837`, `554C`, `4A49`-`4A4F`, `58F3`, `580F`, `59D4`); they and the limits are **not checked on
a car yet**, and a tune can change what's normal. This is a warning light, not a datalog.

**Send Check.** For the track and the drag strip: engine protection, never a prompt (it has no countdown
and never asks for a pull). The checks, in this order; the first one that fails is the reason shown:

| Check | READY when | From |
|---|---|---|
| Oil hot | 90 °C or more, held 5 minutes | the car's oil temperature |
| Coolant warm | 80 °C or more | the car's coolant temperature |
| Blend settled | the last fill-up's fuel has reached the sensor (Station Truth no longer measuring) | Flex Fuel |
| Intake air cool | under 25 °C over the outside air and under 60 °C (15 °C over: a note) | the DME's intake air (580F) |
| Last pull clean | no STOP from Pull Guard in the last 24 hours (a WATCH: a note) | Pull Guard |
| Tyres at pressure | each tyre 90 % of the car's own target or more (under 95 %: a note) | the tyre pressure unit |
| E% on target | within 5 % of the Fill-up page's target (a note only: the tune adapts) | Flex Fuel |

A check without data (no tyre unit, no reading yet) is skipped; without the oil temperature there is no
verdict. Each pull Pull Guard records keeps the checks as they were when it began, and from 5 such pulls on
*What your pulls say* lists, for each check, how often pulls made while it failed went WATCH or STOP, against
the others: which checks matter on this car. While driving only the word and its reason show; the checks
and the lessons when the car stops. The intake air is one more short read of the DME with each E% reading,
while the screen shows (Pull Guard's setting turns it off too); the tyre pressures are read only then.

**Station Truth.** E85 at the pump can be anything from about E51 to E83, and the label rarely says. The car
can measure it: at a fill-up (the tank learner sees the fuel level rise 8 l or more) the tank held F litres
at E% b (the last reading before the fill) and holds T litres after it; once the new fuel reaches the sensor
it reads a. The fuel added then had

    (a × T − b × F) ÷ (T − F)   % ethanol

with a range from the fuel gauge (±2 l each side) and the sensor (±2 %). How to get one:

1. Open Flex Fuel before you fill up (or any time since the last fill-up): that is the reading before.
2. Fill up with one fuel, 15 l or more (smaller top-ups give a range too wide to say anything).
3. The station: where the car stood at the fill-up, from the car's own GPS (the navigation's
   positioning service). At a place you filled up before, the station is picked by itself. At a new
   place, pick the brand once on the Stations page (and what went in: E85, pump fuel or both); a second
   place of the same brand gets the next number (Shell 2). Without a GPS fix (an underground garage, or a
   car without the service) pick the station by hand; the last one picked is offered first.
4. Drive with Flex Fuel open: after 4 minutes of driving (the fuel line still holds the old fuel) and
   readings that agree within 1.5 % for 90 s, the result shows, e.g. **E64 ± 4 %, the E85 you added**.

*Your stations* lists each one with its fills averaged (weighted by how sure each was), the range seen,
and **timing**: Pull Guard's pulls on that station's fuel (between that fill-up and the next) against your
other pulls at a similar E% (within 8 %), as the DME's mean ignition angle above 2500 rpm, with the mean
knock retard. *Use* sets *Ethanol in the station's E85* (Fill-up page) to what that station really sold.
The list also says how far each station is from where the car is now (*here* within 150 m). A mixed fill
(E85 and pump fuel together) is kept but not measured: the two can't be told apart.

**GPS.** The fix comes from `de.bmw.infotainment.navigation.positioning.Positioning` (instance
`Main_Instance`): `currentLocation` (the navigation's map-matched position, WGS-84 degrees), and
`rawPositionData` (the receiver's own fix) when that is missing, invalid or more than 2 s old. The
interface and field names are the ones [bmw-hud-nav](https://github.com/bigfu-99/bmw-hud-nav) (MIT)
reads; their values' layout isn't documented, so the coordinates are looked for in any of the ways a
struct can nest them, and a fix marked invalid, no fix or 0,0 is dropped. It is declared optional: a car
whose firmware doesn't have it still installs the app, and the station is then picked by hand. Read every
5 s; a fill-up takes the last fix of the 10 minutes before it. **Not checked on a car yet**: the log says
`GPS: fix received` once one arrives, or `GPS not available: ...`. The positions stay on the head unit, in
`stations.json` with the fill-ups, rounded to about 10 cm; nothing is sent anywhere.
The fuel level is read only while Flex Fuel is on the screen: open it at the pump after filling, before you drive
off, or the fill-up gets the place where you opened it (none while driving).
The last 200 fill-ups are kept (`stations.json`). The fuel gauge and the sensor's lag are the weak points:
one fill-up says roughly, a few say well.

**Where E% comes from.** The kit's sensor feeds the DME, and the app asks the DME (address 0x12) in two
standard ways. They are the same for every tune: neither MHD nor bootmod3 documents a way of its own
to read E% (MHD's known requests are controls: `2F 01` map, `2F 02` flap, `2F 03` cooling).

| Source | Request | Reply |
|---|---|---|
| BMW identifier `550D` ("Prozent Alkohol im Kraftstoff") | `22 55 0D` | `62 55 0D xx`: xx × 100 / 255 % |
| OBD-II PID `52` (ethanol fuel %) | `01 52` | `41 52 xx`: xx × 100 / 255 % |

Which of them a tune fills isn't documented. *Auto* uses the first source that answers above 0 %; a source that doesn't answer is asked again
at once, and while the reading is 0 % every source is checked again every 30 s.
**On a bootmod3 car both answered 0 %** while the flex gauge showed E9-10. The app decodes `550D`
exactly as BMW defines it (one byte, × 100/255), so the DME itself says 0: the tune keeps the sensor's
reading in its own memory, which BM3's app logs (see *Finding E% in bootmod3's memory*).

**Tried and ruled out: the rev counter.** bootmod3 shows E% on the tachometer while the cruise control
button is held. Version 0.6 read the engine speed the car sends to the head unit at that moment, and found
it stays the real engine speed. bootmod3 moves only the needle the instrument cluster draws, and no other
engine-speed value reaches the head unit. So it can't be read that way.

**The bootmod3 memory reference** ([StepwiseCord804/Idrive_7_new_apps `docs/bm3-memory`](https://github.com/StepwiseCord804/Idrive_7_new_apps/tree/main/docs/bm3-memory)):
what bootmod3's CustomROM keeps where in the DME's memory, per build: the marker, the control block, the map
and burble fields (from `apps/live_adjustments/bm3_profiles.js`) and the ethanol candidates found with this
app, each marked confirmed, likely or candidate, with evidence (MIT). `bm3_blocks.js` here holds the same
control-block table.

**Finding E% in bootmod3's memory.** bootmod3 keeps E% in its own memory, at an address it doesn't publish.
Apps that switch bootmod3 maps (Live Adjustments, from *BM3 Live* by ezl0l) know where its **control block**
is for each bootmod3 build. They read bootmod3's marker (`0x807FFE50`) to learn the build, and the map
switch sits at the block's start + 6 (`apps/flex_fuel/bm3_blocks.js`, the bases of `apps/live_adjustments/bm3_profiles.js`). Flex
Fuel looks for E% in that block, **only reading**:

1. Set **Read E% from › By hand**, then set it to what your flex gauge shows **now**. If it already does,
   press − then +.
2. 15 s later the app reads bootmod3's marker and its block, 1 KB in reads of at most 64 bytes. Every place
   that reads like your gauge value, stored in any of the usual ways, is a candidate. The Source page shows
   how many.
3. **By itself:** while the app is open it re-reads the candidates every few seconds. After about a minute, if
   **exactly one** place moves like a sensor reading, staying within 2.5 % of your gauge value, the app takes
   it, switches to *Auto* and reads it from then on: no tap, no fill-up. Settings never move. If two or more
   places move, it waits. A fill-up's value, or your pick, decides.
   On the one car tried (2022 G20, build R4C9L8S02) it took `+0x096`: a whole-number E% that flips between 9
   and 10 while driving, as the car's flex reading (about E9-10) does. The owner rates it **high confidence**;
   it isn't yet confirmed through an E85 fill-up (a steady `+0x029` reading 10 is likely a setting).
4. **Or pick it yourself:** the **Find** page lists the candidates, likeliest first, with their value right now.
   They're re-read every few seconds while the app is open: a live value (a sensor's reading wobbles a
   little) is marked, settings never move, and one that strays far from your gauge value during that drive is
   dropped. Tap **Use** on the one that follows your flex gauge. The app switches to *Auto* and reads it from
   then on. Wrong? **Start again** there.
5. Or, after your **next fill-up**, set the new value from the gauge. Only places that followed the change are
   kept. When one place is left, after values at least 3 % apart, that's it: the app switches to *Auto* and
   reads that one address from then on (kept across restarts). **Start again** on the Source page forgets
   it all.

The read-only link allows only bootmod3's marker and the known control blocks
(`kit/readonly-diag.js` `opts.memory`): no other memory, no writes, no sessions. It can fail: the DME may
refuse memory reads from the head unit, your bootmod3 build may not be in the table, or E% may not be kept
in that block. The Source page says which.

**Or set the address yourself.** If bootmod3 gives you the address of its *Flex Ethanol %* channel, set it
in `apps/flex_fuel/bm3_ram.js` (`address: '0x…'`, `type: null`) and rebuild the app. The Source page
then shows every way its bytes could be a percentage; set `type` to the one that matches your gauge. Better
still, bootmod3 could write E% into the DME's standard ethanol value (`550D` / OBD-II PID 52): *Auto* reads
that with no change at all.

`copy` is a second address that holds the same value. Both are then read each time. If they differ by more than
3 %, or one holds no percentage, a bootmod3 update has moved them (or it's another build): the app shows **no** E%
rather than a wrong one, says so on the Ethanol, Source and Find pages, and doesn't take the DME's own 0 % for the
fuel either. **Find again** on the Find page then looks for the new place as above, from nothing. No address is
shipped, since it belongs to one bootmod3 build. On the 2022 G20 (R4C9L8S02) it is `0x60038096` with the copy at
`0x60038140`, both `u8`.

**Not possible: the sensor's own CAN frame.** The kit's ethanol analyser sends E% on CAN (ID `0x0EC`, or
`0x0ED`, byte 0 = %) to the DME. The head unit isn't on that bus: it gets only the signals BMW's gateway
passes on, and apps have no raw CAN access.

When every source answers 0 %, the Ethanol page asks whether your flex gauge shows more, and offers
**Set by hand**. **Read E% from › By hand** is the same choice in Settings. You then set E% to what
your gauge shows: with − and + on the page, or in Settings. The fill-up planner and the history use
it. Set it again after each fill-up, or let the planner's *Ends at* value be your new E% once the
fuel has mixed. The Source page keeps showing what the DME answers, in case a tune update starts
filling one of them.

**Safety.** It only reads. Requests go through the kit's `readonly-diag.js`, which refuses anything
but reading requests before they leave the head unit: no writes, no sessions, and memory reads (UDS `23`)
only inside bootmod3's marker and its known control blocks, at most 64 bytes at a time. It asks only
while its screen is shown, every 5 s by default, and stops at once on *Stop all*.
**Close the app while flashing the DME.** History is kept in the app's data folder only while the
app is open.

**Experimental:** finding E% in bootmod3's memory has been tried on one car (2022 G20, MG1CS201, bootmod3
build R4C9L8S02): the DME answered the memory reads, the build's block was found, and E% is at the block +
`0x096` (`0x60038096`, 1 byte, whole %) with high confidence. That is still to be confirmed through an E85
fill-up. The standard sources (`550D`, PID 52), *By hand* and the
fill-up planner don't depend on it.

**Licence:** MIT (`LICENSE`, Copyright (c) 2026 StepwiseCord804). Also maintained in
[StepwiseCord804/Idrive_7_new_apps](https://github.com/StepwiseCord804/Idrive_7_new_apps) (`apps/swc_flex`).

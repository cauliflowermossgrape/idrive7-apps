<!-- SPDX-License-Identifier: MIT -->
# Flex Fuel

Shows your fuel's ethanol content (E%) as the engine unit (DME) reports it, for cars with a flex fuel
kit that feeds the DME: **MHD**, **bootmod3** or any other. Four pages:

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
reading in its own memory, which BM3's app logs. That memory can't be read this way (reading only, no
memory access).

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

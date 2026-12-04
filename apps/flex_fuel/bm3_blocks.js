// SPDX-License-Identifier: MIT
/**
 * bm3_blocks.js - where bootmod3's CustomROM keeps its own control block in the DME's memory, per bootmod3 build
 * (the ROM token in its marker). MADE BY tools/bm3_table.js FROM docs/bm3-memory/bm3-memory.json: edit that.
 * The layouts are from "BM3 Live" by ezl0l (idrive7-apps PR #29) as kept in cauliflowermossgrape/idrive7-apps
 * apps/live_adjustments/bm3_profiles.js (MIT License, Copyright (c) 2026 cauliflowermossgrape): there the map switch
 * is at the block + 0x006. Protocol address metadata only; a listed build is not a compatibility certification.
 *
 *   MARKER   where bootmod3 keeps its marker ("BM3_" ... the ROM token), 255 bytes
 *   BLOCKS   [{ base, roms }]: a build's control block starts at base
 *   baseOf(rom) -> the block's base for a build (a token that starts with a listed ROM), or null
 */
const MARKER = 0x807FFE50;
const BLOCK_SIZE = 0x400;     // read to find the ethanol value in: the known controls sit in its first 0x120 bytes
const BLOCKS = [
    { base: 0xD001D000, roms: ["011000", "017000"] },
    { base: 0xD0016000, roms: ["020000", "020001"] },
    { base: 0xD001A000, roms: ["010000"] },
    { base: 0x60038000, roms: ["F4C900001", "F4C9G5700", "F4C9G5701", "F4C9G5702", "F4C9G5704", "F4C9G5900", "F4C9G5901", "F4C9G5902", "F4C9G5904", "F4C9G5F00", "F4C9G5F01", "F4C9G5F02", "F4C9G5F04", "F4C9G5H00", "F4C9G5H01", "F4C9G5H02", "F4C9G5H04", "F4C9L8A00", "F4C9L8A01", "F4C9L8A02", "F4C9L8A04", "F4C9L8C00", "F4C9L8C01", "F4C9L8C02", "F4C9L8C04", "F4C9L8E00", "F4C9L8E01", "F4C9L8E02", "F4C9L8E04", "F4C9L8G00", "F4C9L8G01", "F4C9L8G02", "F4C9L8G03", "F4C9L8G04", "F4C9L8G06", "F4C9L8J00", "F4C9L8J01", "F4C9L8J02", "F4C9L8J04", "F4C9L8N01", "F4C9L8N02", "F4C9L8N04", "F4C9L8R02", "F4C9L8R03", "F4C9L8R04", "F4C9L8R05", "R4C920000", "R4C920001", "R4C920002", "R4C9A0000", "R4C9F4K00", "R4C9F4K02", "R4C9F4N00", "R4C9F4N02", "R4C9F4P00", "R4C9F4P01", "R4C9F4P02", "R4C9F4P03", "R4C9H5K00", "R4C9H5K02", "R4C9H5N00", "R4C9H5N02", "R4C9H5P00", "R4C9H5P01", "R4C9H5P02", "R4C9H5P03", "R4C9H5S00", "R4C9H5S02", "R4C9H5V00", "R4C9H5V02", "R4C9H5W02", "R4C9H6K00", "R4C9H6K02", "R4C9H6N00", "R4C9H6N02", "R4C9H6P00", "R4C9H6P01", "R4C9H6P02", "R4C9H6P03", "R4C9H6S00", "R4C9H6S02", "R4C9H6V00", "R4C9H6V02", "R4C9H6W02", "R4C9J7100", "R4C9J7102", "R4C9J7500", "R4C9J7501", "R4C9J7502", "R4C9J7503", "R4C9J7504", "R4C9J7505", "R4C9J7900", "R4C9J7902", "R4C9J7A00", "R4C9J7A02", "R4C9J7N00", "R4C9J7N02", "R4C9J7P00", "R4C9J7P01", "R4C9J7P02", "R4C9J7P03", "R4C9J7S00", "R4C9J7S02", "R4C9J7V00", "R4C9J7V02", "R4C9J7W02", "R4C9L8100", "R4C9L8102", "R4C9L8500", "R4C9L8502", "R4C9L8700", "R4C9L8702", "R4C9L8N00", "R4C9L8N02", "R4C9L8P00", "R4C9L8P01", "R4C9L8P02", "R4C9L8P03", "R4C9L8P04", "R4C9L8P05", "R4C9L8S00", "R4C9L8S02", "R4C9L8V00", "R4C9L8V02", "R4C9L8W02"] },
    { base: 0x4005E000, roms: ["R0C9J9004", "R1C900000", "R1C900001", "R1C900002", "R1C9JD004"] },
    { base: 0x50038000, roms: ["F4C9G5705", "F4C9G5905", "F4C9G5F05", "F4C9G5H05", "F4C9L8A05", "F4C9L8C05", "F4C9L8E05", "F4C9L8G05", "F4C9L8J05", "F4C9L8N05", "F4C9L8R06", "F4C9L8R07", "F4C9L8Y04", "F4C9L8Y05"] },
];

function baseOf(rom) {
    const t = String(rom || '');
    const hit = BLOCKS.filter((b) => b.roms.some((r) => t.indexOf(r) === 0))[0];
    return hit ? hit.base : null;
}

module.exports = { MARKER, BLOCK_SIZE, BLOCKS, baseOf };

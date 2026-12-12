// SPDX-License-Identifier: MIT
/**
 * bm3_ram.js - where bootmod3 keeps the ethanol content in the DME's memory: its "bootmod3 Flex Ethanol %" RAM
 * channel (bootmod3's docs list it only as a RAM channel for datalogging, CustomROM; no standard identifier has
 * it). Flex Fuel reads it with one read-only memory read (UDS 23), and only that one: the app's read-only link
 * is made with this address and size and refuses any other.
 *
 * The address is bootmod3's, for your DME's software and your bootmod3 version: ask bootmod3 support for the
 * address of "bootmod3 Flex Ethanol %" (and how it is stored), set it here on GitHub (main branch), and update
 * Flex Fuel in the MGU Store. A bootmod3 update can move it: then set it again.
 *
 *   address  the channel's address, as hex text ('0x50001234'), or null: not read
 *   type     how it is stored, one of ethanol.js TYPES ('u8', 'u16_100', 'f32', ...), or null: not known yet.
 *            With null the app still reads it and its Source page shows every way the bytes could be a
 *            percentage: the one that matches your flex gauge is the type to set here.
 */
module.exports = {
    address: null,
    type: null,
};

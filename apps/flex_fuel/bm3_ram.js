// SPDX-License-Identifier: MIT
/**
 * bm3_ram.js - where bootmod3 keeps the ethanol content in the DME's memory: its "bootmod3 Flex Ethanol %" RAM
 * channel (bootmod3's docs list it only as a RAM channel for datalogging, CustomROM; no standard identifier has
 * it). Flex Fuel reads it with a read-only memory read (UDS 23) of this address (and its copy's): the app's
 * read-only link refuses any memory but these, bootmod3's marker and its control blocks.
 *
 * The address is bootmod3's, for your DME's software and your bootmod3 version: ask bootmod3 support for the
 * address of "bootmod3 Flex Ethanol %" (and how it is stored), set it here on GitHub (main branch), and update
 * Flex Fuel in the MGU Store. A bootmod3 update can move it: then set it again, or Find again on the Find page.
 *
 *   address  the channel's address, as hex text ('0x50001234'), or null: not read
 *   type     how it is stored, one of ethanol.js TYPES ('u8', 'u16_100', 'f32', ...), or null: not known yet.
 *            With null the app still reads it and its Source page shows every way the bytes could be a
 *            percentage: the one that matches your flex gauge is the type to set here.
 *   exact    true: only the type's own bytes are read
 *   copy     a second address that holds the same value, or left out. Read with every reading: when the two don't
 *            agree (a bootmod3 update moved them, another build), E% isn't believed and the app says so.
 */
// Shipped without one: the address belongs to one bootmod3 build, and the Find page looks for it on any known build.
// Seen on a 2022 G20 (MG1CS201, bootmod3 build R4C9L8S02, control block at 0x60038000):
//   address: '0x60038096', type: 'u8', exact: true, copy: '0x60038140'
module.exports = {
    address: null,
    type: null,
};

'use strict';
/**
 * ignored.js - faults BMW itself says to ignore (issue #362): its service bulletin SIB 07 02 18 (November and December
 * 2018, for the G05 and G15) lists them as "please ignore", and ISTA stopped showing them (from 4.15.2x or 4.16.1x). Seen on
 * a G20 too: CD990B and CD990E. Fault Scanner still shows them, marked. The bulletin's other codes need work on the car.
 */
const CODES = ['031E31', 'B7F8C5', 'B7F8FB', 'C9540C', 'CD9763', 'CD9767', 'CD990B', 'CD990E', 'D90D54', 'E10602', 'E12C4D'];
module.exports = (code) => CODES.indexOf(String(code).trim().toUpperCase().replace(/^0X/, '')) >= 0;

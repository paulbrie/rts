import assert from 'node:assert/strict';
import {networkModes,networkLabel} from '../web/src/network-library.js';
const names=networkModes.map(mode=>networkLabel({mode,generation:0}));
assert.equal(new Set(names).size,networkModes.length);
assert.equal(networkLabel({generation:0},'commander'),'Atlas G0');
assert.equal(networkLabel({mode:'tank',name:' ',version:2}),'Bison v2');
assert.equal(networkLabel({mode:'tank',name:'  Ranger ',version:3}),'Ranger v3');
console.log('Distinct defaults, legacy names and custom names passed.');

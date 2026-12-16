import assert from 'node:assert/strict';
import * as models from '../web/src/meshes.js';
import { UNIT_SHADER } from '../web/src/shaders.js';

// Forward-facing geometry. Helicopter widths include the main rotor.
for (const [name, length, width] of [
  ['Tank', 9.83, 3.66],
  ['SupportVehicle', 10.17, 2.44],
  ['AntiAir', 7.68, 3.71],
  ['Artillery', 9.73, 3.35],
  ['AttackHeli', null, 14.60],
  ['TransportHeli', null, 16.36],
  ['Infantry', null, null],
]) {
  const { vertices: v, indices } = models['build'+name+'Mesh']();
  assert(v.every(Number.isFinite) && indices.every(i => i < v.length/10), name);
  const min = [Infinity,Infinity,Infinity], max = min.map(x => -x);
  for (let i=0; i<v.length; i+=10) {
    assert(Math.abs(Math.hypot(v[i+3],v[i+4],v[i+5])-1)<1e-5, name+' normals');
    for (let j=0; j<3; j++) {
      min[j] = Math.min(min[j],v[i+j]);
      max[j] = Math.max(max[j],v[i+j]);
    }
  }
  if (length) assert(Math.abs(max[0]-min[0]-length)<.01, name+' length');
  if (width) assert(Math.abs(max[2]-min[2]-width)<.01, name+' width');
  if (name === 'Infantry') assert(Math.abs(max[1]-1.8)<.01, 'helmet height');
}
assert(!UNIT_SHADER.includes('undefined'));
console.log('All seven unit scale checks passed.');

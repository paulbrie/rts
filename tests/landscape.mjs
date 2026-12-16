import assert from 'node:assert/strict';
import {buildEnvironmentPropsMesh,buildInfantryMesh} from '../web/src/meshes.js';
import {treeStyle} from '../web/src/trees.js';
import {createTrails} from '../web/src/trails.js';
import {mat4Identity} from '../web/src/math.js';
const species=new Set();
for(let i=0;i<14;i++){
  const x=i*7,z=i*5;
  species.add(treeStyle(x,z).broad);
  const obs={count:1,data:[x,0,z,2.1,9.8,0,-1,1]};
  const tree=buildEnvironmentPropsMesh(()=>0,obs);
  assert.deepEqual(tree.vertices,buildEnvironmentPropsMesh(()=>0,obs).vertices);
  assert(tree.vertices.every(Number.isFinite));
  for(let k=0;k<tree.vertices.length;k+=10){
    assert(tree.vertices[k+1]<=9.81);
    assert(Math.hypot(tree.vertices[k]-x,tree.vertices[k+2]-z)<2.3);
  }
}
assert.equal(species.size,2);
const joints=new Set(buildInfantryMesh().vertices.filter((_,i)=>i%10===9).map(Math.floor));
for(let i=0;i<4;i++)for(let j=0;j<7;j++)assert(joints.has(8+i*8+j));
const trails=createTrails();
let strokes=0,puffs=0;
const ctx={save(){},restore(){},beginPath(){},moveTo(){},lineTo(){},stroke(){strokes++},
  createRadialGradient(){return {addColorStop(){}}},fillRect(){puffs++}};
const units=new Float32Array(16);
units[10]=16;
const matrix=mat4Identity();
matrix[0]=.05;
const draw=t=>trails.draw(ctx,{units},{renderUnitTotal:1,matchTime:t},matrix,800,600,false);
draw(0);units[0]=2;draw(.2);
assert.equal(strokes,1);assert.equal(puffs,1);
draw(4);
assert.equal(strokes,2);assert.equal(puffs,1);
draw(39);
assert.equal(strokes,2);
console.log('Vegetation, gait geometry, track fading and dust timing passed.');

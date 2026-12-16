import assert from 'node:assert/strict';
import {createCraters} from '../web/src/craters.js';
globalThis.GPUTextureUsage={TEXTURE_BINDING:4,COPY_DST:2};
let pixels,calls=0;
const layer=createCraters({
  createTexture:()=>({createView:()=>({})}),
  queue:{writeTexture({origin=[0,0]},data,{bytesPerRow,offset=0},[w,h]){
    assert.ok(origin[0]>=0&&origin[1]>=0&&origin[0]+w<=2048&&origin[1]+h<=2048);
    assert.ok(offset+(h-1)*bytesPerRow+w*4<=data.byteLength);
    pixels=data;
    calls++;
  }}
});
const hits=[0,0,0,6,499,0,499,7,-499,0,-499,5];
layer.update(hits);
const center=4*(1024*2048+1024);
assert.ok(pixels[center+3]>220);
assert.ok(pixels[center+44]>pixels[center]);
assert.ok(pixels[3]>0&&pixels.at(-1)>0);
layer.update(hits);
assert.equal(calls,3);
layer.update([...hits,3,0,1,5]);
assert.equal(calls,4);
assert.ok(pixels[center+3]>220);
layer.update([]);
assert.equal(pixels[center+3],0);
console.log('Crater floor, raised rim shading, overlap, map edges, incremental updates and reset passed.');

const {buildStaticWorldMesh}=await import('../web/src/meshes.js');
let depth=0;
const ground=buildStaticWorldMesh((x,z)=>10-depth*Math.max(0,1-(x*x+z*z)/36));
const buffer=ground.vertices.slice();
const centerIndex=10*(501*250+250);
let bytes=0;
depth=2;
ground.deform(0,0,8,(offset,row)=>{
  buffer.set(row,offset/4);
  bytes+=row.byteLength;
});
assert.equal(buffer[centerIndex+1],8);
assert.ok(buffer[centerIndex+13]<0);
assert.equal(buffer[centerIndex+101],10);
assert.ok(bytes>0 && bytes<buffer.byteLength/100);
depth=0;
ground.deform(0,0,500);
assert.equal(ground.vertices[centerIndex+1],10);
assert.equal(ground.vertices[centerIndex+13],0);
console.log('Terrain vertex depth, slope normals, partial GPU upload and reset passed.');

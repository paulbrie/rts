import {MAP_SIZE,MAP_HALF} from './battlefield.js';
// One persistent ground layer. Update just the affected texels on each hit.
const size=2048;
const scale=size/MAP_SIZE;
export function createCraters(device){
  const texture=device.createTexture({size:[size,size],format:'rgba8unorm',
    usage:GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_DST});
  const pixels=new Uint8Array(size*size*4);
  let cursor=0;
  function clear(){
    if(!cursor)return;
    cursor=0;
    pixels.fill(0);
    device.queue.writeTexture({texture},pixels,{bytesPerRow:size*4},[size,size]);
  }
  function update(hits){
    if(hits.length<cursor)clear();
    for(;cursor<hits.length;cursor+=4){
      const cx=(hits[cursor]+MAP_HALF)*scale,cy=(hits[cursor+2]+MAP_HALF)*scale,r=hits[cursor+3]*scale;
      const x0=Math.max(0,Math.floor(cx-2*r)),y0=Math.max(0,Math.floor(cy-2*r));
      const x1=Math.min(size,Math.ceil(cx+2*r)),y1=Math.min(size,Math.ceil(cy+2*r));
      if(x0>=x1||y0>=y1)continue;
      for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
        const dx=(x+.5-cx)/r,dy=(y+.5-cy)/r;
        const angle=Math.atan2(dy,dx);
        const hash=Math.sin(x*12.99+y*78.23+cursor)*43758.54;
        const grain=hash-Math.floor(hash);
        const d=Math.hypot(dx,dy)*(1+.07*Math.sin(7*angle+cx)+.05*Math.sin(13*angle+cy))+.08*grain;
        // Charred floor, shadowed inner slope, sunlit broken lip and scattered earth.
        const rim=Math.exp(-((d-.87)**2)/.024);
        const light=(dx-dy)*.35;
        const tone=7+16*grain+rim*(122+87*light)+Math.min(1,d*d)*23;
        const alpha=Math.min(.98,Math.max(0,(1.63-d)*(.72+grain*.56)+rim*.52));
        const i=4*(y*size+x);
        if(d>.75 && alpha*255<pixels[i+3])continue;
        pixels[i]=tone;
        pixels[i+1]=tone*.79;
        pixels[i+2]=tone*.58;
        pixels[i+3]=alpha*255;
      }
      device.queue.writeTexture({texture,origin:[x0,y0]},pixels,
        {offset:4*(y0*size+x0),bytesPerRow:size*4},[x1-x0,y1-y0]);
    }
  }
  return {view:texture.createView(),update,clear};
}

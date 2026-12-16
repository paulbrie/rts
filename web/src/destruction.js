// World-space instances shared by the GPU and tactical renderers. The visible
// wreck and ground impact buffers carry simulation time, including after a fog change.
import {UNIT_STRIDE_FLOATS} from './wasm-bridge.js';

export const BLAST_STRIDE=12;
const FIRE=0, DUST=1, SPARK=2, SHARD=3, BLOOM=4, SOIL=5;
// Radius scale, delayed flare time and height bias by unit kind.
const profiles=[
  [1.22,.48,1.1], [1.03,.24,.8], [1.32,.33,.7], [.35,0,0],
  [.93,.72,1.2], [.98,.31,1.4], [1.18,.58,1.65], [.91,.38,.88],
];
const fract=x=>x-Math.floor(x);
const noise=x=>fract(Math.sin(x*91.175)*41729.37);

export function createDestruction(){
  const data=new Float32Array(2048*BLAST_STRIDE);
  const lights=new Float32Array(16);
  let count=0;
  function emit(type,x,y,z,r,alpha,heat,phase,dx=0,dy=0,dz=0){
    if(alpha<=0 || count>=data.length/BLAST_STRIDE)return;
    let i=count++*BLAST_STRIDE;
    data[i++]=x; data[i++]=y; data[i++]=z; data[i++]=r;
    data[i++]=dx; data[i++]=dy; data[i++]=dz; data[i++]=type;
    data[i++]=alpha; data[i++]=heat; data[i++]=phase; data[i]=0;
  }
  function light(x,y,z,power){
    let i=0;
    for(let j=4;j<16;j+=4)if(lights[j+3]<lights[i+3])i=j;
    if(power<=lights[i+3])return;
    lights[i]=x; lights[i+1]=y; lights[i+2]=z; lights[i+3]=power;
  }
  function burst(x,y,z,t,kind,seed,air){
    if(t<0 || t>4.5)return;
    const [scale,delay,rise]=profiles[kind];
    const s=air?scale*.76:scale;
    const infantry=kind===3;
    const pulse=t-delay;
    const flash=Math.exp(-6*t)+(pulse>0 && !infantry ? .62*Math.exp(-5*pulse):0);
    light(x,y+2*s,z,s*s*(flash+.13*Math.exp(-t)*(1+.22*Math.sin(t*23))));
    // Broad, low dust front moving faster than the rising fire.
    if(!air && t<1.65){
      const front=s*(1.5+17*(1-Math.exp(-2.6*t)));
      for(let j=0;j<22;j++){
        const a=seed+j*Math.PI/11,f=noise(seed+j);
        const d=front*(.90+.16*f);
        emit(DUST,x+d*Math.cos(a),y+s*(.8+f),z+d*Math.sin(a),
          s*(1.1+3*t+f*2),.64*(1-t/1.65),f,a+t);
      }
    }
    if(!infantry){
      // Staggered pockets of hot gas, followed by a narrower secondary column.
      for(let j=0;j<16;j++){
        const secondary=j>=10;
        const u=(secondary?pulse:t)-(j%10)*.032;
        const f=noise(seed+j*3),life=1.5+f*1.6;
        if(u<0 || u>life)continue;
        const a=seed+j*2.4+u*.65;
        const d=s*(secondary?2:5)*(.38+f)*(1-Math.exp(-4*u));
        const heat=Math.max(0,1-u/(.64+.58*f));
        const r=s*(1.3+3.2*(1-Math.exp(-6*u))+u*1.45);
        emit(FIRE,x+Math.cos(a)*d+u*1.4,y+s*(1.6+u*(3+rise*(secondary?6:2)+f*3)),
          z+Math.sin(a)*d+u*.45,r,.94*(1-(u/life)**2),heat,a);
      }
    }
    if(flash>.008)emit(BLOOM,x,y+2*s,z,s*(11+10*Math.sqrt(t)),Math.min(.96,flash),1,seed);
    // Each fragment follows its own arc. The previous position forms a tapered trail.
    const pieces=infantry?9:42;
    for(let j=0;j<pieces;j++){
      const f=noise(seed+j*7),g=noise(seed+j*2+7);
      const u=t-(j%4===1?delay:0)-.12*g;
      if(u<0)continue;
      const shard=!infantry && j%5===0;
      const speed=(shard?7:14)*(1+g)*s;
      const a=seed+j*2.4;
      const vy=(4+14*f)*s;
      const h=1.4*s+vy*u-6*u*u;
      if(h<=0)continue;
      const vx=Math.cos(a)*speed,vz=Math.sin(a)*speed;
      const px=x+vx*u,py=y+h,pz=z+vz*u;
      if(shard){
        const spin=a+u*(5+7*g);
        emit(SHARD,px,py,pz,s*(.48+g*.7),Math.min(1,h),Math.exp(-2*u),spin,
          Math.cos(spin),Math.sin(spin),Math.cos(spin*1.7));
      }else{
        const tail=Math.min(u,.04+.09*g);
        emit(SPARK,px,py,pz,s*(.06+.09*f),Math.max(0,1-u/1.65),f,a,
          -vx*tail,tail*(12*u-vy-6*tail),-vz*tail);
      }
    }
  }
  // Ground strikes build a broad skirt, then dark fans of earth around a hot core.
  function impact(x,y,z,r,t){
    if(t<0 || t>=4)return;
    const seed=fract(x*.127+z*.455)*6.28;
    const s=r/8, lift=1-Math.exp(-4*t);
    const flash=Math.exp(-7*t);
    light(x,y+4,z,s*(3.7*flash+.62*Math.exp(-2.4*t)));
    if(t<2.6){
      const front=r*(.4+3.2*(1-Math.exp(-3.5*t)));
      for(let j=0;j<32;j++){
        const a=seed+j*Math.PI/16,f=noise(seed+j);
        const d=front*(.93+.14*f);
        emit(DUST,x+d*Math.cos(a),y+1.1+f*1.5,z+d*Math.sin(a),
          s*(2.3+f*2+t*3.7),.84*(1-t/2.6)**2,f,a+t);
      }
    }
    // Ejecta break into irregular fragments and lofted streaks of dust.
    for(let j=0;j<16;j++){
      const f=noise(seed+j*7),g=noise(seed+j*13);
      const a=seed+j*2.4,dx=Math.cos(a),dz=Math.sin(a);
      const u=t-.13*g;
      if(u<=0)continue;
      const h=s*(u*(19+18*f)-11*u*u),d=s*u*(7+12*g);
      if(h>0)emit(SHARD,x+d*dx,y+h,z+d*dz,.34+.49*f,Math.min(1,h),0,a+u*9,
        Math.cos(a+u*8),Math.sin(a+u*8),dz);
      if(u>2.4)continue;
      for(let k=1;k<=4;k++){
        const q=k*.25, reach=s*q*(1-Math.exp(-2.6*u));
        emit(SOIL,x+dx*reach*(7+9*g)+u,y+reach*(9+16*f)+2*u,z+dz*reach*(7+9*g),
          s*(4.2-2.6*q+2*u),.87*(1-u/2.4),f,a+q+u*.6);
      }
    }
    for(let j=0;j<12;j++){
      const f=noise(seed+j*3),a=seed+2.4*j+.52*t;
      const u=t-j*.022;
      if(u<0 || u>2.6)continue;
      const d=r*lift*(.32+.61*f);
      emit(FIRE,x+Math.cos(a)*d+u,y+1.5+s*(lift*6+u*(4+5*f)),z+Math.sin(a)*d,
        s*(2+5.5*lift+u),.97*(1-(u/2.6)**2),Math.max(0,1-u/(.55+.58*f)),a);
    }
    if(t<.76){
      emit(BLOOM,x,y+3+lift*4,z,r*(2.5+lift),.99*Math.exp(-3.7*t),1,seed);
      for(let j=0;j<30;j++){
        const a=j*2.4+seed,f=noise(seed+3*j),u=t+.015;
        const speed=s*(16+24*f),vx=speed*Math.cos(a),vz=speed*Math.sin(a);
        const vy=s*(9+22*noise(j+seed));
        const tail=Math.min(.12,u);
        emit(SPARK,x+vx*u,y+2+vy*u-8*u*u,z+vz*u,.14+.1*f,1-t/.76,f,a,
          -vx*tail,tail*(16*u-vy-8*tail),-vz*tail);
      }
    }
  }
  function update(wrecks,impacts){
    count=0;
    lights.fill(0);
    for(let i=0;i<wrecks.length;i+=UNIT_STRIDE_FLOATS){
      const kind=wrecks[i+8],age=wrecks[i+11],x=wrecks[i],z=wrecks[i+2];
      const air=kind===1||kind===2;
      const t=air?wrecks[i+6]:age;
      if(t>4.5 || age<0)continue;
      const seed=fract(x*.17+z*.41+kind*.23)*6.28;
      const ground=wrecks[i+13];
      if(air && age-t>.35 && age<3.5){
        const origin=ground+4.905*(age-t)**2;
        burst(x,origin,z,age,kind,seed,true);
      }
      burst(x,ground,z,t,kind,seed+1,false);
    }
    for(let i=0;impacts && i<impacts.length && count<data.length/BLAST_STRIDE;i+=5)
      impact(impacts[i],impacts[i+1],impacts[i+2],impacts[i+3],impacts[i+4]);
    return count;
  }
  return {data,lights,update};
}

// Bake the turbulent edges once, then reuse each heat level across all blasts.
const flameFrames=[];
function flameFrame(heat){
  const level=Math.round(heat*15);
  if(flameFrames[level])return flameFrames[level];
  const sprite=document.createElement('canvas');
  const size=96;
  sprite.width=sprite.height=size;
  const ctx=sprite.getContext('2d'),pixels=ctx.createImageData(size,size);
  const mix=(a,b,t)=>a+(b-a)*t;
  const lattice=(x,y)=>{
    const ix=Math.floor(x),iy=Math.floor(y);
    const smooth=t=>t*t*(3-2*t);
    const u=smooth(x-ix),v=smooth(y-iy);
    const k=ix+iy*137;
    return mix(mix(noise(k),noise(k+1),u),mix(noise(k+137),noise(k+138),u),v);
  };
  const palette=[[38,33,34],[85,47,32],[197,48,8],[255,107,10],[255,189,39],[255,248,174]];
  for(let j=0;j<size;j++)for(let i=0;i<size;i++){
    const x=i*2/size-1,y=j*2/size-1;
    const n=.46*lattice(x*4,y*4)+.3*lattice(x*9,y*9)+.17*lattice(x*19,y*19)+.07*lattice(x*37,y*37);
    const d=Math.hypot(x,y);
    const k=Math.max(0,Math.min(4.999,5*(level/13+(n-.5)*1.38-.62*d)));
    const l=Math.floor(k),o=(j*size+i)*4;
    for(let c=0;c<3;c++)pixels.data[o+c]=mix(palette[l][c],palette[l+1][c],k-l)+24*(n-.5);
    pixels.data[o+3]=255*Math.min((1-d)*5,(.93-d+(n-.5)*.92)*2.5);
  }
  ctx.putImageData(pixels,0,0);
  flameFrames[level]=sprite;
  return sprite;
}

// The fallback projects the same positions and trails as the WebGPU pass.
export function drawDestruction(ctx,blast,wrecks,project,dpr,impacts){
  const count=blast.update(wrecks,impacts),a=blast.data;
  if(!count)return;
  ctx.save();
  for(let i=0;i<count*BLAST_STRIDE;i+=BLAST_STRIDE){
    const x=a[i],y=a[i+1],z=a[i+2],r=a[i+3],kind=a[i+7],heat=a[i+9];
    const p=project(x,y,z);
    if(!p||p.z<0||p.z>1)continue;
    ctx.globalAlpha=a[i+8];
    if(kind===SPARK || kind===SHARD){
      const q=project(x+a[i+4],y+a[i+5],z+a[i+6]);
      if(!q)continue;
      if(kind===SPARK){
        const g=ctx.createLinearGradient(p.x,p.y,q.x,q.y);
        g.addColorStop(0,'#fff9cb');g.addColorStop(.36,'#ffae36');g.addColorStop(1,'#ee4a0000');
        ctx.strokeStyle=g;
        ctx.lineWidth=.95*dpr;
        ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(q.x,q.y);ctx.stroke();
      }else{
        ctx.save();
        ctx.translate(p.x,p.y);ctx.rotate(Math.atan2(q.y-p.y,q.x-p.x));
        const l=Math.max(dpr,r*Math.hypot(q.y-p.y,q.x-p.x));
        ctx.fillStyle=heat>.48?'#b3521c':'#261d1a';
        ctx.fillRect(-l,-l*.34,2*l,.68*l);
        ctx.restore();
      }
      continue;
    }
    const edge=project(x+r,y,z),side=project(x,y,z+r);
    if(!edge||!side)continue;
    const size=Math.max(1,Math.hypot(edge.x-p.x,edge.y-p.y),Math.hypot(side.x-p.x,side.y-p.y));
    ctx.save();
    ctx.translate(p.x,p.y);
    if(kind===FIRE||kind===SOIL){
      ctx.rotate(a[i+10]);
      ctx.drawImage(flameFrame(kind===SOIL ? .04 : heat),-size,-size,2*size,2*size);
      ctx.restore();
      continue;
    }
    if(kind===DUST)ctx.scale(1,.55);
    const g=ctx.createRadialGradient(0,0,0,0,0,size);
    if(kind===BLOOM){
      ctx.globalCompositeOperation='lighter';
      g.addColorStop(0,'#fff6c8');g.addColorStop(.42,'#ff80004d');g.addColorStop(1,'#ff500000');
    }else{
      g.addColorStop(0,'#b49774');g.addColorStop(1,'#a3836000');
    }
    ctx.fillStyle=g;
    ctx.fillRect(-size,-size,2*size,2*size);
    ctx.restore();
  }
  ctx.restore();
}

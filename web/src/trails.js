import {fogCell} from './battlefield.js';
import {projectToScreen} from './math.js';
import {onPavement} from './city.js';

// Sample by distance, in world coordinates, so pausing and camera motion
// cannot create new tracks. Only currently rendered units contribute.
export function createTrails() {
  let last=new Map(), marks=[], clock=-1;
  function reset(){last.clear(); marks=[]; clock=-1}
  function update(views,hud){
    const now=hud.matchTime;
    if(now<clock)reset();
    if(now===clock)return;
    clock=now;
    const next=new Map(), u=views.units;
    for(let i=0;i<hud.renderUnitTotal*16;i+=16){
      const kind=u[i+8];
      if(kind===1 || kind===2 || kind===3)continue;
      const id=u[i+12],x=u[i],z=u[i+2],y=u[i+13],prev=last.get(id);
      next.set(id,{x,y,z,kind,t:now});
      if(!prev || prev.kind!==kind || !(u[i+10]&16))continue;
      const dx=x-prev.x,dz=z-prev.z,d=Math.hypot(dx,dz);
      if(d<1.35){next.set(id,prev);continue}
      if(d>10 || now-prev.t>3)continue;
      const speed=d/Math.max(now-prev.t,.01);
      const road=onPavement(x,z);
      const width=kind===0?1.45:kind===4?1.0:1.18;
      const rear=kind===4?4.8:3.4;
      const tx=dx/d,tz=dz/d;
      marks.push({x:x-tx*rear,y,z:z-tz*rear,d,tx,tz,width,road,t:now,
        dust:Math.min(1,speed/7)*(road?.13:1),truck:kind===4||kind===7});
    }
    last=next;
    while(marks.length && now-marks[0].t>38)marks.shift();
    if(marks.length>3600)marks.splice(0,marks.length-3600);
  }
  function draw(ctx,views,hud,matrix,w,h,fog,fallback=false){
    update(views,hud);
    const project=(x,y,z)=>projectToScreen(matrix,x,y,z,w,h);
    ctx.save();
    ctx.lineCap='round';
    for(const m of marks){
      const age=clock-m.t;
      const {x,y,z,d,tx,tz,width}=m;
      const cell=fogCell(x,z);
      if(fog && !(views.fog[cell]>=200))continue;
      const p=project(x,y,z);
      if(!p || p.z<0 || p.z>1 || p.x< -64 || p.x>w+64 || p.y< -64 || p.y>h+64)continue;
      const edge=project(x+tz*width,y,z-tx*width);
      if(!edge)continue;
      const ox=edge.x-p.x,oy=edge.y-p.y;
      const scale=Math.hypot(ox,oy)/width;
      const q=project(x-d*tx,y,z-d*tz);
      if(!q)continue;
      ctx.strokeStyle=fallback?'#a69576':m.road?'#111824':'#302316';
      ctx.globalAlpha=(1-age/38)*(m.road?.18:.4);
      ctx.lineWidth=Math.max(fallback?1:.65,scale*(m.truck?.27:.53));
      ctx.beginPath();
      for(const sign of [-1,1]){
        ctx.moveTo(p.x+sign*ox,p.y+sign*oy);
        ctx.lineTo(q.x+sign*ox,q.y+sign*oy);
      }
      ctx.stroke();
      if(age>=2.6 || !m.dust)continue;
      const puff=project(x+age*.55,y+.5+age*.9,z+age*Math.sin(m.t*3)*.72);
      if(!puff)continue;
      const r=Math.max(2,scale*(1.75+age*2.4));
      const g=ctx.createRadialGradient(puff.x,puff.y,0,puff.x,puff.y,r);
      g.addColorStop(0,'#dfc598');g.addColorStop(.55,'#c2aa8088');g.addColorStop(1,'#ab946c00');
      ctx.globalAlpha=.44*m.dust*(1-age/2.6);
      ctx.fillStyle=g;ctx.fillRect(puff.x-r,puff.y-r,r*2,r*2);
    }
    ctx.restore();
  }
  return {draw,reset};
}

import {UNIT_STRIDE_FLOATS} from './wasm-bridge.js';
import {projectToScreen} from './math.js';

export function drawBattleEffects(ctx,views,matrix,height,w,h,total,allRoutes) {
  const project=(x,y,z)=>{
    const p=projectToScreen(matrix,x,y,z,w,h);
    return p && p.z>=0 && p.z<=1 ? p : null;
  };
  ctx.save();
  ctx.fillStyle='rgba(26,112,53,.17)';
  ctx.strokeStyle='rgba(148,224,135,.65)';
  ctx.setLineDash([4,5]);
  const forest=views.forests;
  for(let i=0;i<forest.length;i+=3){
    ctx.beginPath();
    let full=true;
    for(let j=0;j<=64;j++){
      const a=j*Math.PI/32;
      const x=forest[i]+forest[i+2]*Math.cos(a),z=forest[i+1]+forest[i+2]*Math.sin(a);
      const p=project(x,height(x,z)+.18,z);
      if(p)ctx.lineTo(p.x,p.y);
      else full=false;
    }
    if(full)ctx.fill();
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.globalAlpha=1;
  const lines=views.routes;
  const teams=new Map();
  if(allRoutes && lines.length){
    for(let j=0;j<total*UNIT_STRIDE_FLOATS;j+=UNIT_STRIDE_FLOATS)
      teams.set(views.units[j+12],views.units[j+9]);
  }
  for(let i=0;i<lines.length;i+=lines[i]){
    const end=i+lines[i], points=[], arrows=[];
    const red=teams.get(lines[i+1])===1;
    const color=red?'#ff948a':allRoutes?'#73d6ff':'#64f4df';
    let prev=project(lines[i+2],lines[i+3]+0.6,lines[i+4]);
    ctx.beginPath();
    for(let k=i+5;k<end;k+=2){
      const x=lines[k],z=lines[k+1];
      const p=project(x,height(x,z)+0.55,z);
      if(prev && p){
        ctx.moveTo(prev.x,prev.y);
        ctx.lineTo(p.x,p.y);
        const dx=p.x-prev.x,dz=p.y-prev.y,len=Math.hypot(dx,dz);
        if(allRoutes && len>18){
          for(let d=Math.min(35,len/2);d<len-6;d+=96)
            arrows.push([prev.x+d*dx/len,prev.y+d*dz/len,Math.atan2(dz,dx)]);
        }
      }
      if(p)points.push([p,k+2===end]);
      prev=p;
    }
    ctx.setLineDash([7,5]);
    ctx.lineWidth=3.5;ctx.strokeStyle='#06101dbd';ctx.stroke();
    ctx.lineWidth=allRoutes?1.25:1.6;ctx.strokeStyle=color;ctx.stroke();
    ctx.setLineDash([]);
    for(const [x,y,angle] of arrows){
      ctx.save();
      ctx.translate(x,y);
      ctx.rotate(angle);
      ctx.beginPath();
      ctx.moveTo(5,0);ctx.lineTo(-4,4);ctx.lineTo(-2,0);ctx.lineTo(-4,-4);ctx.closePath();
      ctx.strokeStyle='#08121f';ctx.stroke();
      ctx.fillStyle=color;ctx.fill();
      ctx.restore();
    }
    for(const [p,final] of points){
      if(allRoutes&&!final)continue;
      ctx.beginPath();ctx.arc(p.x,p.y,final?6:2.6,0,Math.PI*2);
      ctx.fillStyle=final?'#0a2630ba':'#b1fff4';ctx.fill();
      ctx.strokeStyle=final?color:'#10413f';ctx.stroke();
      if(final){ctx.fillStyle=color;ctx.fillRect(p.x-1.5,p.y-1.5,3,3)}
    }
  }
  ctx.restore();
}

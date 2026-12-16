import {MAP_HALF} from './battlefield.js';
import {projectToScreen} from './math.js';

const samples=Array.from({length:181},(_,i)=>[Math.cos(i*Math.PI/90),Math.sin(i*Math.PI/90)]);
export function unitRanges(sim,kind){
  return [
    {name:'Sight',radius:sim.exports.sim_sight_radius(kind),color:'#62e4ff',dash:[]},
    {name:'Max fire',radius:sim.exports.sim_fire_radius(kind),color:'#ffbf59',dash:[8,5]},
  ];
}

// Both renderers use the same terrain projection. Break the path at the
// map edge or near plane so it never draws a chord across the screen.
export function drawRanges(ctx,sim,kind,x,z,vp,w,h){
  ctx.save();
  for(const {radius,color,dash} of unitRanges(sim,kind)){
    if(radius<=0)continue;
    ctx.beginPath();
    let pen=false;
    for(const [dx,dz] of samples){
      const a=x+radius*dx,b=z+radius*dz;
      if(Math.abs(a)>MAP_HALF||Math.abs(b)>MAP_HALF){pen=false;continue;}
      const p=projectToScreen(vp,a,sim.terrainHeight(a,b)+.25,b,w,h);
      if(!p||p.z<0||p.z>1){pen=false;continue;}
      if(pen)ctx.lineTo(p.x,p.y);
      else ctx.moveTo(p.x,p.y);
      pen=true;
    }
    ctx.setLineDash(dash);
    ctx.strokeStyle='#031321af';ctx.lineWidth=3.5;ctx.stroke();
    ctx.strokeStyle=color;ctx.lineWidth=1.7;ctx.stroke();
  }
  ctx.restore();
}

export function rangeLegend(sim,kind){
  const key=document.createElement('div');
  key.className='range-key';
  key.title='Maximum radii across target types. The fog shows actual visibility after terrain and cover.';
  for(const {name,radius,color,dash} of unitRanges(sim,kind)){
    const label=document.createElement('span');
    label.style.color=color;
    label.textContent=radius?(dash.length?'╌ ':'━ ')+name+' '+Number(radius.toFixed(1))+' m':'Unarmed';
    key.append(label);
  }
  return key;
}

import {unitStatus} from './unit-status.js';

const kinds=['Tank','Attack heli','Transport heli'];
const compass=['N','NE','E','SE','S','SW','W','NW'];
const degrees=yaw=>((yaw*180/Math.PI+90)%360+360)%360;
const bearing=yaw=>String(Math.round(degrees(yaw))%360).padStart(3,'0')+'°';
function text(node,value){
  if(node.textContent!==value)node.textContent=value;
}

function drawCompass(canvas,yaw){
  const ctx=canvas.getContext('2d'),d=degrees(yaw);
  ctx.setTransform(2,0,0,2,0,0);
  ctx.clearRect(0,0,360,52);
  ctx.textAlign='center';
  ctx.font='bold 11px monospace';
  for(let i=Math.ceil((d-55)/5)*5;i<=d+55;i+=5){
    const x=180+(i-d)*3.25;
    ctx.fillStyle=i%45?'#c1d3da':'#fff';
    ctx.fillRect(x,25,1,i%15?4:9);
    if(i%15===0)ctx.fillText(i%45?String((i+360)%360):compass[((i+360)%360)/45],x,19);
  }
  ctx.fillStyle='#ffce70';
  ctx.beginPath();ctx.moveTo(175,39);ctx.lineTo(180,31);ctx.lineTo(185,39);ctx.fill();
}

export function createVehicleHud(root,sim){
  const $=sel=>root.querySelector(sel);
  const heading=$('canvas'), readout=$('.bearing'), movement=$('.motion'), status=$('.condition');
  const hp=$('.vitality'), stores=$('.stores'), title=$('strong');
  let meters=[];
  function meter(parent,label,color){
    const line=document.createElement('div');
    line.className='vehicle-meter';
    const name=document.createElement('span'),value=document.createElement('b'),fill=document.createElement('i');
    name.textContent=label;
    line.append(name,value,fill);
    parent.append(line);
    return (amount,max)=>{
      text(value,amount+' / '+max);
      const pct=Math.max(0,Math.min(1,amount/Math.max(max,1)));
      fill.style.setProperty('--percent',100*pct+'%');
      fill.style.setProperty('--color',pct<.2 && label!=='Squads'?'#ff785e':color);
    };
  }
  function enter({id,kind,faction}){
    root.style.setProperty('--side',faction?'#ff9991':'#8cdaff');
    text(title,(faction?'Red':'Blue')+' · '+kinds[kind]+' #'+id);
    hp.replaceChildren();
    stores.replaceChildren();
    meters=[meter(hp,'HP','#65ebae'),meter(stores,['Impact','Volley','Ammo'][kind],'#ffd477')];
    if(kind===2)meters.push(meter(stores,'Squads','#8cdaff'));
    else meters.push(meter(stores,'Pulse','#61dbff'));
    if(kind===1)meters.push(meter(stores,'Missiles','#c9a4ff'));
  }
  function update({offset:o,kind,id,yaw},views,hud){
    const u=views.units,cfg=sim.preset.data[kind];
    drawCompass(heading,yaw);
    text(readout,bearing(yaw));
    text(movement,Math.round(views.unitSpeeds[id])+' km/h'+(kind?'   ·   '+Math.round(u[o+1]-u[o+13])+' m AGL':''));
    text(status,(hud.paused?'Paused':unitStatus(u[o+10]))+'  ·  '+hud.simSpeed+'×');
    meters[0](Math.ceil(views.unitHp[id]),cfg.hp);
    meters[1](Math.floor(views.unitAmmo[id]),cfg.ammo);
    if(kind===2)meters[2](u[o+11],sim.preset.data[7].cargo);
    else meters[2](Math.floor(views.extraAmmo[id*2]),cfg.pulseAmmo);
    if(kind===1)meters[3](Math.floor(views.extraAmmo[id*2+1]),cfg.echoAmmo);
  }
  return {enter,update};
}

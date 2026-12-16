import {networkLabel} from './network-library.js';
import {ZONE_NAMES as zones} from './battlefield.js';
function deployedCommander(sim,side,seat){
  const team=sim.matchup?.[side];
  return seat?team?.partners?.[seat-1]:team?.commander;
}
const units=['Tank','Attack heli','Transport','Infantry','Support','Mobile AA','Artillery','Stryker'];
const modes=['Manual','Scripted','Network'];

export function readZoneCounts(sim){
  const ex=sim.exports;
  const ptr=ex.sim_zone_counts_ptr();
  return new Uint16Array(ex.memory.buffer,ptr,6*zones.length);
}

export function readOrders(sim,side,seat=0,counts=readZoneCounts(sim)){
  const index=side+2*seat;
  const ex=sim.exports;
  const mode=ex.sim_commander_mode(index);
  const version=deployedCommander(sim,side,seat)?.version;
  const controller=modes[mode]+(mode===2 && version?' v'+version:'');
  const ptr=ex.sim_orders_log_ptr();
  const log=new Float32Array(ex.memory.buffer,ptr+index*36*4,36);
  const rows=[];
  for(let i=0;mode && i<36 && log[i] && log[i+1]===mode;i+=6){
    const seconds=Math.floor(log[i]/60);
    const time=String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');
    const posture=mode===1?'Priority':log[i+4]>.25?'Assault':log[i+4]<-.25?'Hold':'Advance';
    const order=posture+' '+zones[log[i+2]]+' → '+zones[log[i+3]];
    const buy=units[log[i+5]];
    rows.push({time,order,buy});
  }
  const assigned=Array.from(counts.subarray(index*zones.length,(index+1)*zones.length));
  return {controller,rows,assigned,message:mode?'Awaiting orders':'Player control'};
}

export function createCommanderOrders(sim,lab,library,onChange,toast){
  const panel=document.getElementById('commander-orders');
  const button=panel.querySelector(':scope > button');
  const orderLog=panel.querySelector('#order-log');
  button.onclick=()=>{
    const open=panel.classList.toggle('expanded');
    button.setAttribute('aria-expanded',String(open));
    button.querySelector('span').textContent=open?'Latest ▴':'History ▾';
  };
  const teams=Array.from({length:6},(_,index)=>{
    const side=index%2,seat=Math.floor(index/2);
    const name=side?'Red':'Blue';
    const section=document.createElement('section');
    const header=document.createElement('div');
    const title=document.createElement('strong');
    section.className=side?'red':'blue';
    const controller=document.createElement('select');
    controller.setAttribute('aria-label',name+' live commander'+(seat?' '+(seat+1):''));
    controller.onchange=()=>{
      try{onChange(side,controller.value,seat);}
      catch(err){toast(err.message);}
      refresh();
    };
    header.append(title,controller);
    const log=document.createElement('ol');
    const assignment=document.createElement('ul');
    assignment.className='zone-counts';
    const cells=zones.map(zone=>{
      const cell=document.createElement('li');
      const letter=document.createElement('span');
      letter.textContent=zone[0];
      const count=document.createElement('strong');
      cell.append(letter,count);
      assignment.append(cell);
      return {cell,count};
    });
    section.append(header,assignment,log);
    orderLog.append(section);
    let previous='',optionsKey='';
    function refresh(counts){
      const partners=sim.matchup?.[side]?.partners?.length??0;
      section.hidden=seat>partners;
      if(section.hidden)return;
      const heading=name+' commander'+(partners?' '+(seat+1):'');
      if(title.textContent!==heading)title.textContent=heading;
      const data=readOrders(sim,side,seat,counts);
      const deployed=deployedCommander(sim,side,seat) ?? (side===0 && lab?.liveController('commander'));
      const neural=data.controller.startsWith('Network');
      const value=neural?String(deployed?.id??'snapshot'):data.controller==='Manual'?'manual':'script';
      const label=neural && deployed?networkLabel(deployed,'commander'):data.controller;
      const key=library.length+'|'+(value==='snapshot'?label:'');
      if(key!==optionsKey){
        optionsKey=key;
        controller.replaceChildren();
        if(side===0){const opt=new Option('Manual','manual');opt.disabled=seat>0;controller.add(opt);}
        controller.add(new Option('Scripted','script'));
        if(value==='snapshot'){
          const current=new Option(label,'snapshot');
          current.disabled=true;
          controller.add(current);
        }
        controller.add(new Option('Current champion','champion'));
        for(const net of library.filter(n=>n.mode==='commander')){
          const option=new Option(networkLabel(net),net.id);
          option.title='Generation '+net.generation+' · '+net.preset+' v'+net.presetVersion;
          controller.add(option);
        }
      }
      if(controller.value!==value)controller.value=value;
      controller.title=label+' · Change the live commander immediately';
      const next=JSON.stringify(data);
      if(next===previous)return;
      previous=next;
      assignment.hidden=data.controller==='Manual';
      const total=data.assigned.reduce((sum,n)=>sum+n,0);
      assignment.setAttribute('aria-label',heading+' · '+total+(total===1?' unit':' units')+' assigned by zone');
      cells.forEach(({cell,count},i)=>{
        const n=data.assigned[i];
        count.textContent=String(n);
        cell.classList.toggle('occupied',n>0);
        cell.setAttribute('aria-label',zones[i]+' · '+n+' assigned');
        cell.title=zones[i]+' · '+n+' of '+total+' assigned by this commander, including units holding position. Excludes passengers and independent orders.';
      });
      const rows=data.rows.length?data.rows:[{order:data.message}];
      log.replaceChildren(...rows.map(({time,order,buy})=>{
        const row=document.createElement('li');
        if(time){
          const stamp=document.createElement('time');
          stamp.textContent=time;
          row.append(stamp);
        }
        row.append(order);
        if(buy){
          const label=document.createElement('b');
          label.textContent='+ '+buy;
          label.title='Purchased '+buy;
          row.append(label);
        }
        return row;
      }));
    }
    return refresh;
  });
  return ()=>{
    const counts=readZoneCounts(sim);
    teams.forEach(refresh=>refresh(counts));
  };
}

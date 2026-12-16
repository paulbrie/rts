import {HQ_X} from './battlefield.js';
import {ORDER_NAMES} from './wasm-bridge.js';

export function flightReport(trace){
  const flights=new Map();
  for(let i=0;i<trace.length;i+=13){
    const [tick,id,spawnTick,x,y,z,hp,ammo,second,third,order,repair,supply]=trace.slice(i,i+13);
    const key=id+'@'+spawnTick;
    if(!flights.has(key))flights.set(key,{id,spawnTick,events:[],samples:[]});
    const {events,samples}=flights.get(key);
    const prev=samples.at(-1);
    const atHQ=Math.hypot(x+HQ_X,z)<65;
    const row={tick,x,y,z,hp,ammo,second,third,order:ORDER_NAMES[order]??order,atHQ,repairing:repair>0,resupplying:supply>0};
    if(prev){
      if(!prev.atHQ&&atHQ)events.push([tick,'entered HQ area']);
      if(prev.atHQ&&!atHQ)events.push([tick,'left HQ area']);
      if(prev.order!==row.order)events.push([tick,row.order]);
      if(hp>prev.hp)events.push([tick,'HP increased']);
      if(ammo>prev.ammo||second>prev.second||third>prev.third)events.push([tick,'ammo increased']);
    }
    samples.push(row);
  }
  return {capped:trace.length>=256*13,flights:[...flights.values()]};
}

export function trainingReports(key){
  let reports=[];
  try{reports=JSON.parse(localStorage.getItem(key)||'[]');if(!Array.isArray(reports))reports=[];}catch{}
  return {
    add(report){
      reports.push(report);
      reports=reports.slice(-10);
      try{localStorage.setItem(key,JSON.stringify(reports));}catch{}
    },
    read({offset=0,unitId}){
      const report=reports.at(-1-offset);
      const history=reports.map(({generation,mode,bestFitness,averageFitness,run})=>({generation,mode,bestFitness,averageFitness,run}));
      if(!report)return {history,notice:'No completed generation recorded at this offset.'};
      const {trace,...meta}=report;
      if(!trace)return {history,...meta,notice:'Flight samples are available only for Attack Heli training.'};
      const {flights,capped}=flightReport(trace);
      const selected=flights.filter(f=>unitId===undefined||unitId===f.id);
      return {history,...meta,capped,source:'Training candidate 0, not necessarily the champion. 60 ticks/s. HQ is a 65 m area, not verified safe.',
        units:flights.map(({id,spawnTick,events})=>({id,spawnTick,eventCount:events.length})),
        flights:selected.slice(0,3).map(({samples,...f})=>({...f,columns:Object.keys(samples[0]),
          samples:samples.map(s=>Object.values(s).map(v=>typeof v==='number'?Math.round(v*100)/100:v))})),
        moreUnits:selected.length>3};
    }
  };
}

// Aggregate observed changes per flight, never treating missing evidence as a failure.
export function batchReview(mode){
  const totals={mode,generations:0,sampledFlights:0,hqEntries:0,hpIncreases:0,ammoIncreases:0,cappedGenerations:0};
  return {
    observe({generation,trace}){
      totals.generations++;
      totals.lastGeneration=generation;
      if(!trace)return;
      const {flights,capped}=flightReport(trace);
      if(capped)totals.cappedGenerations++;
      totals.sampledFlights+=flights.length;
      for(const {events} of flights)for(const [,event] of events){
        if(event==='entered HQ area')totals.hqEntries++;
        if(event==='HP increased')totals.hpIncreases++;
        if(event==='ammo increased')totals.ammoIncreases++;
      }
    },
    summary(){return {...totals};}
  };
}

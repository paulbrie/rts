import {roster,doctrines,fit,horizons,randomSource,shuffle} from './oracle-model.js';
import {configure} from './settings-schema.js';
import {networkLabel,validateNetwork} from './network-library.js';

export function trainOracle(ex,{settings,seed,games,commanders=[]},progress=()=>{}){
  if(!Number.isInteger(games)||games<16||games>240||games%16)throw Error('Invalid Oracle match count');
  // Always allow the four checkpoints, even with a short live match clock.
  const config=structuredClone(settings);
  Object.assign(config[7],{startingUnits:0,minutes:0,start:0,income:0,killReward:0});
  configure(ex,config);
  const rand=randomSource(seed);
  const heldOut=commanders[0],others=commanders.slice(1);
  const train=[],validation=[],maps=new Set();
  const testGames=games/4;
  for(const test of [false,true]){
    const count=test?testGames:games-testGames;
    const labels=shuffle(Array.from({length:count*2},(_,i)=>i%doctrines.length),rand);
    for(let i=0;i<count;i++){
      let map;
      do {map=(Math.floor(rand()*0x80000000)*2+1)>>>0;}while(maps.has(map));
      maps.add(map);
      ex.worker_matchup(1);
      for(let side=0;side<2;side++){
        const n=test?heldOut:others[(i+side)%(others.length+1)];
        if(!n)continue;
        validateNetwork(n);
        if(n.mode!=='commander')throw Error('Expected a commander');
        const ptr=ex.worker_team_network(side,8,n.hidden);
        if(!ptr)throw Error('Unable to load test commander');
        new Float32Array(ex.memory.buffer,ptr,n.weights.length).set(n.weights);
      }
      const [blue,red]=labels.slice(i*2,i*2+2);
      ex.worker_oracle_begin(map,roster(blue,rand),roster(red,rand));
      for(const seconds of horizons){
        const ptr=ex.worker_oracle_sample(seconds);
        if(!ptr)break;
        const observations=new Uint32Array(ex.memory.buffer,ptr,16);
        for(const side of [0,1]){
          (test?validation:train).push({seconds,label:side?blue:red,
            counts:Array.from(observations.subarray(side*8,side*8+8))});
        }
      }
      progress({done:maps.size,games,test});
    }
  }
  return {...fit(train,validation,seed),seed,games,testGames,
    holdout:heldOut?networkLabel(heldOut):null};
}

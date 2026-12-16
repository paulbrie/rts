import {restoreMutation} from './auto-tune.js';
import {networkModes} from './network-library.js';

// Switching the checkpoint namespace also isolates an older open game tab
// that might flush its pre-reset population when that tab closes.
export const resetKey='frontier_training_reset_v1';
const baseKey=mode=>'frontier_'+(mode==='commander'?'cmd':mode==='attack-heli'?'heli':mode)+'_nn_v1';
const prefixes=networkModes.map(baseKey);
const suffix=epoch=>epoch?'_reset_'+epoch:'';

export function trainingStore(storage,presetId){
  let epoch=storage.getItem(resetKey)||'';
  function key(mode){
    return baseKey(mode)+(presetId===1?'':'_revision_'+presetId)+suffix(epoch);
  }
  function reset(){
    const next=crypto.randomUUID();
    const old=suffix(epoch);
    const saved=[];
    for(let i=0;i<storage.length;i++){
      const name=storage.key(i);
      if(!name.endsWith(old))continue;
      const base=name.slice(0,name.length-old.length);
      if(!prefixes.includes(base.replace(/_revision_\d+$/,'')))continue;
      let cfg;
      try{cfg=JSON.parse(storage.getItem(name))?.cfg;}catch{}
      if(cfg)restoreMutation(cfg);
      saved.push({name,base,cfg});
    }
    // Stage preferences first. A failed write leaves the current run intact.
    const staged=[];
    try{
      for(const {base,cfg} of saved){
        if(!cfg)continue;
        const dest=base+suffix(next);
        storage.setItem(dest,JSON.stringify({cfg,generation:0}));
        staged.push(dest);
      }
      storage.setItem(resetKey,next);
    }catch(error){
      for(const dest of staged)storage.removeItem(dest);
      throw error;
    }
    epoch=next;
    for(const {name} of saved)storage.removeItem(name);
  }
  return {key,reset,get epoch(){return epoch;},sync(){epoch=storage.getItem(resetKey)||'';}};
}

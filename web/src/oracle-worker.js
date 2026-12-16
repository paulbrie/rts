import {trainOracle} from './oracle-training.js';

self.onmessage=async({data})=>{
  try{
    const {exports:ex}=await WebAssembly.instantiate(data.module,{});
    const model=trainOracle(ex,data,progress=>self.postMessage({progress}));
    self.postMessage({model});
  }catch(error){
    self.postMessage({error:error.message});
  }
};

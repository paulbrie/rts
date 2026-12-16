// The browser and local MCP server share the same allowlist.
export const controls={
  paused:[true,false],speed:[1,2,3,4,8,16],routes:[true,false],labels:[true,false],
  muted:[true,false],lab:[true,false],roster:[true,false],history:[true,false],
  focus:['Alpha','Bravo','Charlie','Blue base','Red base']
};
export const trainingModes=['commander','tank','attack-heli','transport','infantry','support','anti-air','artillery','stryker'];
export const batches=[1,10,50,100,500];
export function validControls(values){
  if(values && Object.hasOwn(values,'telemetry')){
    const t=values.telemetry;
    return Object.keys(values).length===1 && !!t && typeof t==='object' && !Array.isArray(t) &&
      ['match','training'].includes(t.source) && Object.keys(t).every(k=>['source','unitId','offset'].includes(k)) &&
      (t.unitId===undefined||Number.isInteger(t.unitId)&&t.unitId>=0&&t.unitId<256) &&
      (t.offset===undefined||t.source==='training'&&Number.isInteger(t.offset)&&t.offset>=0&&t.offset<10);
  }
  if(values && Object.hasOwn(values,'training')){
    const t=values.training;
    return Object.keys(values).length===1 && !!t && Object.keys(t).length===2 &&
      trainingModes.includes(t.mode) && (batches.includes(t.generations)||t.generations===0);
  }
  return values && typeof values==='object' && !Array.isArray(values) &&
    Object.entries(values).every(([key,value])=>Object.hasOwn(controls,key)&&controls[key].includes(value));
}

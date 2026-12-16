import {createInterface} from 'node:readline';
import {controls,validControls,trainingModes,batches} from './web/src/interface-actions.js';
const token=process.env.FRONTIER_TOKEN,port=Number(process.env.FRONTIER_PORT);
const properties=Object.fromEntries(Object.entries(controls).map(([key,values])=>
  [key,{type:typeof values[0],enum:values}]));
const tools=[
  {name:'read_telemetry',annotations:{readOnlyHint:true,openWorldHint:false},
    description:'Inspect sampled game logs. training gives recent completed generations and candidate 0 Attack Heli flight logs with HQ, repair and resource events. Offset 0 is newest. match lists live units or recent samples for unitId. These are separate simulations.',
    inputSchema:{type:'object',properties:{source:{type:'string',enum:['training','match']},unitId:{type:'integer',minimum:0,maximum:255},offset:{type:'integer',minimum:0,maximum:9}},required:['source'],additionalProperties:false}},
  {name:'read_interface',annotations:{readOnlyHint:true,openWorldHint:false},description:'Read this game tab’s current UI, training progress, clock, scores and visible unit controller names.',
    inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {name:'set_interface',annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},description:'Apply requested UI settings. labels shows controller names, lab opens Neural Lab, history expands commander orders, focus moves the camera. Returns confirmed UI state.',
    inputSchema:{type:'object',properties,additionalProperties:false}},
  {name:'train_network',annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false},
    description:'Run one finite Neural Lab training plan (500 runs five consecutive batches of 100) for a game unit or commander. Heli means attack-heli unless transport is specified. Use 10 generations by default. Use 0 only to pause. Continues the current training population and its best checkpoint. Does not replace saved versions or deploy. Read progress with read_interface.',
    inputSchema:{type:'object',properties:{mode:{type:'string',enum:trainingModes},generations:{type:'integer',enum:[0,...batches]}},required:['mode','generations'],additionalProperties:false}}
];
let started=false;
async function call({name,arguments:args={}}){
  if(name==='read_telemetry')args={telemetry:args};
  else if(args && Object.hasOwn(args,'telemetry'))throw Error('Use read_telemetry');
  else if(name==='train_network')args={training:args};
  else if(args && Object.hasOwn(args,'training'))throw Error('Use train_network');
  if(!validControls(args)||!tools.some(t=>t.name===name)||
      (name==='read_interface')!==(Object.keys(args).length===0))throw Error('Invalid interface action');
  if(args.training?.generations && process.env.FRONTIER_ONE_BATCH==='1'){
    if(started)throw Error('One batch already requested. Use read_interface to check progress.');
    started=true;
  }
  const response=await fetch('http://127.0.0.1:'+port+'/api/interface/call',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,actions:args}),
    signal:AbortSignal.timeout(10000),redirect:'error'});
  const state=await response.json();
  if(!response.ok||state.error)throw Error(state.error||'Game unavailable');
  return {content:[{type:'text',text:JSON.stringify(state)}]};
}
async function dispatch(line){
  let id=null;
  const reply=body=>console.log(JSON.stringify({jsonrpc:'2.0',id,...body}));
  try{
    const request=JSON.parse(line);
    id=request.id;
    if(id===undefined)return;
    switch(request.method){
      case 'initialize':return reply({result:{protocolVersion:request.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'frontier',version:'1.0.0'}}});
      case 'ping':return reply({result:{}});
      case 'tools/list':return reply({result:{tools}});
      case 'tools/call':return reply({result:await call(request.params)});
      default:return reply({error:{code:-32601,message:'Unknown method'}});
    }
  }catch(err){reply({error:{code:-32603,message:err.message}});}
}
createInterface({input:process.stdin}).on('line',dispatch);

import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once,EventEmitter} from 'node:events';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {interfaceRequest,cliArgs} from '../interface-bridge.mjs';
const token=randomUUID();
const server=createServer(async(req,res)=>{
  let body='';
  for await(const chunk of req)body+=chunk;
  try{await interfaceRequest('/api/interface/call',JSON.parse(body),req,res);}
  catch(e){res.writeHead(400);res.end(JSON.stringify({error:e.message}));}
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const port=server.address().port;
const link=new EventEmitter();
link.writeHead=()=>{};
let count=0;
link.write=line=>{
  if(!line.trim())return;
  const {id,actions,command}=JSON.parse(line);
  if(command){assert.ok(command.startsWith('codex '));return;}
  count++;
  interfaceRequest('/api/interface/result',{token,id,state:{paused:false,...actions}},null,{end(){}});
};
await interfaceRequest('/api/interface/connect',{token},null,link,port);
const child=spawn(process.execPath,['interface-mcp.mjs'],{env:{...process.env,FRONTIER_ONE_BATCH:'1',FRONTIER_PORT:port,FRONTIER_TOKEN:token}});
const lines=createInterface({input:child.stdout});
let seq=0;
async function rpc(method,params={}){
  child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})+'\n');
  const [data]=await once(lines,'line',{signal:AbortSignal.timeout(5000)});
  return JSON.parse(data);
}
try {
  assert.equal((await rpc('initialize',{protocolVersion:'2025-06-18'})).result.serverInfo.name,'frontier');
  assert.equal((await rpc('tools/list')).result.tools.length,4);
  const call=(name,args)=>rpc('tools/call',{name,arguments:args});
  assert.equal(JSON.parse((await call('read_interface',{})).result.content[0].text).paused,false);
  assert.equal(JSON.parse((await call('set_interface',{paused:true,speed:2})).result.content[0].text).speed,2);
  for(const args of [{restart:true},{speed:7},{labels:'true'},{script:'test'}]){
    assert.ok((await call('set_interface',args)).error);
  }
  const batch={mode:'attack-heli',generations:10};
  assert.ok((await call('train_network',batch)).result);
  assert.ok((await call('train_network',batch)).error);
  assert.ok((await call('train_network',{...batch,generations:200})).error);
  assert.ok((await call('set_interface',{training:batch})).error);
  assert.ok((await call('read_telemetry',{source:'training',offset:1})).result);
  assert.ok((await call('read_telemetry',{source:'match',unitId:0})).result);
  assert.ok((await call('read_telemetry',{source:'training',paused:true})).error);
  assert.ok((await call('set_interface',{telemetry:{source:'match'}})).error);
  assert.equal(count,5);
  link.emit('close');
  assert.throws(()=>cliArgs(port,token));
  assert.ok((await call('read_interface',{})).error);
  console.log('MCP tool discovery, state, changes, invalid commands and disconnect passed.');
}finally{
  link.emit('close');
  child.kill();
  server.close();
}

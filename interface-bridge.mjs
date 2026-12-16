import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {validControls} from './web/src/interface-actions.js';

const tabs=new Map();
const script=fileURLToPath(new URL('./interface-mcp.mjs',import.meta.url));
export function cliArgs(port,token,singleBatch=false){
  if(!tabs.has(token))throw Error('Reconnect the game controls.');
  return ['-c','mcp_servers.frontier.command='+JSON.stringify(process.execPath),
    '-c','mcp_servers.frontier.args='+JSON.stringify([script]),
    '-c','mcp_servers.frontier.tools.read_telemetry.approval_mode="approve"',
    '-c','mcp_servers.frontier.tools.read_interface.approval_mode="approve"',
    '-c','mcp_servers.frontier.tools.set_interface.approval_mode="approve"',
    '-c','mcp_servers.frontier.tools.train_network.approval_mode="approve"',
    '-c','mcp_servers.frontier.env={FRONTIER_ONE_BATCH="'+(singleBatch?1:0)+'",FRONTIER_PORT="'+port+'",FRONTIER_TOKEN="'+token+'"}'];
}

export async function interfaceRequest(path,input,req,res,port){
  const {token}=input;
  if(typeof token!=='string'||!/^[a-f0-9-]{36}$/.test(token))throw Error('Invalid tab');
  if(path==='/api/interface/connect'){
    if(tabs.has(token))throw Error('Tab already connected');
    const pending=new Map();
    tabs.set(token,{res,pending});
    res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'});
    const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
    const command='codex '+cliArgs(port,token).map(quote).join(' ');
    res.write(JSON.stringify({command})+'\n');
    const heartbeat=setInterval(()=>res.write('\n'),15000);
    res.on('close',()=>{
      clearInterval(heartbeat);
      tabs.delete(token);
      for(const item of pending.values())item.reject(Error('Game tab disconnected'));
    });
    return;
  }
  const tab=tabs.get(token);
  if(!tab)throw Error('Game tab disconnected');
  if(path==='/api/interface/result'){
    const job=tab.pending.get(input.id);
    if(job)job.resolve(input.state);
    return res.end('{}');
  }
  if(!validControls(input.actions)||tab.pending.size>=8)throw Error('Invalid or busy interface');
  const id=randomUUID();
  let timeout;
  try{
    const result=await new Promise((resolve,reject)=>{
      tab.pending.set(id,{resolve,reject});
      timeout=setTimeout(()=>reject(Error('Game tab did not respond')),8000);
      tab.res.write(JSON.stringify({id,actions:input.actions})+'\n');
    });
    res.end(JSON.stringify(result));
  } finally {clearTimeout(timeout);tab.pending.delete(id);}
}

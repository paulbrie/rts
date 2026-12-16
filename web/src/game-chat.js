import {validControls} from './interface-actions.js';
const el=id=>document.getElementById('chat-'+id);
const panel=document.getElementById('game-chat'),log=el('log'),input=el('input');
const toggle=el('toggle'),status=el('status'),send=el('send');
const history=[];
let pending=null;
function show(open){
  panel.hidden=!open;
  toggle.setAttribute('aria-expanded',String(open));
  if(open){connect();input.focus();log.scrollTop=log.scrollHeight;}
  else toggle.focus();
}
function reset(){
  history.length=0;
  status.textContent=input.value='';
  const intro=document.createElement('p');
  intro.textContent='Ask Codex about Frontier Command. Messages and recent replies go to your signed-in Codex CLI. With UI controls enabled, try “Train the attack heli for 10 generations” or “Show training progress”. Desktop sharing saves new exchanges locally for review every 5 minutes. Clear deletes shared history.';
  log.replaceChildren(intro);
}
function bubble(role,text){
  const row=document.createElement('div'),name=document.createElement('b');
  row.className=role;
  name.textContent=role==='user'?'You':role==='desktop'?'Desktop Codex':'Codex';
  const body=document.createElement('span');
  body.className='chat-text';
  body.textContent=text;
  if(role!=='user'){
    const button=document.createElement('button');
    button.type='button';
    button.className='copy-reply';
    button.textContent='Copy';
    button.title='Copy this response';
    button.setAttribute('aria-live','polite');
    let resetLabel;
    button.onclick=async()=>{
      clearTimeout(resetLabel);
      try{
        await navigator.clipboard.writeText(text);
        button.textContent='Copied ✓';
      }catch{
        const range=document.createRange();
        range.selectNodeContents(body);
        const selection=window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        button.textContent='Selected';
        status.textContent='Response selected. Press ⌘C or Ctrl+C to copy.';
      }
      resetLabel=setTimeout(()=>{button.textContent='Copy';},2000);
    };
    name.append(button);
  }
  row.append(name,body);
  log.append(row);
  log.scrollTop=log.scrollHeight;
  return row;
}
toggle.onclick=()=>show(panel.hidden);
el('close').onclick=()=>show(false);
const share=el('desktop'),sync=el('sync'),seen=new Set();
const room=localStorage.getItem('desktopRoom')||crypto.randomUUID();
localStorage.setItem('desktopRoom',room);
share.checked=localStorage.getItem('desktopShare')!=='off';
let revision=0;
async function refreshNotes(clear=false){
  if(!clear&&!share.checked)return;
  const current=++revision;
  try{
    const response=await fetch('./api/desktop',{method:'POST',headers:{'Content-Type':'application/json','X-Game-Chat':'1'},
      body:JSON.stringify({room,clear})});
    if(!response.ok)throw Error();
    const notes=await response.json();
    if(current!==revision)return;
    for(const note of notes){
      if(seen.has(note.id))continue;
      seen.add(note.id);
      bubble('desktop',note.desktop);
    }
    sync.textContent=share.checked?'Linked':'Off';
  }catch{
    if(current===revision)sync.textContent=clear?'Clear failed. Retry.':'Offline';
  }
}
window.addEventListener('flight-review',async ({detail})=>{
  if(!share.checked)return;
  try{
    const response=await fetch('./api/desktop',{method:'POST',headers:{'Content-Type':'application/json','X-Game-Chat':'1'},
      body:JSON.stringify({room,review:detail})});
    if(!response.ok)throw Error();
  }catch{status.textContent='Desktop batch review unavailable. Flight logs remain in this browser.';}
});
function changeSharing(){
  revision++;
  sync.textContent=share.checked?'Connecting…':'Off';
  if(share.checked)refreshNotes();
}
share.onchange=()=>{
  localStorage.setItem('desktopShare',share.checked?'on':'off');
  changeSharing();
};
window.addEventListener('storage',e=>{
  if(e.key==='desktopShare'){share.checked=e.newValue!=='off';changeSharing();}
});
el('clear').onclick=async()=>{
  reset();
  seen.clear();
  await refreshNotes(true);
};
panel.onkeydown=e=>{
  e.stopPropagation();
  if(e.key==='Escape'){e.preventDefault();show(false);}
  if(e.target===input && e.key==='Enter' && !e.shiftKey && !e.isComposing){
    e.preventDefault();
    if(!pending)el('form').requestSubmit();
  }
};
el('form').onsubmit=async e=>{
  e.preventDefault();
  if(pending){pending.abort();return;}
  const text=input.value.trim();
  if(!text)return;
  if(el('control').checked && !connection?.command){
    connect();
    status.textContent='Waiting for the game link. Retry when connected or turn off UI controls.';
    return;
  }
  const line=bubble('user',text);
  input.value='';
  pending=new AbortController();
  el('clear').disabled=input.disabled=true;
  send.textContent='Stop';
  status.textContent='Waiting for Codex…';
  try{
    const turns=[...history.slice(-12),{role:'user',text}];
    const token=allow.checked?connection?.token:undefined;
    if(allow.checked&&!token)throw Error('Reconnect UI controls and retry.');
    while(JSON.stringify({turns}).length>60000)turns.splice(0,2);
    const response=await fetch('./api/chat',{method:'POST',headers:{'Content-Type':'application/json','X-Game-Chat':'1'},
      body:JSON.stringify({turns,token,room:share.checked?room:undefined}),signal:pending.signal});
    const data=await response.json();
    if(data.error==='Reconnect the game controls.'){
      disconnect();
      connect();
      throw Error('Reconnecting. Send again when MCP is connected.');
    }
    if(!response.ok || !data.reply)throw Error(data.error||'No reply received.');
    history.push({role:'user',text},{role:'assistant',text:data.reply});
    bubble('assistant',data.reply);
    status.textContent='';
  }catch(err){
    line.remove();
    input.value=text;
    status.textContent=pending.signal.aborted?'Stopped.':err.message;
  }finally{
    pending=null;
    el('clear').disabled=input.disabled=false;
    send.textContent='Send';
    if(!panel.hidden)input.focus();
  }
};
reset();
changeSharing();
setInterval(()=>{if(!panel.hidden&&!document.hidden)refreshNotes();},5000);

let handle,connection;
export function bindInterface(callback){
  handle=callback;
  if(!panel.hidden)connect();
}
const link=el('link'),copy=el('copy'),allow=el('control');
function disconnect(){
  connection?.abort.abort();
  connection=null;
  copy.disabled=true;
  link.textContent='Chat only';
}
function post(path,data,signal){
  return fetch('./api/interface/'+path,{method:'POST',headers:{'Content-Type':'application/json','X-Game-Chat':'1'},
    signal,body:JSON.stringify(data)});
}
async function connect(){
  if(!handle||connection||!allow.checked)return;
  const session={token:crypto.randomUUID(),abort:new AbortController()};
  connection=session;
  const {token,abort:{signal}}=session;
  link.textContent='Connecting…';
  try{
    const response=await post('connect',{token},signal);
    if(!response.ok)throw Error('Cannot connect to game');
    const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer='';
    while(!signal.aborted){
      const {done,value}=await reader.read();
      if(done)break;
      buffer+=value;
      const lines=buffer.split('\n');
      buffer=lines.pop();
      for(const line of lines){
        if(!line||signal.aborted)continue;
        const message=JSON.parse(line);
        if(message.command){
          session.command=message.command;
          link.textContent='MCP connected';
          copy.disabled=false;
          continue;
        }
        if(!validControls(message.actions))continue;
        let state;
        try{state=handle(message.actions);}
        catch{state={error:'Could not update game controls'};}
        await post('result',{token,id:message.id,state},signal);
      }
    }
  }catch(err){
    if(!signal.aborted)console.warn('Game interface disconnected',err.message);
  }finally{
    if(connection===session){
      disconnect();
      link.textContent='Disconnected';
      if(!panel.hidden && allow.checked)setTimeout(connect,2500);
    }
  }
}
allow.onchange=()=>allow.checked?connect():disconnect();
copy.onclick=async()=>{
  try{
    await navigator.clipboard.writeText(connection.command);
    status.textContent='Private command copied. Run it in Terminal for this tab. Disable UI controls to revoke access.';
  }catch{status.textContent='Clipboard unavailable. Allow clipboard access and retry.';}
};
window.addEventListener('pagehide',disconnect);
window.addEventListener('pageshow',()=>{if(!panel.hidden)connect();});

// Measure the results screen in real time, independent of simulation speed.
export function createAutoRestart(toggle, countdown, restart, presetId) {
  const key='frontier_auto_restart_'+presetId;
  const label=countdown.querySelector('span');
  let deadline=null;
  try { toggle.checked=localStorage.getItem(key)==='1'; } catch {}
  function reset(){
    deadline=null;
    countdown.hidden=true;
  }
  toggle.onchange=()=>{
    reset();
    try { localStorage.setItem(key,toggle.checked?'1':'0'); } catch {}
  };
  countdown.querySelector('button').onclick=()=>{
    toggle.checked=false;
    toggle.onchange();
  };
  function update(now,inspecting){
    if(!toggle.checked)return;
    countdown.hidden=false;
    if(inspecting)deadline=null;
    else deadline??=now+5000;
    const seconds=Math.ceil((deadline-now)/1000);
    if(!inspecting && seconds<=0){
      reset();
      restart();
      return;
    }
    const message=inspecting?'Auto-restart paused':'Next battle in '+seconds+'s';
    if(label.textContent!==message)label.textContent=message;
  }
  return {update,reset};
}

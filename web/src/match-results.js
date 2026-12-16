const format=n=>Math.floor(n).toLocaleString('en-US');

export function matchResult(hud,points,zones){
  const blue=Math.floor(hud.scoreBlue),red=Math.floor(hud.scoreRed);
  return {
    title:['Blue victory','Red victory','Draw'][hud.winner],
    reason:hud.winReason===3?'Time limit reached':hud.winReason===1?
      'Captured all '+zones+' zones':'Reached '+format(points)+' victory points',
    blue:format(blue),red:format(red),
    split:blue+red?100*blue/(blue+red):50,
    empty:!blue&&!red
  };
}

export function createMatchResults(autoRestart,points,zones){
  const el=id=>document.getElementById(id);
  const dialog=el('victory-overlay'),review=el('review-match');
  el('dismiss-results').onclick=()=>dialog.close();
  review.onclick=()=>dialog.showModal();

  function reset(){
    dialog.close();
    review.hidden=true;
    autoRestart.reset();
  }

  function update(hud,now,duration){
    if(hud.winner<0){
      if(!review.hidden)reset();
      return;
    }
    const inspecting=!!document.querySelector('dialog[open]:not(#victory-overlay)');
    if(review.hidden){
      if(inspecting)return;
      const result=matchResult(hud,points,zones);
      dialog.dataset.winner=hud.winner;
      el('victory-title').textContent=result.title;
      el('victory-reason').textContent=result.reason;
      el('victory-time').textContent=duration;
      el('final-blue').textContent=result.blue;
      el('final-red').textContent=result.red;
      el('result-bar').style.setProperty('--split',result.split+'%');
      el('result-bar').classList.toggle('empty',result.empty);
      el('victory-map-info').textContent=el('live-map').textContent;
      review.hidden=false;
      dialog.showModal();
    }
    // Inspecting the battlefield or another dialog pauses the countdown.
    autoRestart.update(now,inspecting||!dialog.open);
  }
  return {reset,update};
}

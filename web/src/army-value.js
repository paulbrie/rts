const colors=['#62caff','#ff8780'];
const number=new Intl.NumberFormat('en-US',{maximumFractionDigits:0});
function clock(seconds){
  return [Math.floor(seconds/60),Math.floor(seconds%60)].map(v=>String(v).padStart(2,'0')).join(':');
}

export function armyValues(units,settings){
  const values=[0,0];
  for(const {kind,side} of units){
    // Settings row 7 is the match rules, row 8 is the Stryker.
    values[side]+=settings[kind===7?8:kind].cost;
  }
  return values;
}

// Retain one small sample per simulation second for the whole match,
// independently of the detailed simulation log's ten-minute window.
export function armyHistory(){
  const samples=[];
  let seed;
  function push(match,{seconds,armyValue}){
    const t=Math.floor(seconds);
    if(match!==seed||t<samples.at(-1)?.t){
      samples.length=0;
      seed=match;
    }
    if(samples.at(-1)?.t===t)samples.pop();
    samples.push({t,values:armyValue});
  }
  return {samples,push};
}

export function createArmyGraph(root){
  const canvas=root.querySelector('canvas'),ctx=canvas.getContext('2d');
  const labels=root.querySelectorAll('b'),time=root.querySelector('time');
  const {samples,push}=armyHistory();
  let cursor=null;
  function paint(){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    if(!w||!h||!samples.length)return;
    const dpr=Math.min(devicePixelRatio||1,2);
    canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
    ctx.scale(dpr,dpr);
    const last=samples.at(-1);
    let max=100;
    for(const s of samples)max=Math.max(max,...s.values);
    const unit=max<=1000?100:max<=5000?500:1000;
    max=Math.ceil(max/unit)*unit;
    const left=32,span=w-left-4,top=6,bottom=h-6;
    const x=t=>left+span*t/Math.max(1,last.t);
    const y=v=>bottom-(bottom-top)*v/max;
    ctx.font='10px ui-monospace,monospace';
    ctx.textAlign='right';ctx.textBaseline='middle';
    ctx.fillStyle='#a6bdd1';
    ctx.fillText(String(max),left-5,top);
    ctx.fillText('0',left-5,bottom);
    ctx.fillStyle='#92bbdf30';
    for(const v of [0,max/2,max])ctx.fillRect(left,y(v),span,1);
    for(let i=1;i<=3;i++)ctx.fillRect(left+span*i/4,top,1,bottom-top);
    let point=last;
    if(cursor!==null){
      const target=last.t*(cursor-left)/span;
      for(const s of samples)if(Math.abs(target-s.t)<Math.abs(target-point.t))point=s;
      ctx.fillStyle='#e2edf7a6';
      ctx.fillRect(x(point.t),top,1,bottom-top);
    }
    time.textContent=cursor===null?'Live':clock(point.t);
    for(const side of [0,1]){
      ctx.beginPath();
      let prev;
      for(const s of samples){
        if(prev)ctx.lineTo(x(s.t),y(prev.values[side]));
        ctx.lineTo(x(s.t),y(s.values[side]));
        prev=s;
      }
      ctx.strokeStyle=ctx.fillStyle=colors[side];
      ctx.lineJoin='round';
      ctx.lineWidth=side?1.9:2.3;
      ctx.setLineDash(side?[5,3]:[]);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x(point.t),y(point.values[side]),side?2.2:3.5,0,2*Math.PI);
      ctx.fill();
      labels[side].textContent=number.format(point.values[side]);
    }
    canvas.setAttribute('aria-label','Army value at '+clock(point.t)+', Blue '+point.values[0]+', Red '+point.values[1]+' CP');
  }
  canvas.onpointermove=e=>{cursor=e.offsetX;paint();};
  canvas.onpointerleave=()=>{cursor=null;paint();};
  new ResizeObserver(paint).observe(canvas);
  return (seed,snapshot)=>{push(seed,snapshot);paint();};
}

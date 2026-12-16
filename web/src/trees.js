// Ten silhouettes, each with ten distinct crown widths, branching densities
// and foliage colors. The coprime stride distributes all 100 before repeating.
const profiles=[
  ['fir',.92,.12,[.12,.26,.18]],['spruce',.79,.08,[.16,.33,.24]],
  ['cedar',1,.32,[.24,.36,.23]],['pine',.92,.5,[.26,.39,.19]],
  ['cypress',.49,.06,[.15,.29,.18]],['oak',1,.25,[.33,.43,.16]],
  ['acacia',1,.54,[.45,.48,.22]],['birch',.82,.24,[.45,.54,.23]],
  ['willow',.98,.14,[.36,.46,.18]],['poplar',.6,.1,[.31,.43,.19]],
];
export const treeVariants=Array.from({length:100},(_,id)=>{
  const [name,width,base,leaf]=profiles[Math.floor(id/10)];
  const k=id%10;
  return {id,name,broad:id>=50,width:width*(.83+.017*k),base:base+.016*(k%5),
    layers:4+(k*3%5),color:leaf.map((v,i)=>v*(.83+.04*((k+i*3)%10))),
    bark:name==='birch'?[.73,.71,.61]:[.29,.21,.14]};
});

export function treeStyle(x,z,ordinal){
  let seed=Math.imul(Math.round(x*100),73856093)^Math.imul(Math.round(z*100),19349663);
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const id=ordinal===undefined?(seed>>>0)%100:(ordinal*37+13)%100;
  return {...treeVariants[id],random};
}

// Prepaint small crowns for devices without WebGPU.
export function forestSprites(obstacles){
  const trees=[];
  const data=obstacles.data;
  for(let i=0;i<obstacles.count*8;i+=8){
    if(data[i+5]!==0)continue;
    const [x,y,z,r,height]=data.subarray(i,i+5);
    const {color,broad,random,width}=treeStyle(x,z,trees.length);
    const tile=document.createElement('canvas');
    tile.width=tile.height=72;
    const c=tile.getContext('2d');
    for(let k=0;k<60;k++){
      const a=random()*Math.PI*2;
      const d=(1-k/60)*25;
      const shade=.6+.48*k/60+random()*.32;
      c.fillStyle='rgb('+color.map(v=>Math.round(v*255*shade)).join(',')+')';
      c.beginPath();
      c.ellipse(36+Math.cos(a)*d,36+Math.sin(a)*d,7+random()*4,broad?8:3,a,0,Math.PI*2);
      c.fill();
    }
    trees.push({x,y,z,r:r*width,height,tile});
  }
  return (ctx,project)=>{
    for(const {x,y,z,r,height,tile} of trees){
      const p=project(x,y,z), crown=project(x,y+height*.67,z), edge=project(x+r,y,z);
      if(!p || !crown || !edge || p.z<0 || p.z>1)continue;
      const radius=Math.max(2,Math.hypot(edge.x-p.x,edge.y-p.y));
      ctx.strokeStyle='#675038';ctx.lineWidth=radius*.25;
      ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(crown.x,crown.y);ctx.stroke();
      ctx.drawImage(tile,crown.x-radius,crown.y-radius,radius*2,radius*2);
    }
  };
}

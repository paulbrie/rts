import {ROAD_END} from './battlefield.js';
import {CITY_X,CITY_Z,STREET_HALF,highwayZ} from './city.js';

// Rust reserves both rows and their shared lane before placing vegetation.
// Copy on map changes so growing WASM memory cannot detach the lot records.
export function neighborhoods({count,data,lanes=[]}){
  const lots=[],paths=[];
  for(let i=0;i<lanes.length;i+=4){
    paths.push([lanes[i],lanes[i+1],lanes[i+2],lanes[i+3],1]);
  }
  for(let i=0;i<count;i++){
    const o=i*8;
    if(data[o+5]!==4)continue;
    const x=data[o],y=data[o+1],z=data[o+2],height=data[o+4],scale=data[o+7];
    const lot={id:i,x,y,z,height,scale,stage:0};
    lots.push(lot);
    for(let j=0;j<lanes.length;j+=4){
      const dx=lanes[j]-x,dz=lanes[j+1]-z,sx=lanes[j+2],sz=lanes[j+3];
      const alongX=sx>sz;
      if(alongX ? Math.abs(dx)>sx||Math.abs(dz)>17 : Math.abs(dz)>sz||Math.abs(dx)>17)continue;
      lot.front={across:alongX,side:Math.sign(alongX?dz:dx)};
      paths.push([x,z,6.6*scale,5.8*scale,.46]);
      paths.push(alongX?[x,z+dz/2,1.55,Math.abs(dz)/2,.86]:
        [x+dx/2,z,Math.abs(dx)/2,1.55,.86]);
      break;
    }
  }
  return {lots,paths};
}

// A lot's external dimensions come from the simulation. Subdivide the lot
// into storeys and wings, using a local PRNG so drawing never advances game RNG.
const plaster=[[.81,.73,.59],[.67,.69,.64],[.73,.51,.38],[.61,.63,.56],[.87,.81,.69],[.62,.46,.36],[.56,.64,.66],[.76,.66,.46]];
const tiles=[[.52,.21,.12],[.32,.36,.39],[.37,.18,.14],[.24,.34,.32],[.42,.41,.4],[.55,.32,.22]];
const dark=[.12,.18,.21],stone=[.44,.43,.4],trim=[.85,.8,.7];
const tint=(c,v)=>c.map(n=>n*v);

export function buildingStyle(x,z,height,scale){
  let seed=Math.imul(Math.round(x*100),73856093)+Math.imul(Math.round(z*100),19349663)+Math.round(height*100);
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const pick=a=>a[Math.floor(random()*a.length)];
  const wall=tint(pick(plaster),.9+.18*random()),roof=pick(tiles),shape=Math.floor(random()*6);
  const width=11*scale,depth=9*scale,sign=random()<.5?-1:1;
  const parts=[];
  function add(u,v,w,d,h,type){
    parts.push({u:u*width,v:v*depth,w:w*width,d:d*depth,h,type});
  }
  // Gable, hip, flat and cross-gable roofs over a straight, L, T, U or stepped plan.
  const main=pick(['gable','hip','flat','cross']);
  if(shape===0)add(0,0,1,1,height,main);
  else if(shape===1||shape===2){
    add(0,-.18,1,.64,height,main);
    add(shape===1?sign*.26:0,.32,.48,.36,height*.76,'cross');
  }else if(shape===3){
    add(0,-.21,1,.58,height,main);
    for(const side of [-1,1])add(side*.32,.29,.36,.42,height*.73,'flat');
  }else if(shape===4){
    add(0,0,1,1,height*.55,'flat');
    add(sign*.13,0,.68,.74,height,main);
  }else{
    add(sign*.18,0,.64,1,height,main);
    add(-sign*.32,.09,.36,.82,height*.66,'hip');
  }
  return {parts,wall,roof,shape,random};
}

// Relative height of the surviving walls, shared with Obstacle::standing_height.
const heights=[1,1,1,.94,.88,.81,.72,.57,.42,.25,0];

function ruin(b,x,y,z,width,depth,h,wall,stage,random){
  const soot=tint(wall,.54);
  b.addBox(x,y-.65,z,width,1.6,depth,soot);
  for(const across of [true,false])for(const sign of [-1,1]){
    const span=across?width:depth;
    const bays=Math.max(2,Math.round(span/2.5)),pitch=span/bays;
    const strip=(u,v,w,high,col)=>{
      if(high<=0)return;
      const a=across?x+u:x+sign*(width/2-.17),c=across?z+sign*(depth/2-.17):z+u;
      b.addBox(a,y+v+high/2,c,across?w:.34,high,across ? .34 : w,col);
    };
    for(let j=0;j<bays;j++){
      const u=(j+.5)*pitch-span/2;
      const cap=j===0?h:Math.max(.29,h*(random()*.85+.28-(stage-6)*.12));
      const top=Math.min(cap,h);
      const col=tint(wall,.46+random()*.24);
      strip(u,-1.7,pitch,Math.min(.7,top)+1.7,soot);
      for(let f=.7;f<top;f+=3){
        const section=Math.min(3,top-f);
        const side=pitch*.26;
        strip(u-(pitch-side)/2,f,side,section,col);
        strip(u+(pitch-side)/2,f,side,section*(section===3?1:.71),col);
        strip(u,f+1.5,pitch-2*side,section-1.5,col);
        if(section<3)strip(u-pitch*.24,f,pitch*.18,section*.54,soot);
      }
    }
  }
  for(let j=1;j*3<h*.74;j++){
    b.addBox(x-width*.17,y+3*j,z,width*.64,.21,depth*.94,stone);
  }
}

function debris(b,x,y,z,scale,stage,wall,roof,random){
  const darkWall=tint(wall,.53);
  if(stage===10){
    b.addBox(x,y-1.08,z,11*scale,2.5,9*scale,darkWall,0,0,.28,.21,.26);
    b.addBox(x,y+.28,z,9*scale,.66,7*scale,stone,0,0,1.5,1.2,1.2);
    for(let k=0;k<9;k++){
      const angle=random()*Math.PI,dx=Math.sin(angle),dz=Math.cos(angle);
      const a=x+(random()-.5)*6*scale,c=z+(random()-.5)*5*scale;
      const point=(s,t,v)=>[a+s*dx-t*dz,y+.75+s*.21+v,c+s*dz+t*dx];
      const corners=v=>[point(-1.7,-.51,v),point(-1.7,.51,v),point(1.7,.51,v),point(1.7,-.51,v)];
      const top=corners(.19),bottom=corners(-.14);
      b.addQuad(...top,k%2?darkWall:stone);
      for(let j=0;j<4;j++){
        const n=(j+1)%4;
        b.addQuad(top[j],top[n],bottom[n],bottom[j],darkWall);
      }
    }
  }
  const count=stage===10?85:stage*4;
  for(let j=0;j<count;j++){
    const dx=random()*2-1,dz=random()*2-1;
    const size=.24+random()*(stage/10+.14);
    const lift=stage===10 ? .4+.69*(1-Math.max(Math.abs(dx),Math.abs(dz))):0;
    b.addBox(x+dx*5.8*scale,y+lift-.65,z+dz*4.85*scale,size,1.39+size*.44,size*.7,
      [darkWall,stone,tint(roof,.7)][j%3],0,0,.32*size,random()*.3*size,.19*size);
  }
}

export function addBuilding(b,x,y,z,height,scale,stage=0,front={across:true,side:-1}){
  const style=buildingStyle(x,z,height,scale);
  const {parts,shape,random}=style;
  const wall=tint(style.wall,1-stage*.072),roof=tint(style.roof,1-stage*.1);
  const damage=buildingStyle(x,z,height,scale).random;
  if(stage){
    debris(b,x,y,z,scale,stage,style.wall,style.roof,damage);
    if(stage===10)return;
  }
  const fascia=tint(roof,.62),sash=random()>.5?trim:stone;
  const frontEdge=p=>front.across?front.side*p.v+p.d/2:front.side*p.u+p.w/2;
  const entrance=parts.reduce((a,b)=>frontEdge(a)>=frontEdge(b)?a:b);
  // Thin details use quads instead of adding six faces per window.
  for(const [index,{u,v,w,d,h,type}] of parts.entries()){
    const cx=x+u,cz=z+v;
    const base=shape===4&&index?height*.55:0;
    if(stage>=6){
      if(!base)ruin(b,cx,y,cz,w,d,(shape===4?height:h)*heights[stage],style.wall,stage,damage);
      continue;
    }
    const rise=type==='flat' ? .4:Math.min(2.15,(h-base)*.29);
    const eave=y+Math.min(h-rise,h*heights[stage]-.14),lo=y+base;
    const floors=Math.max(1,Math.round((h-rise-base)/3));
    const storey=(eave-lo)/floors;
    const shade=tint(wall,index ? .89:1);
    const bottom=base?lo:y-2.1;
    b.addBox(cx,(bottom+eave)/2,cz,w,eave-bottom,d,shade);
    if(!base)b.addBox(cx,y+.05,cz,w+.12,.7,d+.12,stone);
    b.addBox(cx,eave-.08,cz,w+.42,.22,d+.42,fascia);
    const top=y+h*heights[stage];
    if(stage>=3){
      // Lose roof sections progressively, exposing dark rafters underneath.
      b.addBox(cx,eave+.04,cz,w,.08,d,dark);
      const count=8;
      for(let j=0;j<count;j++){
        const px=cx-w*.5+(j+.5)*w/count;
        const high=top-eave;
        if(j<10-stage*2){
          b.addBox(px,eave+high/2,cz,w/count,high,d+.32,roof,0,0,0,0,d*.5);
        }else if(j%2===0 || stage===3){
          b.addBox(px,eave+.12,cz,.13,.18,d,fascia);
        }
      }
    }else if(type==='flat'){
      b.addBox(cx,eave+.03,cz,w+.35,.15,d+.35,roof);
      for(const s of [-1,1]){
        b.addBox(cx+s*w/2,eave+.2,cz,.16,.4,d,shade);
        b.addBox(cx,eave+.2,cz+s*d/2,w,.4,.16,shade);
      }
      if(!(shape===4&&!index)){
        b.addBox(cx-w*.18,eave+.23,cz,1.3,.32,1,stone);
        b.addBox(cx-w*.18,top-.01,cz,1,.02,.72,dark);
      }
    }else{
      const hip=type==='hip';
      const cross=type==='cross';
      b.addBox(cx,(eave+top)/2,cz,w+.48,rise,d+.48,roof,0,0,
        cross?w/2+.19:hip?w*.28:0,cross?w/2+.19:hip?w*.28:0,cross?0:d/2+.19);
      b.addBox(cx,top-.035,cz,cross ? .16:hip?w*.44+.48:w+.48,.07,cross?d+.48:.16,fascia);
      if(!index && w>5 && d>4){
        b.addBox(cx+w*.26,top-rise*.5,cz-d*.24,.64,rise,.65,stone);
        b.addBox(cx+w*.26,top-.08,cz-d*.24,.82,.16,.82,fascia);
      }
    }
    for(const across of [true,false])for(const side of [-1,1]){
      const span=across?w:d;
      const count=Math.max(1,Math.floor(span/2.45));
      const pitch=span/count;
      const point=(a,t,offset)=>across?[cx+a,t,cz+side*(d/2+offset)]:[cx+side*(w/2+offset),t,cz+a];
      function panel(a,t,width,high,col,offset){
        const half=width/2*(across?side:-side);
        b.addQuad(point(a-half,t,offset),point(a+half,t,offset),
          point(a+half,t+high,offset),point(a-half,t+high,offset),col);
      }
      for(let row=0;row<floors;row++)for(let j=0;j<count;j++){
        const a=(j+.5)*pitch-span/2;
        const sill=lo+(row+.28)*storey;
        if(!row && parts[index]===entrance && across===front.across && side===front.side && j===Math.floor(count/2)){
          panel(a,lo,1.58,storey*.81,fascia,.081);
          panel(a,lo+.2,1.22,storey*.65,dark,.095);
          b.addBox(...point(a,lo+storey*.82,.35),across?2.08:.96,.14,across ? .96:2.08,roof);
          b.addBox(...point(a,lo+.14,.4),across?2.14:1,.28,across?1:2.14,stone);
          continue;
        }
        const pw=Math.min(pitch*.53,1.65),ph=storey*.46;
        // Keep the same break order at every stage, independent of debris.
        const chance=random(), crack=(random()-.5)*pw*.6;
        const pane=random()<.16?[.45,.5,.49]:dark;
        if(chance<stage*.17){
          panel(a,sill-.12,pw+.22,ph+.24,[.05,.055,.065],.06);
          const pt=(dx,dy)=>point(a+dx,sill+dy,.08);
          b.addQuad(pt(crack,0),pt(crack+.065,0),pt(crack+.17,-.33),pt(crack+.12,-.33),fascia);
          b.addTri(pt(crack+.17,-.32),pt(crack+.12,-.32),pt(crack-.19,-.7),fascia);
          panel(a+crack,sill+.1,.06,ph*.42,stone,.09);
          continue;
        }
        panel(a,sill-.09,pw+.2,ph+.18,sash,.025);
        panel(a,sill,pw,ph,pane,.05);
        panel(a,sill,.075,ph,sash,.065);
        if(row && across && side===1 && shape===4 && !index){
          b.addBox(cx+a,sill-.44,cz+d/2+.3,pw+.6,.14,.75,trim);
          panel(a,sill-.05,pw+.56,.12,fascia,.69);
        }
      }
    }
  }
}

// Lightweight projected roofs and walls for browsers without WebGPU.
export function villageSprites(obstacles,terrainHeight){
  const {lots,paths}=neighborhoods(obstacles);
  for(const lot of lots)Object.assign(lot,buildingStyle(lot.x,lot.z,lot.height,lot.scale));
  function strip(x,z,sx,sz,color){
    const points=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([a,b])=>{
      const u=x+a*sx,w=z+b*sz;
      return [u,terrainHeight(u,w),w];
    });
    return {points,color};
  }
  const strips=paths.map(([x,z,sx,sz,v])=>strip(x,z,sx,sz,tint([.53,.49,.39],.64+.36*v)));
  // Draw connected surfaces first, then the buildings over them.
  for(const w of [STREET_HALF+1.9,STREET_HALF]){
    const color=w===STREET_HALF?[.24,.25,.26]:[.54,.53,.49];
    for(const x of [-CITY_X,0,CITY_X])strips.push(strip(x,0,w,CITY_Z+w,color));
    for(const z of [-CITY_Z,CITY_Z])strips.push(strip(0,z,CITY_X+w,w,color));
  }
  for(let x=-ROAD_END-1;x<ROAD_END;x+=8){
    const road=strip(x+4,0,4,4.25,[.205,.211,.212]);
    for(const p of road.points){
      p[2]+=highwayZ(p[0]);
      p[1]=terrainHeight(p[0],p[2]);
    }
    strips.push(road);
  }
  const css=c=>'rgb('+c.map(n=>Math.round(255*n)).join(',')+')';
  return (ctx,project,stages)=>{
    function face(points,color){
      ctx.beginPath();
      for(const p of points){
        if(!p||p.z<0||p.z>1)return;
        ctx.lineTo(p.x,p.y);
      }
      ctx.closePath();ctx.fillStyle=css(color);ctx.fill();
    }
    for(const {points,color} of strips)face(points.map(p=>project(...p)),color);
    for(const {id:index,x,y,z,parts,roof,wall} of lots){
      const stage=stages?.[index]||0;
      const shade=1-stage*.061;
      for(const {u,v,w,d,h} of parts){
        const corners=t=>[[-1,-1],[1,-1],[1,1],[-1,1]].map(([a,b])=>project(x+u+a*w/2,y+t,z+v+b*d/2));
        const base=corners(0),top=corners(Math.max(.4,h*heights[stage]));
        for(let j=0;j<4;j++){
          const k=(j+1)%4;
          face([base[j],base[k],top[k],top[j]],tint(wall,shade*(j%2?1:.78)));
        }
        face(top,tint(stage>5?stone:roof,shade));
      }
    }
  };
}

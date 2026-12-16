import {MAP_HALF,HQ_X} from './battlefield.js';
import {addBuilding} from './buildings.js';
import { treeStyle } from './trees.js';
import { metres, scale } from './unit-scale.js';

// Realistic High-Detail Procedural 3D Military Models & 1 km x 1 km Hilly Terrain Mesh.
// Vertex layout (10 floats = 40 bytes):
//   [px, py, pz,  nx, ny, nz,  r, g, b,  partAndTint]
//   floor(partAndTint) = animation part ID:
//     0 = hull/body, 1 = rotating turret / main rotor / radar, 2 = tail rotor,
//     3 = infantry stride A, 4 = infantry stride B, 5 = cargo glow strip, 6 = translucent rotor blur disc
//   fract(partAndTint) = faction identification accent blend weight (0.0..0.95)

class MeshBuilder {
  constructor() {
    this.verts = [];
    this.indices = [];
  }

  addQuad(p0, p1, p2, p3, color, part = 0, tint = 0.0) {
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;

    const base = this.verts.length / 10;
    const pt = part + Math.min(0.95, Math.max(0.0, tint));
    for (const p of [p0, p1, p2, p3]) {
      this.verts.push(p[0], p[1], p[2], nx, ny, nz, color[0], color[1], color[2], pt);
    }
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  addTri(p0, p1, p2, color, part = 0, tint = 0.0) {
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;

    const base = this.verts.length / 10;
    const pt = part + Math.min(0.95, Math.max(0.0, tint));
    for (const p of [p0, p1, p2]) {
      this.verts.push(p[0], p[1], p[2], nx, ny, nz, color[0], color[1], color[2], pt);
    }
    this.indices.push(base, base + 1, base + 2);
  }

  /** Sloped/tapered military box centered at (cx, cy, cz). Forward is +X. */
  addBox(cx, cy, cz, sx, sy, sz, color, part = 0, tint = 0.0, slopeFront = 0.0, slopeBack = 0.0, topTaperZ = 0.0) {
    const x0 = cx - sx * 0.5, x1 = cx + sx * 0.5;
    const y0 = cy - sy * 0.5, y1 = cy + sy * 0.5;
    const z0 = cz - sz * 0.5, z1 = cz + sz * 0.5;
    const x1Top = x1 - slopeFront;
    const x0Top = x0 + slopeBack;
    const z0Top = z0 + topTaperZ;
    const z1Top = z1 - topTaperZ;

    const v000 = [x0, y0, z0], v100 = [x1, y0, z0], v101 = [x1, y0, z1], v001 = [x0, y0, z1];
    const v010 = [x0Top, y1, z0Top], v110 = [x1Top, y1, z0Top], v111 = [x1Top, y1, z1Top], v011 = [x0Top, y1, z1Top];

    this.addQuad(v010, v011, v111, v110, color, part, tint);
    this.addQuad(v000, v100, v101, v001, color, part, tint);
    this.addQuad(v100, v110, v111, v101, color, part, tint);
    this.addQuad(v001, v011, v010, v000, color, part, tint);
    this.addQuad(v001, v101, v111, v011, color, part, tint);
    this.addQuad(v100, v000, v010, v110, color, part, tint);
  }

  addCylinderY(cx, cy, cz, radiusTop, radiusBot, height, segs, color, part = 0, tint = 0.0) {
    const y0 = cy - height * 0.5;
    const y1 = cy + height * 0.5;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const b0 = [cx + c0 * radiusBot, y0, cz + s0 * radiusBot];
      const b1 = [cx + c1 * radiusBot, y0, cz + s1 * radiusBot];
      const t1 = [cx + c1 * radiusTop, y1, cz + s1 * radiusTop];
      const t0 = [cx + c0 * radiusTop, y1, cz + s0 * radiusTop];
      this.addQuad(b0, t0, t1, b1, color, part, tint);
      if (radiusTop > 0.001) this.addTri([cx, y1, cz], t1, t0, color, part, tint);
      if (radiusBot > 0.001) this.addTri([cx, y0, cz], b0, b1, color, part, tint);
    }
  }

  addCylinderX(cx, cy, cz, radiusFront, radiusBack, length, segs, color, part = 0, tint = 0.0) {
    const x0 = cx - length * 0.5;
    const x1 = cx + length * 0.5;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      const p0 = [x0, cy + c0 * radiusBack, cz + s0 * radiusBack];
      const p1 = [x1, cy + c0 * radiusFront, cz + s0 * radiusFront];
      const p2 = [x1, cy + c1 * radiusFront, cz + s1 * radiusFront];
      const p3 = [x0, cy + c1 * radiusBack, cz + s1 * radiusBack];
      this.addQuad(p0, p3, p2, p1, color, part, tint);
      if (radiusFront > 0.001) this.addTri([x1, cy, cz], p1, p2, color, part, tint);
      if (radiusBack > 0.001) this.addTri([x0, cy, cz], p3, p0, color, part, tint);
    }
  }

  /** Wheel / cylinder aligned along Z axis (axle left-right) for realistic tank road wheels & 8x8 truck tires. */
  addCylinderZ(cx, cy, cz, radius, width, segs, color, part = 0, tint = 0.0) {
    const z0 = cz - width * 0.5;
    const z1 = cz + width * 0.5;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI * 2;
      const a1 = ((i + 1) / segs) * Math.PI * 2;
      const c0 = Math.cos(a0) * radius, s0 = Math.sin(a0) * radius;
      const c1 = Math.cos(a1) * radius, s1 = Math.sin(a1) * radius;
      const p0 = [cx + c0, cy + s0, z0];
      const p1 = [cx + c0, cy + s0, z1];
      const p2 = [cx + c1, cy + s1, z1];
      const p3 = [cx + c1, cy + s1, z0];
      this.addQuad(p0, p3, p2, p1, color, part, tint);
      this.addTri([cx, cy, z1], p1, p2, color, part, tint);
      this.addTri([cx, cy, z0], p3, p0, color, part, tint);
    }
  }

  finish() {
    return {
      vertices: new Float32Array(this.verts),
      indices: new Uint32Array(this.indices),
      indexCount: this.indices.length,
    };
  }
}


// Shared exterior-only modeling primitives; no geometry is used by the simulation.
const finishColor = (c, shade) => c.map(v => Math.min(1, v * shade));

function skinLoft(b, rings, colors, part = 0) {
  const n = rings[0].length;
  for (let r = 0; r < rings.length - 1; r++) {
    for (let k = 0; k < n; k++) {
      const j = (k + 1) % n;
      b.addQuad(rings[r][k], rings[r][j], rings[r+1][j], rings[r+1][k], colors(r,k), part);
    }
  }
  for (let k = 1; k < n - 1; k++) {
    const end = rings[rings.length - 1];
    b.addTri(rings[0][0],rings[0][k+1],rings[0][k],colors(0,0),part);
    b.addTri(end[0],end[k],end[k+1],colors(rings.length-2,0),part);
  }
}

function skinRing(x,y,z,h,w,n=8) {
  return Array.from({length:n}, (_,i) => {
    const a=2*Math.PI*i/n;
    return [x,y+h*Math.cos(a),z+w*Math.sin(a)];
  });
}

function trimRail(b, a, c, radius, color, part = 0) {
  const norm = v => { const l=Math.hypot(...v);return v.map(x=>x/l); };
  const cross = (v,w)=>[v[1]*w[2]-v[2]*w[1],v[2]*w[0]-v[0]*w[2],v[0]*w[1]-v[1]*w[0]];
  const forward=norm(c.map((x,i)=>x-a[i]));
  const u=norm(cross(forward,Math.abs(forward[1])>.9?[0,0,1]:[0,1,0]));
  const v=cross(forward,u);
  const ring=p=>[[-1,-1],[1,-1],[1,1],[-1,1]].map(([j,k])=>p.map((x,i)=>x+radius*(j*u[i]+k*v[i])));
  skinLoft(b,[ring(a),ring(c)],()=>color,part);
}

function tireDetail(b,x,y,z,sign,radius,width,rubber,hub,lugs=6) {
  const outer=z+sign*width*.5;
  b.addCylinderZ(x,y,z,radius*.98,width*.91,16,rubber);
  b.addCylinderZ(x,y,outer,radius*.86,.062,16,finishColor(rubber,1.23));
  b.addCylinderZ(x,y,outer+sign*.049,radius*.63,.049,14,hub);
  b.addCylinderZ(x,y,outer+sign*.080,radius*.24,.068,10,finishColor(hub,.72));
  for(let i=0;i<lugs;i++){
    const a=i*2*Math.PI/lugs;
    b.addBox(x+radius*.43*Math.cos(a),y+radius*.43*Math.sin(a),outer+sign*.078,radius*.074,radius*.074,.025,finishColor(hub,1.32));
  }
}

function treadDetail(b, half, center, width, lower, upper, rubber, hub, style) {
  for(const sign of [-1,1]) {
    const outer=sign*(center+width*.5);
    const low=lower+.19, hi=upper-.11;
    const path=[[-half+.46,lower], [half-.57,lower], [half,lower+.27], [half-.02,upper-.26],
      [half-.49,upper], [-half+.42,upper], [-half,upper-.25], [-half,lower+.28]];
    const inner=[[-half+.56,low],[half-.63,low],[half-.17,lower+.34],[half-.18,upper-.33],
      [half-.57,hi],[-half+.52,hi],[-half+.17,upper-.32],[-half+.17,lower+.34]];
    for(let i=0;i<path.length;i++){
      const j=(i+1)%path.length, [ax,ay]=path[i], [bx,by]=path[j], [cx,cy]=inner[j], [dx,dy]=inner[i];
      const side=[[ax,ay,outer],[bx,by,outer],[cx,cy,outer],[dx,dy,outer]];
      const wrap=[[ax,ay,outer-sign*width],[bx,by,outer-sign*width],[bx,by,outer],[ax,ay,outer]];
      if(sign<0){side.reverse();wrap.reverse();}
      b.addQuad(...side,finishColor(rubber,i===4?1.22:1.04));
      b.addQuad(...wrap,rubber);
    }
    for(let x=-half+.52;x<half-.35;x+=.31){
      const shift=style===1?((Math.round(x/.31)&1)?.04:-.04):0;
      b.addBox(x,upper+.006,sign*center+shift,.12,.034,width*.83,finishColor(rubber,1.37));
      b.addBox(x,lower+.035,outer+sign*.017,.10,.092,.042,finishColor(hub,.65));
    }
  }
}

function deckVents(b,x,y,z,count,spacing,length,color) {
  for(let n=0;n<count;n++) b.addBox(x+n*spacing,y,z,.068,.028,length,color);
}

/** M1A2 SEPv3-inspired exterior, scaled to the game's existing tank. */
export function buildTankMesh() {
  const b = new MeshBuilder();
  const sand = [.66,.55,.38], light = [.75,.65,.47], dust = [.48,.39,.27];
  const recess = [.24,.21,.17], steel = [.18,.17,.15], rubber = [.105,.10,.095];
  const glass = [.055,.23,.27], marking = [.91,.88,.77];
  const turret = (x,y,z,l,h,w,c,t=0) => b.addBox(x,y,z,l,h,w,c,1,t);
  const rail = (a,c,r=.024) => trimRail(b,a,c,r,dust,1);

  // Cross sections run rear to front. Keep the deck below the rotating overhang.
  const hull = (x,base,top,w) => [
    [x,base,-w],[x,top,-w],[x,top,w],[x,base,w]
  ];
  skinLoft(b,[
    hull(-4.23,.77,1.57,1.55), hull(-3.86,.48,1.74,1.59),
    hull(1.83,.48,1.74,1.59), hull(3.66,.68,1.39,1.57),
    hull(4.34,1.12,1.26,1.52)
  ],(_,k)=>[dust,sand,dust,recess][k]);

  treadDetail(b,4.19,1.72,.72,.055,1.16,rubber,dust,0);
  for (const s of [-1,1]) {
    for (let i=0;i<7;i++)
      tireDetail(b,(i-3)*.975,.56,s*1.72,s,.447,.66,rubber,dust,6);
    for (const x of [-3.76,3.76])
      tireDetail(b,x,.77,s*1.72,s,.35,.66,steel,dust,5);

    b.addBox(0,1.43,s*1.81,8.24,.34,.64,dust,0,0,.38,.09);
    b.addBox(-.04,1.22,s*2.04,8.12,.62,.14,recess);
    for (let i=0;i<8;i++) {
      const x = -3.59+i*1.02;
      const h = i===0 ? .56 : .81;
      b.addBox(x,1.66-h/2,s*2.115,.995,h,.15,i%3===0?light:sand,0,.045,i===7?.33:0);
      for (const dx of [-.34,.27])
        b.addBox(x+dx,1.58,s*2.2,.14,.065,.05,dust);
      b.addBox(x,1.01+(i===0?.25:0),s*2.193,.12,.043,.025,recess);
    }
    for (const x of [1.32,1.65])
      b.addBox(x,1.23,s*2.195,.19,.54,.026,marking,0,.94);

    // Lamp guards, rear louvers and inset deck grilles.
    b.addBox(3.84,1.47,s*1.69,.38,.28,.43,dust);
    b.addCylinderX(4.04,1.48,s*1.69,.092,.11,.05,10,[.9,.81,.56]);
    b.addBox(3.91,1.63,s*1.69,.41,.045,.47,sand);
    b.addBox(-4.24,1.19,s*1.32,.07,.15,.22,[.48,.095,.05]);
    b.addBox(-3.14,1.75,s*.85,1.74,.04,1.18,recess);
    deckVents(b,-3.93,1.783,s*.85,14,.12,1.14,dust);
  }
  b.addBox(-4.24,1.17,0,.05,.69,2.24,steel);
  for (let j=0;j<7;j++) b.addBox(-4.29,.88+j*.095,0,.08,.043,2.21,dust);

  // Broad, swept facets taper into a narrow central face.
  b.addCylinderY(0,1.815,0,1.42,1.36,.15,24,recess,1);
  const section = (x,w,top,lower,upper) => [
    [x,lower,-w*.87],[x,lower+.16,-w],[x,upper-.13,-top-.055],
    [x,upper,-top],[x,upper,top],[x,upper-.13,top+.055],
    [x,lower+.16,w],[x,lower,w*.87]
  ];
  skinLoft(b,[
    section(-3.09,1.43,1.34,2.04,2.77), section(-1.38,1.56,1.47,1.92,2.85),
    section(.89,1.77,1.48,1.87,2.85), section(2.39,.62,.43,1.99,2.68)
  ],(_,k)=>[dust,sand,light,sand,light,sand,dust,recess][k],1);

  // Open rear basket with strapped canvas packs and side bins.
  turret(-3.49,2.13,0,.86,.09,3.12,dust);
  for (const y of [2.29,2.61]) rail([-3.89,y,-1.55],[-3.89,y,1.55]);
  for (let j=-3;j<=3;j++) rail([-3.89,2.13,j*.51],[-3.89,2.64,j*.51]);
  for (const s of [-1,1]) {
    for (const y of [2.29,2.61]) rail([-3.89,y,s*1.54],[-2.63,y,s*1.54]);
    b.addBox(-3.47,2.38,s*.87,.62,.45,.94,[.33,.33,.22],1,0,.1,.1,.08);
    for (const z of [.61,1.13]) turret(-3.47,2.61,s*z,.44,.032,.062,recess);
    turret(-1.98,2.39,s*1.57,1.91,.54,.34,dust);
    turret(-1.98,2.68,s*1.57,1.95,.065,.38,light);
    for (const x of [-2.68,-1.27]) turret(x,2.53,s*1.75,.09,.19,.045,recess);
    turret(-.36,2.44,s*1.68,1.19,.42,.18,sand);
    turret(-.36,2.45,s*1.78,.89,.22,.031,marking,.92);
    turret(-2.11,2.835,s*.69,1.27,.07,1.19,dust);
    turret(-2.11,2.88,s*.69,1.19,.04,1.11,sand);
    turret(-2.11,2.906,s*.69,.35,.02,1.08,marking,.91);
    b.addCylinderY(-2.72,2.91,s*1.24,.07,.12,.28,8,recess,1);
    b.addCylinderY(-2.72,4.08,s*1.24,.013,.025,2.15,6,steel,1);
  }

  // Layered roof silhouettes and dark glazing.
  for (const s of [-1,1]) {
    b.addCylinderY(-.54,2.91,s*.74,.45,.5,.15,16,dust,1);
    b.addCylinderY(-.54,3.01,s*.74,.395,.42,.075,16,light,1);
    rail([-.77,3.08,s*.74],[-.49,3.08,s*.74],.034);
  }
  b.addCylinderY(.62,3.07,-.87,.27,.31,.5,16,dust,1);
  b.addCylinderY(.62,3.34,-.87,.29,.29,.07,16,light,1);
  turret(.875,3.14,-.87,.05,.2,.31,glass);
  turret(1.03,2.98,.75,.68,.43,.62,dust);
  turret(1.375,3.02,.75,.03,.22,.47,glass);
  turret(1.09,3.21,.75,.78,.06,.68,light);
  turret(-.39,3.21,.74,.48,.38,.53,dust);
  turret(-.23,3.45,.74,.81,.23,.31,steel);
  turret(-.37,3.4,1.04,.51,.38,.31,sand);
  b.addCylinderX(.66,3.46,.74,.036,.054,1.04,8,steel,1);

  turret(2.38,2.36,0,.72,.62,.87,dust);
  const tube = (x,r,length,color) => b.addCylinderX(x,2.38,0,r,r,length,16,color,1);
  tube(5.22,.137,5.08,sand);
  tube(2.87,.222,.43,recess);
  tube(4.57,.214,.99,dust);
  for (const x of [3.15,4.01,5.13,6.59]) tube(x,.156,.09,steel);
  tube(7.71,.166,.29,dust);
  tube(7.86,.111,.013,rubber);
  turret(7.74,2.565,0,.22,.092,.115,steel);
  return metres(b.finish(), scale.abrams);
}



/** 1: Apache Longbow-inspired exterior. This mesh is purely decorative. */
export function buildAttackHeliMesh() {
  const b = new MeshBuilder();
  const hull = [0.265, 0.288, 0.224];
  const panel = [0.222, 0.247, 0.194];
  const hullDark = [0.113, 0.128, 0.108];
  const glass = [0.096, 0.186, 0.201];
  const podMetal = [0.22, 0.24, 0.26];
  const missileWhite = [0.78, 0.80, 0.82];
  const trim = [0.34, 0.359, 0.277];
  const rotor = [0.105, 0.119, 0.111];
  const tire = [0.091, 0.095, 0.088];
  const amber = [0.68, 0.58, 0.31];
  const shade = (rgb, factor) => rgb.map(v => v * factor);
  const minus = (a, c) => a.map((v,i) => v-c[i]);
  const unit = (v) => { const k = Math.hypot(...v) || 1; return v.map(x => x/k); };
  const cross = (a,c) => [a[1]*c[2]-a[2]*c[1], a[2]*c[0]-a[0]*c[2], a[0]*c[1]-a[1]*c[0]];

  // Sweep matching cross-sections from tail to nose, with outward-facing normals.
  function loft(rings, finish, part = 0) {
    const n = rings[0].length;
    for (let r=0; r<rings.length-1; r++) {
      for (let i=0; i<n; i++) {
        const j=(i+1)%n;
        b.addQuad(rings[r][i], rings[r][j], rings[r+1][j], rings[r+1][i], finish(r,i), part);
      }
    }
    for (let i=1; i<n-1; i++) {
      b.addTri(rings[0][0],rings[0][i+1],rings[0][i],finish(0,0),part);
      const l=rings.at(-1);
      b.addTri(l[0],l[i],l[i+1],finish(rings.length-2,0),part);
    }
  }
  const section = (x, cy, ry, rz, z = 0, n = 8) => Array.from({length:n}, (_,i) => {
    const a=2*Math.PI*i/n;
    return [x,cy+ry*Math.cos(a),z+rz*Math.sin(a)];
  });
  function rail(a,c,w,color,part=0) {
    const d=unit(minus(c,a));
    const u=unit(cross(d,Math.abs(d[1])>.9?[0,0,1]:[0,1,0]));
    const v=cross(d,u);
    function ring(p) {
      return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([i,j]) =>
        p.map((x,k)=>x+w*(i*u[k]+j*v[k])));
    }
    loft([ring(a),ring(c)],()=>color,part);
  }

  // Narrow raised spine, broad shoulders, and a visibly stepped underside.
  loft([
    section(-3.05,.34,.54,.50), section(-2,.33,.87,.81),
    section(-.60,.29,1.04,.96), section(.95,.21,.99,.94),
    section(2.45,.12,.81,.84), section(3.85,.02,.62,.64),
    section(4.88,-.07,.40,.51), section(5.23,-.09,.32,.41),
  ],(r,k)=>shade(hull,[1.12,1.05,.95,.86,.89,.98,1.02,1.1][k]*(r===4?.95:1)));

  // Dark glass inset inside stepped, separate front and rear canopy frames.
  function canopy(stations) {
    const rings=stations.map(([x,y0,y1,base,roof])=>[
      [x,y1,-roof],[x,y1,roof],[x,y0,base],[x,y0,-base]
    ]);
    // The last sloping roof panel is the angled windshield.
    loft(rings,(r,k)=>k===0?shade(glass,r===rings.length-2?1.22:1.07):k===2?hullDark:shade(glass,r%2?.88:1));
    const front=rings.at(-1);
    const before=rings.at(-2);
    for (let q=0;q<rings.length;q++) {
      const cur=rings[q];
      for (let k=0;k<4;k++) rail(cur[k],cur[(k+1)%4],q===0?.042:.030,trim);
      if(q>0) for(let k=0;k<4;k++) rail(rings[q-1][k],cur[k],.026,hullDark);
    }
    rail(before[0].map((a,i)=>(a+before[1][i])/2),front[0].map((a,i)=>(a+front[1][i])/2),.021,hullDark);
  }
  canopy([ [.50,.76,1.54,.66,.43], [.85,.80,1.78,.64,.43], [1.88,.81,1.73,.61,.39], [2.36,.77,1.07,.55,.36] ]);
  canopy([ [1.94,.71,1.36,.65,.42], [2.32,.73,1.49,.65,.42], [3.32,.64,1.40,.58,.34], [4.06,.52,.67,.46,.33] ]);

  // External nose and shoulder fairings, simplified for the game.
  b.addCylinderY(5.32,-.23,0,.27,.33,.39,12,hullDark);
  b.addBox(5.55,-.16,0,.13,.17,.36,shade(glass,.80));
  for(const sign of [-1,1]) {
    const z=sign*1.09;
    loft([section(-1.38,-.23,.36,.31,z),section(.04,-.23,.48,.48,z),
      section(1.93,-.18,.44,.50,z),section(3.26,-.14,.35,.40,z),
      section(4.12,-.16,.23,.27,sign*.85)],(r,k)=>shade(panel,k<2||k>5?1.13:.93));
    const engineZ=sign*1.23;
    loft([section(-2.85,.69,.29,.34,engineZ,12),section(-2.34,.82,.43,.48,engineZ,12),
      section(-1.60,.93,.55,.57,engineZ,12),section(-.48,.92,.53,.56,engineZ,12),
      section(.44,.83,.43,.46,engineZ,12),section(.85,.74,.34,.37,engineZ,12)],
      (r,k)=>shade(hull,k<3||k>9?1.06:.89));
    b.addCylinderX(.82,.74,engineZ,.30,.35,.22,12,trim);
    b.addCylinderX(.944,.74,engineZ,.243,.243,.042,12,hullDark);
    b.addCylinderX(-2.84,.68,engineZ,.26,.26,.14,12,hullDark);
    for(let i=0;i<5;i++) b.addBox(-1.19+i*.17,1.376,engineZ,.065,.022,.33,hullDark);
    b.addBox(1.31,-.14,sign*1.584,.77,.22,.04,hullDark);
    b.addBox(1.32,-.12,sign*1.609,.61,.145,.018,trim);
    for(const d of [-.26,.26]) b.addBox(1.32+d,-.11,sign*1.621,.032,.037,.014,hullDark);

    // Tapered stub wings with a thin edge and position lights.
    const wing=(z0,x0,x1,y)=>[[x0,y-.065,z0],[x1,y-.065,z0],[x1,y+.055,z0],[x0,y+.08,z0]];
    const w0=wing(sign*.82,-.42,1.48,.00), w1=wing(sign*1.94,-.46,1.26,-.08), w2=wing(sign*2.96,-.61,.91,-.20);
    for(let i=0;i<4;i++) {
      const j=(i+1)%4;
      const q=[w0[i],w0[j],w1[j],w1[i]], r=[w1[i],w1[j],w2[j],w2[i]];
      if(sign<0){q.reverse();r.reverse();}
      b.addQuad(...q,shade(hull,i===2?1.12:.91));
      b.addQuad(...r,shade(hull,i===2?1.12:.91));
    }
    b.addBox(.15,-.19,sign*2.945,.28,.11,.13,sign<0?[.49,.11,.09]:[.12,.46,.26],0,.08);
    b.addBox(-.19,-.18,sign*2.93,.44,.105,.11,trim,0,.45);

    // Fixed wheel, fork, and metallic shock strut; no animation dependencies.
    rail([.63,-.32,sign*.78],[.86,-1.37,sign*1.36],.063,panel);
    rail([1.25,-.52,sign*.93],[.86,-1.37,sign*1.36],.038,trim);
    b.addCylinderZ(.86,-1.43,sign*1.40,.31,.23,14,tire);
    b.addCylinderZ(.86,-1.43,sign*1.53,.163,.053,12,trim);
    b.addCylinderZ(.86,-1.43,sign*1.568,.071,.023,10,hullDark);
  }

  // Keep the existing game-only attachments as-is.
  // Under-nose M230 30mm Chain Gun turret
  b.addCylinderY(3.35, -0.82, 0.0, 0.32, 0.28, 0.42, 8, hullDark, 0, 0.0);
  b.addCylinderX(4.75, -0.92, 0.0, 0.07, 0.09, 2.25, 6, hullDark, 0, 0.0);
  // Inboard 19-tube Hydra-70 rocket pods
  b.addCylinderX(0.65, -0.45, -1.75, 0.34, 0.34, 1.95, 10, podMetal, 0, 0.10);
  b.addCylinderX(0.65, -0.45, 1.75, 0.34, 0.34, 1.95, 10, podMetal, 0, 0.10);
  // Outboard quad Hellfire AGM-114 missile racks
  for (const sz of [-2.55, 2.55]) {
    b.addBox(0.55, -0.35, sz, 0.95, 0.16, 0.65, hullDark, 0, 0.0);
    b.addCylinderX(0.85, -0.58, sz - 0.18, 0.09, 0.09, 1.85, 6, missileWhite, 0, 0.0);
    b.addCylinderX(0.85, -0.58, sz + 0.18, 0.09, 0.09, 1.85, 6, missileWhite, 0, 0.0);
  }

  // Tail boom taper, swept fin, stabilator and tailwheel.
  loft([section(-7.96,.46,.23,.18),section(-6.9,.40,.32,.29),
    section(-5.32,.29,.41,.42),section(-3.42,.31,.54,.53),section(-2.30,.40,.67,.64)],
    (r,k)=>shade(hull,k<2||k>5?1.04:.89));
  b.addBox(-7.24,.22,0,1.0,.135,3.12,panel,0,.12,.25,.02);
  const finL=[[-8.29,.32,-.109],[-6.86,.40,-.119],[-7.61,2.25,-.07],[-8.11,2.28,-.07]];
  const finR=finL.map(([x,y,z])=>[x,y,-z]);
  b.addQuad(...finL.slice().reverse(),panel,0,.10);
  b.addQuad(...finR,panel,0,.10);
  for(let i=0;i<4;i++){const j=(i+1)%4;b.addQuad(finL[i],finL[j],finR[j],finR[i],trim);}
  rail([-7.36,.24,0],[-7.55,-.35,0],.048,hullDark);
  b.addCylinderZ(-7.55,-.35,0,.21,.16,12,tire);
  b.addCylinderZ(-7.55,-.35,0,.09,.19,10,trim);
  b.addBox(-8.14,2.26,0,.19,.099,.18,[.51,.16,.105]);

  // Main rotor hub, gently tapered blades and mast-top silhouette.
  b.addCylinderY(0,1.65,0,.35,.52,.54,14,panel);
  b.addCylinderY(0,2.09,0,.14,.19,.60,12,trim);
  b.addCylinderY(0,2.48,0,.37,.38,.24,14,rotor,1);
  const rotorCap=[[2.72,.26],[2.80,.66],[2.96,.82],[3.13,.73],[3.23,.43]];
  for(let i=1;i<rotorCap.length;i++){
    const [a,ra]=rotorCap[i-1], [c,rc]=rotorCap[i];
    b.addCylinderY(0,(a+c)*.5,0,rc,ra,c-a,18,shade(hull,1+i*.025));
  }
  for(let blade=0;blade<4;blade++) {
    const angle=blade*Math.PI*.5;
    const c=Math.cos(angle),s=Math.sin(angle);
    const bladeRings=[[.40,.17,.085],[.94,.19,.075],[2.0,.235,.060],[5.88,.178,.049],[6.52,.16,.041],[6.9,.092,.033]]
      .map(([x,w,h],i)=>section(x,2.50-i*.024,h,w,i>3?-.05:0,8).map(([xx,y,z])=>[xx*c-z*s,y,xx*s+z*c]));
    loft(bladeRings,(r,k)=>r===4?shade(amber,k<2||k>5?.72:.51):shade(rotor,k<2||k>5?1.28:1),1);
  }

  // Scissor-style tail rotor centered exactly on the renderer's existing pivot.
  b.addCylinderZ(-7.75,1.75,.27,.112,.33,12,trim,2);
  for(const angle of [.50,2.25,Math.PI+.50,Math.PI+2.25]){
    const c=Math.cos(angle),s=Math.sin(angle);
    const tip=[-7.75+1.37*c,1.75+1.37*s,.36];
    const inner=[-7.75+.09*c,1.75+.09*s,.36];
    rail(inner,tip,.082,rotor,2);
  }
  return metres(b.finish(), scale.apache);
}

/** 2: Realistic Transport Helicopter (UH-60 Black Hawk Utility Assault, 16.36m rotor). */
export function buildTransportHeliMesh() {
  const b = new MeshBuilder();
  const hull = [0.30, 0.34, 0.33];
  const hullDark = [0.16, 0.18, 0.21];
  const glass = [0.13, 0.40, 0.58];
  const factionAccent = [0.90, 0.93, 0.96];
  const cargoGlow = [0.20, 0.96, 0.86];

  // Wide utility troop cabin fuselage
  const sections = [
    [-4.34,.50,.68,.74],[-3.08,.40,1.02,1.30],[-1.5,.38,1.25,1.52],
    [1.60,.37,1.27,1.51],[2.75,.32,1.16,1.35],[3.75,.27,.94,1.22],
    [4.68,.04,.62,1.02],[5.38,-.02,.35,.73],
  ];
  skinLoft(b,sections.map(r=>skinRing(r[0],r[1],0,r[2],r[3])),(r,k)=>finishColor(hull,k<2||k>5?1.10:.88));
  const windshield=[
    [[2.72,1.60,-.90],[2.72,1.60,.90],[2.72,.58,1.29],[2.72,.58,-1.29]],
    [[3.48,1.42,-.94],[3.48,1.42,.94],[3.48,.61,1.22],[3.48,.61,-1.22]],
    [[4.50,.83,-.79],[4.50,.83,.79],[4.50,.39,1.05],[4.50,.39,-1.05]],
  ];
  skinLoft(b,windshield,(r,k)=>k===2?hullDark:finishColor(glass,r===0?.55:.69));
  for(let n=0;n<windshield.length-1;n++){
    const a=windshield[n],c=windshield[n+1];
    for(let k=0;k<4;k++) trimRail(b,a[k],c[k],.035,hullDark);
    trimRail(b,[a[0][0],a[0][1]+.008,0],[c[0][0],c[0][1]+.008,0],.029,hullDark);
  }
  trimRail(b,windshield[2][0],windshield[2][1],.034,hullDark);
  // Twin upper turboshaft nacelles + intakes + exhausts
  b.addCylinderX(-0.2, 1.75, -0.82, 0.48, 0.44, 3.8, 10, hullDark, 0, 0.18);
  b.addCylinderX(-0.2, 1.75, 0.82, 0.48, 0.44, 3.8, 10, hullDark, 0, 0.18);
  // Side tactical ID stripes + open door gun mounts

  b.addCylinderX(1.3, 0.18, -1.65, 0.06, 0.07, 1.35, 6, hullDark, 0, 0.0);
  b.addCylinderX(1.3, 0.18, 1.65, 0.06, 0.07, 1.35, 6, hullDark, 0, 0.0);
  // Heavy angled landing gear struts + large tires
  b.addBox(1.5, -0.95, -1.65, 0.35, 1.15, 0.30, hullDark, 0, 0.0);
  b.addBox(1.5, -0.95, 1.65, 0.35, 1.15, 0.30, hullDark, 0, 0.0);
  b.addCylinderZ(1.55, -1.45, -1.85, 0.46, 0.32, 10, hullDark, 0, 0.0);
  b.addCylinderZ(1.55, -1.45, 1.85, 0.46, 0.32, 10, hullDark, 0, 0.0);
  // Tapered tail boom + large horizontal stabilator + canted vertical fin
  b.addCylinderX(-5.6, 0.72, 0.0, 0.72, 0.34, 6.4, 8, hull, 0, 0.25);
  b.addBox(-8.2, 0.35, 0.0, 1.35, 0.18, 4.1, hull, 0, 0.28, 0.28);
  b.addBox(-8.65, 1.85, 0.0, 1.55, 2.75, 0.28, factionAccent, 0, 0.90, 0.65);

  // === PART 5: Troop Bay Cargo Status Bars (glow bright cyan when carrying Infantry!) ===


  // === PART 1: Heavy 4-Blade Main Rotor (15.6m diameter) ===
  b.addCylinderY(0.0, 2.38, 0.0, 0.46, 0.48, 0.85, 10, hullDark, 1, 0.0);
  for(let i=0;i<4;i++){
    const angle=i*Math.PI*.5,c=Math.cos(angle),s=Math.sin(angle);
    const blade=[[.4,.23,.08],[1.3,.30,.066],[5.1,.265,.052],[7.21,.204,.046],[7.8,.106,.034]]
      .map(([x,z,y],j)=>skinRing(x,2.78-j*.022,j>=3?-.09:0,y,z).map(([a,b,k])=>[a*c-k*s,b,a*s+k*c]));
    skinLoft(b,blade,(r,k)=>r===3?finishColor(hull,.85):finishColor(hullDark,k<2||k>5?1.12:.84),1);
  }

  // === PART 2: Tail Rotor (pivot at (-8.85, 2.25, 0.40) in shader!) ===
  b.addBox(-8.85, 2.25, 0.40, 3.1, 0.25, 0.08, hullDark, 2, 0.0);
  b.addBox(-8.85, 2.25, 0.40, 0.25, 3.1, 0.08, hullDark, 2, 0.0);

  for (const sign of [-1,1]){
    const side=sign*1.494;
    b.addBox(-.49,.48,side,2.52,1.32,.074,finishColor(hull,.75));
    b.addBox(-.51,.51,side+sign*.047,2.26,1.19,.035,hull);
    for(const x of [-1.17,-.34,.45]){
      b.addBox(x,.80,side+sign*.085,.49,.56,.029,hullDark);
      b.addBox(x,.81,side+sign*.105,.427,.48,.024,finishColor(glass,.60));
    }
    b.addBox(.45,.22,side+sign*.092,.22,.068,.038,hullDark);
    trimRail(b,[-1.78,-.12,side+sign*.09],[.73,-.12,side+sign*.09],.034,finishColor(hull,1.20));
    b.addBox(-.49,.055,side+sign*.102,.84,.083,.032,cargoGlow,5);
    b.addBox(-2.35,.49,sign*1.34,.39,.18,.08,factionAccent,0,.65);
    trimRail(b,[1.56,-.33,sign*1.08],[1.49,-1.43,sign*1.79],.078,hullDark);
    tireDetail(b,1.55,-1.45,sign*1.85,sign,.45,.32,hullDark,finishColor(hull,.9),5);
    b.addCylinderX(1.68,1.75,sign*.82,.354,.421,.19,12,finishColor(hull,1.09));
    b.addCylinderX(1.80,1.75,sign*.82,.263,.263,.048,12,hullDark);
    deckVents(b,-1.7,2.14,sign*.82,7,.152,.39,hullDark);
  }
  trimRail(b,[-7.89,.55,0],[-8.25,-.49,0],.076,hullDark);
  b.addCylinderZ(-8.25,-.43,0,.23,.22,12,hullDark);
  b.addCylinderZ(-8.25,-.43,0,.096,.245,10,finishColor(hull,1.14));
  b.addBox(-8.93,2.75,.11,.18,.106,.14,[.54,.13,.12]);
  return metres(b.finish(), scale.blackHawk);
}

/** 3: Realistic 4-Soldier Infantry Fireteam (staggered tactical diamond). */
export function buildInfantryMesh() {
  const b = new MeshBuilder();
  const camo = [0.30, 0.36, 0.28];
  const vest = [0.24, 0.27, 0.24];
  const boots = [0.14, 0.13, 0.12];
  const skin = [0.74, 0.58, 0.48];
  const gun = [0.14, 0.15, 0.17];
  const helmet = [0.85, 0.88, 0.92];

  const squad = [
    { x: 1.85, z: 0.0, part: 3 },    // Point
    { x: -0.25, z: -1.75, part: 4 }, // Left flank rifleman
    { x: -0.25, z: 1.75, part: 3 },  // Right flank rifleman
    { x: -2.1, z: 0.15, part: 4 },   // Rear grenadier
  ];

  const S = 1.80 / 2.30; // Ground to helmet in metres. Keep squad offsets in world space.
  for (const [index,s] of squad.entries()) {
    // Rounded clothing volumes and a layered pack in the existing stride group.
    // Eight IDs per soldier: torso, left/right thigh, shin and boot.
    const x=s.x,z=s.z,part=8+index*8;
    const fabric=finishColor(camo,index===0 ? .96 : 1.05), web=finishColor(vest,1.32);
    for(const sign of [-1,1]){
      const leg=part+(sign<0?1:4);
      const hip=[x,.99*S,z+sign*.17*S], knee=[x+.046*S,.56*S,z+sign*.19*S], ankle=[x-.015*S,.24*S,z+sign*.19*S];
      trimRail(b,hip,knee,.137*S,fabric,leg);
      trimRail(b,knee,ankle,.105*S,finishColor(fabric,.89),leg+1);
      b.addBox(x+.112*S,.105*S,z+sign*.19*S,.46*S,.192*S,.246*S,boots,leg+2,0,.072,.0,.045*S);
      b.addBox(x+.156*S,.048*S,z+sign*.19*S,.455*S,.063*S,.254*S,finishColor(boots,.74),leg+2);
      b.addBox(x+.134*S,.58*S,z+sign*.19*S,.095*S,.179*S,.192*S,vest,leg,0,.035);
      const shoulder=[x+.029*S,1.64*S,z+sign*.36*S], elbow=[x+.15*S,1.31*S,z+sign*.46*S];
      trimRail(b,shoulder,elbow,.107*S,fabric,part);
      trimRail(b,elbow,[x+.55*S,1.42*S,z+sign*.27*S],.091*S,finishColor(fabric,.92),part);
      b.addBox(x+.418*S,1.413*S,z+sign*.278*S,.19*S,.155*S,.151*S,boots,part);
      b.addBox(x-.008*S,1.58*S,z+sign*.458*S,.143*S,.125*S,.02*S,helmet,part,.58);
      b.addBox(x+.246*S,1.25*S,z+sign*.185*S,.164*S,.225*S,.17*S,web,part,0,.03);
    }
    b.addBox(x,1.28*S,z,.45*S,.64*S,.53*S,fabric,part,0,.09*S,.06*S,.07*S);
    b.addBox(x+.063*S,1.48*S,z,.40*S,.55*S,.60*S,vest,part,0,.045*S,.0,.054*S);
    b.addBox(x-.27*S,1.43*S,z,.37*S,.65*S,.52*S,web,part,0,.05*S,.05*S,.05*S);
    b.addBox(x-.465*S,1.35*S,z,.085*S,.29*S,.33*S,finishColor(web,.80),part);
    b.addBox(x+.004*S,1.03*S,z,.43*S,.105*S,.60*S,boots,part);
    for(const xoff of [.02,.16]) b.addBox(x+xoff*S,1.65*S,z,.027*S,.038*S,.52*S,web,part);
    b.addCylinderY(x+.04*S,1.855*S,z,.135*S,.146*S,.29*S,10,skin,part);
    b.addCylinderY(x,2.023*S,z,.217*S,.167*S,.29*S,12,skin,part);
    b.addCylinderY(x-.018*S,2.15*S,z,.238*S,.27*S,.145*S,14,finishColor(fabric,.83),part);
    b.addCylinderY(x-.018*S,2.24*S,z,.133*S,.238*S,.12*S,14,finishColor(fabric,1.23),part);
    b.addBox(x+.186*S,2.058*S,z,.086*S,.074*S,.268*S,boots,part,0,.021*S);
    b.addBox(x+.232*S,2.059*S,z,.028*S,.042*S,.219*S,[.17,.217,.201],part);
    // Aiming arms & assault carbine rifle
    b.addCylinderX(s.x + 0.85 * S, 1.44 * S, s.z + 0.28 * S, 0.07 * S, 0.09 * S, 1.35 * S, 6, gun, part, 0.0);
  }
  return b.finish();
}

/** 4: Realistic Support Vehicle (Oshkosh HEMTT M977 8x8 Armored Logistics Truck, 10.17m long). */
export function buildSupportVehicleMesh() {
  const b = new MeshBuilder();
  const chassis = [0.34, 0.38, 0.33];
  const dark = [0.16, 0.17, 0.19];
  const tire = [0.12, 0.13, 0.14];
  const hub = [0.30, 0.33, 0.29];
  const glass = [0.13, 0.40, 0.56];
  const factionAccent = [0.88, 0.90, 0.94];
  const repairGreen = [0.29, 0.48, 0.34];
  const ammoGold = [0.64, 0.49, 0.24];

  // Heavy 8x8 frame rails & armored bumper
  b.addBox(0.0, 1.15, 0.0, 10.2, 0.65, 2.8, dark, 0, 0.0);
  b.addBox(5.25, 1.05, 0.0, 0.55, 0.75, 3.2, dark, 0, 0.0);

  // 8 heavy off-road tires (4 axles) with distinct hubs
  for (const wx of [-3.75, -1.95, 1.45, 3.45]) {
    for (const wz of [-1.62, 1.62]) {
      const start = b.verts.length;
      tireDetail(b,wx,.82,wz,Math.sign(wz),.82,.66,tire,hub,8);
      const ratio = scale.hemtt[1] / scale.hemtt[0];
      for (let i=start; i<b.verts.length; i+=10) {
        b.verts[i] = wx + (b.verts[i]-wx)*ratio;
        b.verts[i+3] /= ratio;
      }
    }
  }

  // Forward-control armored angular cab + split windshield + roof hatch
  b.addBox(3.45, 2.48, 0.0, 3.1, 2.05, 3.15, chassis, 0, 0.35, 0.55);
  b.addBox(4.78, 2.74, -0.72, 0.28, 0.85, 1.25, glass, 0, 0.0);
  b.addBox(4.78, 2.74, 0.72, 0.28, 0.85, 1.25, glass, 0, 0.0);
  b.addBox(3.2, 3.56, 0.0, 1.8, 0.22, 2.4, factionAccent, 0, 0.92);
  // Behind-cab spare tire & power pack
  b.addCylinderZ(1.35, 2.35, -0.95, 0.76, 0.62, 10, tire, 0, 0.0);
  b.addBox(1.35, 2.35, 0.65, 1.1, 1.35, 1.35, dark, 0, 0.10);

  // Rear armored cargo bed + side rails + faction stripe
  b.addBox(-2.05, 1.92, 0.0, 5.75, 0.95, 3.25, chassis, 0, 0.30);
  b.addBox(-2.05, 1.98, -1.66, 4.8, 0.36, 0.08, factionAccent, 0, 0.90);
  b.addBox(-2.05, 1.98, 1.66, 4.8, 0.36, 0.08, factionAccent, 0, 0.90);

  // Stacked supply pallets: glowing emerald repair containers & gold ammo crates
  b.addBox(-0.65, 2.95, -0.78, 1.85, 1.15, 1.25, repairGreen, 0, 0.0);
  b.addBox(-0.65, 2.95, 0.78, 1.85, 1.15, 1.25, ammoGold, 0, 0.0);
  b.addBox(-2.85, 3.05, -0.72, 1.95, 1.35, 1.3, ammoGold, 0, 0.0);
  b.addBox(-2.85, 3.05, 0.72, 1.95, 1.35, 1.3, repairGreen, 0, 0.0);
  // Rear hydraulic repair crane boom
  b.addCylinderY(-4.45, 2.95, 0.0, 0.32, 0.42, 1.85, 8, dark, 0, 0.0);
  b.addBox(-3.65, 4.05, 0.0, 2.25, 0.35, 0.38, ammoGold, 0, 0.0);

  // === PART 1: Rotating Logistics SATCOM / Radar Dish centered at X=0, Z=0 ===
  b.addCylinderY(0.0, 4.05, 0.0, 0.22, 0.28, 1.0, 8, dark, 1, 0.0);
  b.addBox(0.0, 4.72, 0.0, 0.32, 0.85, 2.15, repairGreen, 1, 0.12);

  const cabGreen=finishColor(chassis,.78), lamp=[.70,.62,.41];
  b.addBox(5.262,2.05,0,.112,.47,1.78,dark);
  for(let z=-.69;z<=.70;z+=.145) b.addBox(5.328,2.05,z,.04,.34,.055,hub);
  for(const sign of [-1,1]){
    const side=sign*1.58;
    b.addBox(3.65,2.50,side,.96,1.35,.028,cabGreen);
    b.addBox(3.83,2.83,side+sign*.026,.71,.61,.03,finishColor(glass,.54),0,.0,.14);
    b.addBox(3.36,2.37,side+sign*.039,.21,.063,.046,dark);
    trimRail(b,[4.41,2.86,side],[4.56,2.89,sign*1.98],.031,dark);
    b.addBox(4.53,2.86,sign*1.99,.14,.37,.21,dark);
    b.addBox(5.49,1.14,sign*1.26,.08,.26,.28,dark);
    b.addBox(5.536,1.15,sign*1.26,.022,.18,.19,lamp);
    b.addBox(3.36,1.43,sign*1.76,.83,.12,.34,dark);
    for(let x=-4.35;x<.49;x+=.59) b.addBox(x,2.09,sign*1.702,.071,.45,.06,hub);
    for(const x of [-.65,-2.85]){
      b.addBox(x,2.53,sign*1.16,1.58,.11,.24,finishColor(chassis,.83));
      for(const d of [-.57,.56]) b.addBox(x+d,3.17,sign*1.345,.090,.49,.046,dark);
    }
    b.addBox(-4.958,1.56,sign*1.36,.056,.19,.27,[.51,.13,.10]);
  }
  deckVents(b,1.10,3.047,.64,7,.095,1.09,dark);
  return metres(b.finish(), scale.hemtt);
}

/** 5: Realistic Mobile AA (Gepard / Pantsir-S1 SPAAG + SAM Radar Battery, Gepard scale). */
export function buildAntiAirMesh() {
  const b = new MeshBuilder();
  const armor = [0.32, 0.37, 0.34];
  const dark = [0.18, 0.20, 0.22];
  const track = [0.13, 0.14, 0.15];
  const wheelHub = [0.28, 0.31, 0.29];
  const gunSteel = [0.22, 0.25, 0.28];
  const radarCyan = [0.22, 0.84, 0.96];
  const missileWhite = [0.84, 0.87, 0.90];
  const factionPanel = [0.88, 0.90, 0.94];

  // Tracked armored hull + sloped glacis + ballistic side skirts
  b.addBox(0.0, 1.18, 0.0, 7.8, 1.15, 3.25, armor, 0, 0.26, 0.95, 0.35);
  b.addBox(0.0, 1.28, -2.0, 8.0, 0.82, 0.22, armor, 0, 0.30, 0.35, 0.25);
  b.addBox(0.0, 1.28, 2.0, 8.0, 0.82, 0.22, armor, 0, 0.30, 0.35, 0.25);
  b.addBox(1.5, 1.32, -2.14, 1.8, 0.36, 0.06, factionPanel, 0, 0.92);
  b.addBox(1.5, 1.32, 2.14, 1.8, 0.36, 0.06, factionPanel, 0, 0.92);

  treadDetail(b,3.86,1.66,.70,.12,1.07,track,wheelHub,0);
  // Recessed wheel assembly
  for (const side of [-1.66, 1.66]) {

    for (let w = 0; w < 6; w++) {
      const wx = -2.65 + w * 1.06;
      tireDetail(b,wx,.50,side,Math.sign(side),.38,.64,track,wheelHub,5);
    }
  }

  // === PART 1: Rotating Air-Defense Turret + Twin 35mm Autocannons + Quad SAM Pods ===
  b.addBox(0.0, 2.45, 0.0, 3.8, 1.35, 2.85, armor, 1, 0.32, 0.45, 0.25, 0.22);
  b.addBox(-0.4, 2.55, -1.46, 1.8, 0.40, 0.08, factionPanel, 1, 0.92);
  b.addBox(-0.4, 2.55, 1.46, 1.8, 0.40, 0.08, factionPanel, 1, 0.92);
  // Front fire-control tracking radar dish
  b.addCylinderX(2.05, 2.72, 0.0, 0.58, 0.32, 0.42, 12, radarCyan, 1, 0.15);

  // Twin side-mounted 35mm Oerlikon autocannon pods + barrels (angled upward ~22 deg!)
  for (const sz of [-1.82, 1.82]) {
    b.addBox(0.45, 2.52, sz, 1.45, 0.78, 0.68, dark, 1, 0.15);
    // Angled barrel via stepped cylinder segments pointing slightly up toward sky
    const bx0 = 1.1, by0 = 2.65;
    for (let seg = 0; seg < 4; seg++) {
      const cx = bx0 + seg * 1.05 + 0.55;
      const cy = by0 + seg * 0.42 + 0.20;
      b.addCylinderX(cx, cy, sz, 0.11, 0.13, 1.15, 8, gunSteel, 1, 0.05);
    }
    // Quad SAM missile canister pods mounted outboard
    b.addBox(-0.45, 2.95, sz * 1.12, 2.35, 0.82, 0.76, dark, 1, 0.20);
    b.addCylinderX(0.75, 3.12, sz * 1.12 - 0.16, 0.14, 0.14, 0.35, 8, missileWhite, 1, 0.0);
    b.addCylinderX(0.75, 3.12, sz * 1.12 + 0.16, 0.14, 0.14, 0.35, 8, missileWhite, 1, 0.0);
    b.addCylinderX(0.75, 2.78, sz * 1.12 - 0.16, 0.14, 0.14, 0.35, 8, missileWhite, 1, 0.0);
    b.addCylinderX(0.75, 2.78, sz * 1.12 + 0.16, 0.14, 0.14, 0.35, 8, missileWhite, 1, 0.0);
  }

  // === PART 2: Spinning Top 360-deg Air Search Radar (centered at X=0, Z=0!) ===
  b.addCylinderY(0.0, 3.55, 0.0, 0.22, 0.30, 0.95, 8, dark, 2, 0.0);
  b.addBox(0.0, 4.35, 0.0, 0.32, 0.95, 2.65, radarCyan, 2, 0.18);
  b.addBox(-0.22, 4.35, 0.0, 0.18, 0.75, 2.35, dark, 2, 0.0);

  // Cab, road lights, cooling vents and external storage details.
  for(const sign of [-1,1]){
    for(const x of [-2.81,-1.9,-.99,-.08,.83]) b.addBox(x,1.30,sign*2.123,.032,.52,.041,dark);
    for(const x of [-2.65,-1.75]) b.addBox(x,1.64,sign*1.62,.66,.22,.20,finishColor(armor,1.17));
    b.addBox(3.54,1.42,sign*1.16,.21,.22,.31,dark,0,.0,.054);
    b.addBox(3.654,1.45,sign*1.16,.021,.12,.20,[.67,.60,.43]);
    b.addBox(-3.83,1.20,sign*1.33,.052,.16,.20,[.46,.14,.10]);
    trimRail(b,[-2.92,1.79,sign*1.51],[-1.90,1.79,sign*1.51],.032,wheelHub);
    b.addBox(-.74,3.139,sign*.87,.91,.11,.51,finishColor(armor,.74),1);
    b.addBox(-.77,3.204,sign*.89,.46,.037,.41,finishColor(armor,1.13),1);
  }
  deckVents(b,-3.02,1.776,0,10,.111,1.47,dark);
  b.addBox(2.08,1.81,-.52,.59,.13,.48,finishColor(armor,.72),0,.0,.17);
  b.addBox(2.48,1.81,-.52,.09,.13,.32,[.15,.27,.28]);
  return metres(b.finish(), scale.gepard);
}

/** 6: Realistic Self-Propelled Artillery (M109A7 Paladin / PzH 2000 155mm Howitzer, M109A7 scale). */
export function buildArtilleryMesh() {
  const b = new MeshBuilder();
  const olive = [0.37, 0.40, 0.33];
  const dark = [0.22, 0.24, 0.22];
  const track = [0.13, 0.14, 0.15];
  const wheelHub = [0.28, 0.31, 0.27];
  const gunSteel = [0.20, 0.22, 0.24];
  const factionPanel = [0.88, 0.90, 0.94];

  // Long heavy tracked SPG chassis + forward driver's armored engine cab
  b.addBox(0.0, 1.25, 0.0, 9.0, 1.25, 3.45, olive, 0, 0.24, 0.85, 0.25);
  b.addBox(3.2, 2.05, 0.0, 2.3, 0.65, 3.1, olive, 0, 0.28, 0.65);
  // Ballistic side skirts + faction ID markings
  b.addBox(0.0, 1.35, -2.1, 9.2, 0.88, 0.24, olive, 0, 0.30, 0.4, 0.2);
  b.addBox(0.0, 1.35, 2.1, 9.2, 0.88, 0.24, olive, 0, 0.30, 0.4, 0.2);
  b.addBox(2.2, 1.40, -2.24, 1.9, 0.38, 0.06, factionPanel, 0, 0.92);
  b.addBox(2.2, 1.40, 2.24, 1.9, 0.38, 0.06, factionPanel, 0, 0.92);
  // Rear twin hydraulic recoil stabilizing spades
  b.addBox(-4.85, 0.72, -1.25, 0.85, 1.15, 0.65, dark, 0, 0.0, 0.35);
  b.addBox(-4.85, 0.72, 1.25, 0.85, 1.15, 0.65, dark, 0, 0.0, 0.35);

  treadDetail(b,4.39,1.76,.74,.11,1.12,track,wheelHub,1);
  // Recessed wheel assembly
  for (const side of [-1.76, 1.76]) {

    for (let w = 0; w < 7; w++) {
      const wx = -3.3 + w * 1.1;
      tireDetail(b,wx,.51,side,Math.sign(side),.40,.68,track,wheelHub,5);
    }
  }

  // === PART 1: Rear-Mounted Heavy 155mm Howitzer Turret + Elevated L/52 Barrel ===
  b.addBox(-1.35, 2.75, 0.0, 4.95, 1.75, 3.35, olive, 1, 0.30, 0.55, 0.25, 0.28);
  b.addBox(-1.6, 2.88, -1.70, 2.4, 0.45, 0.08, factionPanel, 1, 0.92);
  b.addBox(-1.6, 2.88, 1.70, 2.4, 0.45, 0.08, factionPanel, 1, 0.92);
  b.addCylinderY(-0.55, 3.80, 0.82, 0.46, 0.52, 0.36, 10, dark, 1, 0.15);
  // Heavy elevated armored gun cradle & mantlet
  b.addBox(1.35, 2.95, 0.0, 1.35, 1.10, 1.15, dark, 1, 0.22);

  // Extra-long elevated 155mm L/52 Howitzer barrel (~7.5m barrel tilted ~28 deg upward!)
  const elev = 0.48; // ~27.5 deg elevation
  const cE = Math.cos(elev);
  const sE = Math.sin(elev);
  // Continuous faceted silhouette, with contrasting wear bands on the raised tube.
  const tubeRing=(distance,radius)=>skinRing(distance,0,0,radius,radius,16)
    .map(([x,y,z])=>[1.2+x*cE-y*sE,2.95+x*sE+y*cE,z]);
  const tubeProfile=[[.52,.34],[1.5,.34],[1.53,.23],[3.07,.22],[3.1,.29],
    [3.86,.29],[3.9,.21],[6.8,.18],[6.84,.21],[6.95,.21],[6.99,.18],
    [7.57,.17],[7.62,.31],[8.08,.31],[8.108,.32],[8.12,.19],[8.09,.19]];
  skinLoft(b,tubeProfile.map(args=>tubeRing(...args)),(i,k)=>{
    if(i===15)return track;
    const color=[0,4,7,8].includes(i)?olive:gunSteel;
    return finishColor(color,k<4||k>12?1.18:.94);
  },1);
  const edge=[.51,.53,.42], faded=[.43,.46,.36],canvas=[.35,.305,.215];
  const top=(x,y,z,l,h,w,c,t=0)=>b.addBox(x,y,z,l,h,w,c,1,t);
  const handrail=(a,c,r=.025)=>trimRail(b,a,c,r,gunSteel,1);
  // Raised roof panels, hatch rims, grips and dark inset windows.
  for(const [x,z,r] of [[-.55,.82,.46],[-1.67,-.63,.52]]){
    b.addCylinderY(x,3.83,z,r+.07,r+.08,.11,20,dark,1);
    b.addCylinderY(x,3.92,z,r,r+.035,.11,20,faded,1);
    b.addCylinderY(x,3.984,z,r*.78,r*.78,.035,20,olive,1);
    for(const dx of [-.16,.16])top(x+dx,4.034,z,.045,.088,.045,dark);
    top(x,4.082,z,.37,.037,.047,gunSteel);
    for(let j=0;j<8;j++){
      const a=j*Math.PI/4;
      top(x+Math.cos(a)*r*.9,3.988,z+Math.sin(a)*r*.9,.047,.03,.047,edge);
    }
  }
  top(.24,3.68,-.76,.58,.27,.57,dark);
  top(.54,3.69,-.76,.045,.15,.41,[.09,.25,.27]);
  top(.23,3.836,-.76,.71,.05,.62,edge);
  for(let j=0;j<9;j++)top(-2.48+.095*j,3.65,.67,.05,.045,.67,gunSteel);

  // Folded canvas packs with straps inside a tubular rear luggage rack.
  for(const z of [-1.34,-.46,.46,1.34]){
    handrail([-3.58,2.45,z],[-4.39,2.45,z],.04);
    handrail([-4.39,2.45,z],[-4.39,3.38,z],.038);
  }
  for(const h of [2.46,2.85,3.33])handrail([-4.39,h,-1.36],[-4.39,h,1.36],.04);
  for(const z of [-.92,0,.92]){
    b.addBox(-4,2.88,z,.63,.74,.77,canvas,1,0,.09,.06,.055);
    for(const side of [-1,1]){
      top(-4.325,2.87,z+side*.21,.02,.66,.07,track);
      top(-4,3.257,z+side*.21,.53,.026,.07,track);
    }
  }
  for(const side of [-1,1]){
    // Hinged skirts, edge wear, wheel rims and dusty track ends.
    for(let j=0;j<8;j++){
      const x=-3.92+j*1.11;
      b.addBox(x,1.83,side*1.84,1.076,.085,.71,j%2?olive:faded);
      b.addBox(x,1.89,side*2.11,.97,.038,.046,edge);
      for(const dx of [-.38,.38])b.addBox(x+dx,1.14,side*2.226,.055,.054,.055,dark);
    }
    for(const x of [-3.97,3.97])tireDetail(b,x,.63,side*1.76,side,.32,.67,track,dark,6);
    // Side bins, strap latches and wraparound roof rail.
    for(const x of [-2.96,-1.55,-.14]){
      top(x,2.14,side*1.7,1.31,.36,.26,dark);
      top(x,2.16,side*1.845,1.22,.28,.045,faded);
      top(x,2.33,side*1.73,1.33,.06,.34,edge);
      for(const off of [-.39,.39])top(x+off,2.23,side*1.88,.09,.14,.041,gunSteel);
    }
    for(const x of [-3.19,-2.17,-1.08,.1])
      handrail([x,3.48,side*1.25],[x,3.89,side*1.37]);
    handrail([-3.19,3.89,side*1.37],[.1,3.89,side*1.37]);
    top(-2.83,3.71,side*1.03,.25,.24,.25,dark);
    handrail([-2.83,3.82,side*1.03],[-3.11,5.58,side*1.12],.018);
    b.addBox(3.97,1.93,side*1.23,.59,.23,.52,dark);
    b.addBox(4.28,1.94,side*1.23,.042,.125,.34,[.86,.78,.52]);
    b.addBox(4.16,1.12,side*1.91,.09,.63,.49,track);
    b.addBox(-4.42,1.47,side*1.9,.12,.52,.52,track);
    b.addBox(-4.49,1.59,side*1.9,.044,.13,.34,[.64,.12,.07]);
  }
  // Exterior stowage and crew access; existing attachments stay unchanged.
  for(const sign of [-1,1]){
    for(const x of [-3.47,-2.30,-1.13,.04,1.21]) {
      b.addBox(x,1.39,sign*2.23,.027,.55,.045,dark);
      b.addBox(x+.17,1.65,sign*2.226,.174,.032,.034,wheelHub);
    }
    b.addBox(3.91,1.47,sign*1.42,.19,.24,.33,dark);
    b.addBox(4.017,1.48,sign*1.42,.028,.139,.22,[.68,.61,.42]);
    b.addBox(-4.51,1.53,sign*1.50,.071,.21,.26,[.49,.13,.105]);
    b.addBox(-2.83,2.44,sign*1.71,1.29,.44,.22,finishColor(olive,.83),1,0,.073,.10);
    b.addBox(-2.80,2.627,sign*1.79,1.32,.075,.22,wheelHub,1);
    trimRail(b,[-3.34,3.44,sign*1.24],[-1.71,3.44,sign*1.24],.031,dark,1);
    trimRail(b,[-4.33,1.00,sign*1.55],[-4.38,1.72,sign*1.55],.032,wheelHub);
  }
  deckVents(b,2.30,2.391,-.65,9,.117,1.05,dark);
  b.addBox(2.82,2.397,.71,.81,.11,.74,finishColor(olive,.75),0,0,.14,.09);
  b.addBox(3.30,2.395,.71,.13,.102,.44,[.16,.28,.27]);
  b.addBox(-3.30,3.642,.02,.86,.102,1.13,finishColor(olive,.77),1);
  b.addBox(-3.22,3.70,.02,.14,.054,.58,wheelHub,1);
  return metres(b.finish(), scale.paladin);
}

/** 220x220 1 km x 1 km Hilly Terrain Mesh (96,800 triangles!).
 *  Vertex color channels pack biome splat masks for GPU procedural texture array blending:
 *    color.r = concrete base mask (0..1)
 *    color.g = neighborhood gravel and paths
 *    color.b = valley AO / elevation shade factor (0..1)
 */
export function buildStaticWorldMesh(terrainHeightFn) {
  const GRID = MAP_HALF;
  const HALF = MAP_HALF;
  const STEP = (HALF * 2.0) / GRID;

  const verts = new Float32Array((GRID+1)**2*10);
  const indices = new Uint32Array(GRID*GRID*6);
  let cursor=0;

  const H = new Float32Array((GRID + 1) * (GRID + 1));
  function patch(x0,z0,x1,z1,upload) {
    for (let iz = z0; iz <= z1; iz++) {
      const z = -HALF + iz * STEP;
      for (let ix = x0; ix <= x1; ix++) {
        const x = -HALF + ix * STEP;
        H[iz * (GRID + 1) + ix] = terrainHeightFn(x, z);
      }
    }

    for (let iz = Math.max(0,z0-1); iz <= Math.min(GRID,z1+1); iz++) {
      const z = -HALF + iz * STEP;
      const left=Math.max(0,x0-1), right=Math.min(GRID,x1+1);
      for (let ix = left; ix <= right; ix++) {
        const x = -HALF + ix * STEP;
        const y = H[iz * (GRID + 1) + ix];

        const hL = H[iz * (GRID + 1) + Math.max(0, ix - 1)];
        const hR = H[iz * (GRID + 1) + Math.min(GRID, ix + 1)];
        const hD = H[Math.max(0, iz - 1) * (GRID + 1) + ix];
        const hU = H[Math.min(GRID, iz + 1) * (GRID + 1) + ix];

        let nx = (hL - hR) / (2.0 * STEP);
        let ny = 1.0;
        let nz = (hD - hU) / (2.0 * STEP);
        const nlen = Math.hypot(nx, ny, nz) || 1;
        nx /= nlen;
        ny /= nlen;
        nz /= nlen;

        // Leave the neighborhood mask (g) intact when craters deform the terrain.
        const dWest = Math.hypot(x + HQ_X, z);
        const dEast = Math.hypot(x - HQ_X, z);
        let concreteMask = 0.0;
        if (dWest < 74.0 || dEast < 74.0) {
          concreteMask = Math.max(concreteMask, Math.min(1.0, (74.0 - Math.min(dWest, dEast)) / 14.0));
        }
        const avgNeighbor = (hL + hR + hD + hU) * 0.25;
        const cavityAO = Math.max(0.55, Math.min(1.15, 0.92 + (y - avgNeighbor) * 0.09));

        const v=10*(iz*(GRID+1)+ix);
        verts[v]=x; verts[v+1]=y; verts[v+2]=z;
        verts[v+3]=nx; verts[v+4]=ny; verts[v+5]=nz;
        verts[v+6]=concreteMask; verts[v+8]=cavityAO;
      }
      if(upload){
        const start=10*(iz*(GRID+1)+left);
        upload(start*4,verts.subarray(start,start+10*(right-left+1)));
      }
    }
  }
  patch(0,0,GRID,GRID);

  function setPaths(paths){
    for(let i=7;i<verts.length;i+=10)verts[i]=0;
    for(const [cx,cz,sx,sz,weight] of paths){
      const low=v=>Math.max(0,Math.floor((v+HALF)/STEP)-1);
      const high=v=>Math.min(GRID,Math.ceil((v+HALF)/STEP)+1);
      for(let row=low(cz-sz);row<=high(cz+sz);row++){
        const dz=Math.abs(row*STEP-HALF-cz)-sz;
        for(let col=low(cx-sx);col<=high(cx+sx);col++){
          const dx=Math.abs(col*STEP-HALF-cx)-sx;
          const mask=Math.max(0,Math.min(1,.5-Math.max(dx,dz)/2.5));
          const offset=10*(row*(GRID+1)+col)+7;
          verts[offset]=Math.max(verts[offset],mask*weight);
        }
      }
    }
  }

  function deform(x,z,radius,upload){
    const cx=Math.round((x+HALF)/STEP),cz=Math.round((z+HALF)/STEP);
    const span=Math.ceil(1.25*radius/STEP)+1;
    patch(Math.max(0,cx-span),Math.max(0,cz-span),
          Math.min(GRID,cx+span),Math.min(GRID,cz+span),upload);
  }

  for (let iz = 0; iz < GRID; iz++) {
    for (let ix = 0; ix < GRID; ix++) {
      const i0 = iz * (GRID + 1) + ix;
      const i1 = i0 + 1;
      const i2 = i0 + (GRID + 1);
      const i3 = i2 + 1;
      indices[cursor++]=i0; indices[cursor++]=i2; indices[cursor++]=i1;
      indices[cursor++]=i1; indices[cursor++]=i2; indices[cursor++]=i3;
    }
  }

  return {
    vertices: verts, deform, setPaths,
    indices,
    indexCount: indices.length,
  };
}

function addTree(b,x,y,z,r,height,ordinal) {
  const {name,broad,color,bark,random,width,base,layers}=treeStyle(x,z,ordinal);
  const reach=r*width;
  const trunk=r*(name==='oak' ? .16 : .105);
  const fork=base+.27;
  b.addCylinderY(x,y+height*fork/2-.3,z,trunk*.45,trunk,height*fork+.6,7,bark,1);
  const shape={
    pine:[[.04,0],[1,.26],[.78,.61],[.08,1]],
    cedar:[[.05,0],[1,.18],[.85,.45],[.025,1]],
    cypress:[[.1,0],[1,.24],[.73,.74],[.04,1]],
    willow:[[.74,0],[1,.25],[.88,.76],[.03,1]],
    acacia:[[.01,0],[.86,.55],[1,.79],[.44,.98],[.03,1]],
    poplar:[[.05,0],[.92,.22],[1,.53],[.56,.88],[.03,1]],
  }[name] || (broad ? [[.05,0],[.83,.21],[1,.55],[.68,.84],[.04,1]]
                     : [[.08,0],[1,.14],[.56,.51],[.025,1]]);
  function crown(cx,cz,lo,hi,radius,shade) {
    const rings=shape.map(([size,rise])=>Array.from({length:9},(_,i)=>{
      const a=-i*2*Math.PI/9+rise*.28;
      const d=radius*size*(.78+random()*.22);
      const lift=rise+random()*Math.min(.09,1-rise);
      return [x+cx+Math.cos(a)*d,y+height*(lo+(hi-lo)*lift),z+cz+Math.sin(a)*d];
    }));
    skinLoft(b,rings,k=>finishColor(color,shade*(.63+.12*k+random()*.29)),2);
  }
  if(broad){
    for(let k=0;k<layers;k++){
      const a=k*2.4,dx=Math.cos(a)*reach*.46,dz=Math.sin(a)*reach*.46;
      const lo=base+random()*.11;
      trimRail(b,[x,y+(base+.06)*height,z],[x+dx,y+(lo+.16)*height,z+dz],trunk*.46,bark,1);
      crown(dx,dz,lo,.78+random()*.16,reach*.54,.92);
    }
    crown(0,0,base+.15,1,reach*.76,1.12);
  }else{
    const n=name==='cypress'?2:layers;
    for(let k=0;k<n;k++){
      const f=k/(n-1),lo=base+(1-base)*f*.67;
      const taper=name==='pine'||name==='cedar' ? .38 : .58;
      crown(reach*.05*Math.cos(k*2.4),reach*.05*Math.sin(k*2.4),lo,
        k===n-1?1:Math.min(.96,lo+(1-base)*1.65/n),reach*(.95-taper*f),.82+.35*f);
    }
  }
}

/** Static 1 km x 1 km environment props rendered directly from Rust WASM's exact physical obstacle list
 *  so every bunker, hangar, pine tree, and rock boulder matches trajectory blocking 100.0%! */
export function buildBuildingMesh(lots) {
  const b=new MeshBuilder();
  for(const {x,y,z,height,scale,stage,front} of lots)addBuilding(b,x,y,z,height,scale,stage,front);
  return b.finish();
}

export function buildEnvironmentPropsMesh(terrainHeightFn, obstacles, includeHouses=true) {
  const b = new MeshBuilder();
  const concrete = [0.36, 0.38, 0.40];
  const steel = [0.22, 0.24, 0.27];

  if (obstacles && obstacles.count > 0) {
    const d = obstacles.data;
    let treeIndex=0;
    for (let i = 0; i < obstacles.count; i++) {
      const o = i * 8;
      const x = d[o];
      const y = d[o + 1];
      const z = d[o + 2];
      const kind = Math.round(d[o + 5]);
      const fac = d[o + 6];
      const s = d[o + 7];
      const col = fac < 0.5 ? [0.16, 0.65, 1.0] : [0.98, 0.28, 0.24];

      if (kind === 4) {
        if(includeHouses)addBuilding(b,x,y,z,d[o+4],s);
      } else if (kind === 2) {
        // Fortified Command HQ Bunker + Air Traffic Radar Tower
        b.addBox(x, y + 5.0, z, 24.0, 10.0, 30.0, concrete, 0, 0.0, 2.5, 2.5);
        b.addBox(x, y + 10.6, z, 16.0, 1.4, 22.0, col, 0, 0.0);
        b.addCylinderY(x, y + 16.0, z - 14.0, 1.4, 2.6, 20.0, 8, steel, 0, 0.0);
        b.addBox(x, y + 27.0, z - 14.0, 7.5, 2.2, 1.4, col, 0, 0.0);
      } else if (kind === 3) {
        // Vehicle Hangar
        b.addBox(x, y + 4.0, z, 20.0, 8.0, 16.0, concrete, 0, 0.0, 1.5, 1.5);
        b.addBox(x, y + 8.3, z, 20.4, 0.8, 16.4, col, 0, 0.0);
      } else if (kind === 0) {
        addTree(b,x,y,z,d[o+3],d[o+4],treeIndex++);
      } else {
        // Craggy hillside boulder outcrop
        b.addBox(x, y + 0.9 * s, z, 2.4 * s, 1.6 * s, 2.1 * s, [0.33, 0.34, 0.35], 0, 0.0, 0.6 * s, 0.5 * s, 0.35 * s);
      }
    }
  } else {
    void terrainHeightFn;
  }

  return b.finish();
}

/** Tall 28m Tactical Capture Zone Radio Pylon & Rising Capture Beacon. */
export function buildPylonMesh() {
  const b = new MeshBuilder();
  const base = [0.24, 0.27, 0.31];
  const pole = [0.58, 0.62, 0.68];
  const beacon = [1.0, 1.0, 1.0];

  b.addCylinderY(0, 1.2, 0, 4.2, 5.2, 2.4, 8, base, 0, 0.0);
  b.addCylinderY(0, 14.5, 0, 0.55, 0.95, 25.0, 8, pole, 0, 0.0);
  // Part 1 = rising holographic capture ring
  b.addCylinderY(0, 0.0, 0, 3.6, 3.6, 2.2, 10, beacon, 1, 1.0);
  // Part 2 = top beacon spire
  b.addCylinderY(0, 28.2, 0, 0.18, 1.4, 2.8, 8, beacon, 2, 1.0);
  return b.finish();
}

/** Realistic sleek glowing tracer / rocket / shell core mesh along +X. */
export function buildProjectileMesh() {
  const b = new MeshBuilder();
  b.addBox(0, 0, 0, 2.8, 0.22, 0.22, [1.0, 0.95, 0.72], 0, 0.0, 0.7, 1.0);
  return b.finish();
}

// Eight-wheel ground carrier. Coordinates are already in battlefield metres.
export function buildStrykerMesh(){
  const b=new MeshBuilder();
  const olive=[.32,.38,.25], sage=[.44,.48,.34], dark=[.16,.2,.15];
  const rubber=[.085,.09,.094], steel=[.18,.205,.21], glass=[.095,.26,.34], stripe=[.9,.92,.95];
  b.addBox(0,.86,0,6.24,.71,2.12,dark,0,0,.49,.21);
  b.addBox(0,1.58,0,6.8,1.12,2.66,olive,0,.14,1.13,.26,.26);
  b.addBox(-.46,2.15,0,4.94,.13,2.23,sage,0,.12);
  for(const s of [-1,1]){
    for(const x of [-2.31,-.98,.94,2.27]){
      tireDetail(b,x,.573,s*1.16,s,.57,.39,rubber,olive,8);
      b.addBox(x,1.2,s*1.21,1.24,.12,.48,dark);
    }
    for(let j=0;j<5;j++){
      const x=-2.48+j*1.04;
      b.addBox(x,1.68,s*1.24,.98,.62,.145,j%2?olive:sage,0,j===1?.9:.06,.09,.05);
      b.addBox(x,1.97,s*1.2,.86,.05,.13,dark);
    }
    b.addBox(3.28,1.15,s*.91,.16,.16,.34,[.96,.86,.59]);
    b.addBox(-3.3,1.23,s*1.02,.14,.22,.18,[.64,.12,.06]);
    b.addBox(-1.94,2.27,s*.54,1.04,.14,.82,dark);
    b.addBox(-1.94,2.35,s*.54,.94,.06,.73,olive,0,.25);
    b.addBox(1.65,2.29,s*.54,.44,.17,.57,glass);
  }
  b.addBox(-3.28,1.5,0,.14,1.17,1.7,dark,0,0,.06,.06);
  b.addBox(-3.37,1.49,0,.08,1.03,1.5,olive);
  b.addBox(-3.42,1.55,0,.035,.18,1.48,stripe,0,.94);
  b.addCylinderY(0,2.34,0,.46,.59,.24,14,dark);
  b.addBox(0,2.62,0,.76,.42,.7,olive,1,.33,.1);
  b.addBox(.22,2.85,0,.82,.2,.23,steel,1);
  b.addCylinderX(1.06,2.87,0,.055,.078,1.16,8,steel,1);
  b.addBox(-.15,2.75,.45,.43,.36,.26,sage,1);
  b.addBox(.06,2.89,-.31,.31,.24,.2,glass,1);
  b.addCylinderY(-2.58,2.86,-.9,.014,.032,1.44,5,steel);
  return b.finish();
}

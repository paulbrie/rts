import {MAP_HALF,MAP_SIZE,NUM_ZONES,ROAD_END} from './battlefield.js';
import { scale } from './unit-scale.js';
import {CITY_X,CITY_Z,STREET_HALF} from './city.js';

// Pure WGSL Shaders for 1 km x 1 km Realistic 3D WebGPU Strategy Renderer.

const FRAME_UNIFORMS_WGSL = /* wgsl */ `
struct FrameUniforms {
  viewProj: mat4x4<f32>,
  cameraPos: vec4<f32>, // xyz, time
  camRight: vec4<f32>,
  camUp: vec4<f32>,
  sunDir: vec4<f32>,
  fogColor: vec4<f32>,
  zonePosRad: array<vec4<f32>, ${NUM_ZONES}>, // x, y, z, radius
  zoneState: array<vec4<f32>, ${NUM_ZONES}>,  // owner, progress (-1..1), contesting, rate
  blastLights: array<vec4<f32>, 4>,
};
@group(0) @binding(0) var<uniform> frame: FrameUniforms;
@group(0) @binding(1) var fogTex: texture_2d<f32>;
@group(0) @binding(2) var fogSamp: sampler;

fn blastLight(p: vec3<f32>, normal: vec3<f32>) -> vec3<f32> {
  var glow=0.;
  for(var i=0u;i<4u;i++){
    let source=frame.blastLights[i];
    if (source.w<=0.) {break;}
    let delta=source.xyz-p;
    let d2=dot(delta,delta);
    let facing=max(0.,dot(normal,delta)*inverseSqrt(0.01+d2));
    glow+=source.w*(.35+facing)*max(0.,1.-d2/1800.)/(1.+.009*d2);
  }
  return vec3<f32>(1.,.41,.09)*glow;
}

fn applyFog(color: vec3<f32>, worldPos: vec3<f32>) -> vec3<f32> {
  let dist = length(worldPos - frame.cameraPos.xyz);
  let fogT = clamp((dist - 460.0) / 920.0, 0.0, 0.70);
  return mix(color, frame.fogColor.rgb, fogT);
}

fn applyFogOfWar(color: vec3<f32>, worldPos: vec3<f32>) -> vec3<f32> {
  let uv = clamp((worldPos.xz + vec2<f32>(${MAP_HALF}.0)) / ${MAP_SIZE}.0, vec2<f32>(0.0), vec2<f32>(1.0));
  let vis = textureSample(fogTex, fogSamp, uv).r;
  if (frame.sunDir.w < 0.5) {
    return color;
  }
  let luma = dot(color, vec3<f32>(0.299, 0.587, 0.114));
  let exploredCol = mix(vec3<f32>(luma * 0.55, luma * 0.62, luma * 0.74), color * 0.50, 0.45);
  let shroudCol = vec3<f32>(0.075, 0.115, 0.175) + color * 0.16;
  let midCol = mix(shroudCol, exploredCol, smoothstep(0.05, 0.44, vis));
  var outCol = mix(midCol, color, smoothstep(0.46, 0.94, vis));
  // Subtle crisp tactical vision boundary glint
  let edge = (1.0 - smoothstep(0.0, 0.12, abs(vis - 0.70))) * 0.16;
  outCol += vec3<f32>(0.25, 0.78, 1.0) * edge;
  return outCol;
}

fn factionColor(faction: f32) -> vec3<f32> {
  // 0 = Vanguard (Tactical Blue), 1 = Crimson (Red-Orange)
  return select(vec3<f32>(0.14, 0.66, 1.0), vec3<f32>(0.98, 0.26, 0.20), faction > 0.5);
}
`;

/** Textured 1 km x 1 km Hilly Terrain Shader with 4-layer GPU texture array, hillshade,
 *  elevation contour lines, and terrain-draped capture zone rings (zero hill clipping!). */
export const TERRAIN_SHADER = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

@group(1) @binding(0) var terrainTex: texture_2d_array<f32>;
@group(1) @binding(1) var terrainSamp: sampler;
@group(1) @binding(2) var craterMap: texture_2d<f32>;

struct VertIn {
  @location(0) pos: vec3<f32>,
  @location(1) norm: vec3<f32>,
  @location(2) mask: vec3<f32>, // r=concrete, g=gravel, b=cavityAO
  @location(3) partTint: f32,
};

struct VertOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNorm: vec3<f32>,
  @location(2) mask: vec3<f32>,
};

@vertex
fn vs_main(v: VertIn) -> VertOut {
  var out: VertOut;
  out.clipPos = frame.viewProj * vec4<f32>(v.pos, 1.0);
  out.worldPos = v.pos;
  out.worldNorm = normalize(v.norm);
  out.mask = v.mask;
  return out;
}

@fragment
fn fs_main(in: VertOut) -> @location(0) vec4<f32> {
  let N = normalize(in.worldNorm);
  let L = normalize(frame.sunDir.xyz);
  let V = normalize(frame.cameraPos.xyz - in.worldPos);

  // Dual-scale world-space UVs eliminate visible tiling across the full 1 km x 1 km map
  let uvFine = in.worldPos.xz * (1.0 / 28.0);
  let uvMacro = in.worldPos.xz * (1.0 / 135.0) + vec2<f32>(0.37, 0.61);

  let grass = mix(
    textureSample(terrainTex, terrainSamp, uvFine, 0).rgb,
    textureSample(terrainTex, terrainSamp, uvMacro, 0).rgb,
    0.38
  );
  let dirt = mix(
    textureSample(terrainTex, terrainSamp, uvFine, 1).rgb,
    textureSample(terrainTex, terrainSamp, uvMacro, 1).rgb,
    0.35
  );
  let rock = mix(
    textureSample(terrainTex, terrainSamp, uvFine * 1.15, 2).rgb,
    textureSample(terrainTex, terrainSamp, uvMacro * 1.2, 2).rgb,
    0.32
  );
  let concrete = textureSample(terrainTex, terrainSamp, uvFine * 1.4, 3).rgb;

  // Biome splat blending from hill elevation + terrain slope + concrete/road mask
  let h = in.worldPos.y;
  let slope = clamp(1.0 - N.y, 0.0, 1.0);
  let dryElev = smoothstep(14.0, 32.0, h);
  let alpineRock = smoothstep(35.0, 56.0, h);
  let cliffMask = clamp(smoothstep(0.06, 0.24, slope) + alpineRock * 0.72, 0.0, 1.0);

  // Break up broad meadow patches with smaller dry tufts and bare soil.
  let pos = in.worldPos.xz;
  let field = textureSample(terrainTex, terrainSamp, pos / 167.0, 4);
  let tuft = textureSample(terrainTex, terrainSamp, pos / 13.7, 4);
  let grain = textureSample(terrainTex, terrainSamp, pos / 5.7, 4);
  let moisture = field.r * 0.58 + field.g * 0.24 + tuft.r * 0.18;
  let straw = smoothstep(0.48, 0.68, moisture + (tuft.a - 0.5) * 0.12);
  let meadow = grass * mix(vec3<f32>(0.76,0.88,0.84), vec3<f32>(1.52,1.09,0.91), straw);
  let bare = smoothstep(0.55, 0.74, moisture + dryElev * 0.14 + slope + (tuft.g - 0.5) * 0.18);
  var albedo = mix(meadow, dirt, bare);
  albedo = mix(albedo, rock, cliffMask);
  albedo *= 1.0 + (tuft.g - 0.5) * 0.32 + (grain.b - 0.5) * 0.28;
  albedo = mix(albedo, concrete, clamp(in.mask.r, 0.0, 1.0));

  // Match the clear corridor in obstacles.rs. Evaluate edges per pixel so
  // lane paint and shoulders follow curves independently of terrain resolution.
  let offset = pos.y - sin(pos.x * 0.0085) * 28.0;
  let d = abs(offset);
  // Distances to Bravo's two avenues and three cross streets. Restrict both
  // axes at the corners so no streets extend beyond the outer blocks.
  let block = abs(pos) - vec2<f32>(${CITY_X}.0, ${CITY_Z}.0);
  let crossD = min(abs(pos.x), abs(block.x));
  let streetD = max(max(block.x,block.y), min(crossD,abs(block.y)));
  let curbD = streetD - ${STREET_HALF}.0;
  let cityAA = max(0.035, max(fwidth(pos.x),fwidth(pos.y))*0.55);
  let aa = max(0.025, 0.55 * fwidth(offset));
  let route = 1.0 - smoothstep(${ROAD_END-29}.0, ${ROAD_END}.0, abs(pos.x));
  let erosion = (tuft.g - 0.5) * 0.54 + (grain.a - 0.5) * 0.16;
  let edge = d + erosion;
  let shoulder = (1.0 - smoothstep(4.35, 6.5, edge + (tuft.r - 0.5) * 2.4)) * route;
  let gravel = mix(dirt, rock, 0.36) * (0.96 + (grain.b - 0.5) * 0.68);
  let lane = smoothstep(0.12, 0.92, in.mask.g + erosion * 0.45);
  let packedEarth = mix(gravel, concrete, 0.30) * vec3<f32>(1.28,1.19,1.08);
  albedo = mix(albedo, packedEarth, lane);
  // A shared paved forecourt ties each pair of entrances into the sidewalk.
  let lot = abs(pos);
  let courtD = max(abs(lot.x-22.5)-16.5,abs(block.y)-19.5);
  let court = 1.0-smoothstep(-cityAA,cityAA,courtD);
  let paver = mix(concrete,gravel,0.25)*vec3<f32>(1.14,1.08,0.99);
  albedo = mix(albedo,paver,court);
  albedo = mix(albedo, gravel, shoulder);
  let pavement = (1.0 - smoothstep(4.25-aa, 4.25+aa, edge)) * route;
  let trackDist = abs(abs(d - 1.93) - 0.82);
  let wear = 1.0 - smoothstep(0.08, 0.46, trackDist);
  let aggregate = (grain.b - 0.5) * 0.13 + (tuft.g - 0.5) * 0.075;
  var asphalt = vec3<f32>(0.205,0.211,0.212) * (1.0 - wear * 0.13 + (field.g - 0.5) * 0.28)
              + vec3<f32>(aggregate);
  asphalt = mix(asphalt, gravel, smoothstep(3.65, 4.5, edge) * 0.65);
  let dash = 1.0 - smoothstep(1.5, 1.65, abs(fract(pos.x / 9.0) - 0.5) * 9.0);
  let centerPaint = (1.0 - smoothstep(0.09-aa, 0.09+aa, d)) * dash;
  let sidePaint = 1.0 - smoothstep(0.075-aa, 0.075+aa, abs(d - 3.65));
  let paint = mix(vec3<f32>(0.86,0.66,0.29), vec3<f32>(0.83,0.82,0.74), sidePaint);
  let coverage = clamp(0.09 / aa, 0.0, 1.0) * smoothstep(0.14, 0.6, tuft.a + erosion);
  let junction = smoothstep(0.0, 1.0, curbD);
  asphalt = mix(asphalt, paint, max(centerPaint, sidePaint) * coverage * 0.83 * junction);
  albedo = mix(albedo, asphalt, pavement);

  // Concrete sidewalks and light kerbs stop at intersections. Short zebra
  // crossings mark the centre avenue where it meets the highway.
  let street = 1.0 - smoothstep(-cityAA,cityAA,curbD);
  let sidewalk = 1.0 - smoothstep(1.9-cityAA,1.9+cityAA,curbD);
  let kerb = 1.0 - smoothstep(0.12,0.12+cityAA,abs(curbD-0.18));
  let walkColor = concrete*vec3<f32>(1.27,1.18,1.06) + vec3<f32>(kerb*0.19);
  albedo = mix(albedo,walkColor,sidewalk*(1.0-pavement));
  let along = select(pos.x,pos.y,crossD<abs(block.y));
  let dotted = 1.0-smoothstep(1.0,1.0+cityAA,abs(fract(along/6.0)-0.5)*6.0);
  let clearJunction = smoothstep(5.0,7.0,min(d,max(crossD,abs(block.y))));
  let divider = (1.0-smoothstep(0.08,0.08+cityAA,streetD))*dotted*clearJunction;
  let crossing = (1.0-smoothstep(0.95,1.05+cityAA,abs(d-7.5))) *
    (1.0-smoothstep(3.15,3.25+cityAA,abs(pos.x))) *
    (1.0-smoothstep(0.21,0.21+cityAA,abs(fract(pos.x)-0.5)));
  let cityPaint = max(divider,crossing)*clamp(0.15/cityAA,0.0,1.0);
  let cityAsphalt = vec3<f32>(0.24,0.25,0.26)+vec3<f32>(aggregate);
  albedo = mix(albedo,mix(cityAsphalt,vec3<f32>(0.83,0.81,0.71),cityPaint),street);
  let scar = textureSampleLevel(craterMap, terrainSamp, in.worldPos.xz / ${MAP_SIZE}.0 + vec2<f32>(0.5), 0.0);
  albedo = mix(albedo, scar.rgb, scar.a);

  // Realistic daylight-tactical directional sun + sky/ground hemisphere + hill cavity AO
  let ndl = max(dot(N, L), 0.0);
  let hemi = mix(vec3<f32>(0.24, 0.27, 0.29), vec3<f32>(0.54, 0.63, 0.74), N.y * 0.5 + 0.5);
  var col = albedo * (hemi + vec3<f32>(1.08, 1.02, 0.90) * ndl * 1.05) * in.mask.b;

  // Subtle 10m topographic elevation contour lines + 100m NATO tactical grid squares
  let hLine = abs(fract(h * 0.1 + 0.5) - 0.5) / max(fwidth(h * 0.1), 0.002);
  let contour = 1.0 - clamp(hLine, 0.0, 1.0);
  col = mix(col, col * 0.78, contour * 0.26);

  let gx = abs(fract(in.worldPos.x * 0.01 + 0.5) - 0.5) / max(fwidth(in.worldPos.x * 0.01), 0.001);
  let gz = abs(fract(in.worldPos.z * 0.01 + 0.5) - 0.5) / max(fwidth(in.worldPos.z * 0.01), 0.001);
  let grid100 = 1.0 - clamp(min(gx, gz), 0.0, 1.0);
  col += vec3<f32>(0.10, 0.16, 0.20) * grid100 * 0.14 * (1.0 - pavement);

  let t = frame.cameraPos.w;

  // Terrain-draped 3 Capture Zone Rings (perfectly conform to hills with zero clipping!)
  let blueCol = vec3<f32>(0.16, 0.74, 1.0);
  let redCol = vec3<f32>(1.0, 0.28, 0.22);
  let neutCol = vec3<f32>(0.88, 0.92, 0.96);

  for (var zi = 0u; zi < ${NUM_ZONES}u; zi++) {
    let zPR = frame.zonePosRad[zi];
    let zSt = frame.zoneState[zi];
    let rel = in.worldPos.xz - zPR.xz;
    let dist = length(rel);
    let rad = zPR.w;
    if (dist <= rad * 1.05) {
      let rNorm = dist / rad;
      let owner = zSt.x;
      let progress = zSt.y;
      let contesting = zSt.z;
      var zCol = neutCol;
      if (owner > -0.5 && owner < 0.5) { zCol = blueCol; }
      else if (owner > 0.5) { zCol = redCol; }

      let progCol = select(redCol, blueCol, progress >= 0.0);
      let absProg = abs(progress);
      let angle01 = (atan2(rel.y, rel.x) + 3.14159265) / 6.2831853;

      let outerBand = 1.0 - smoothstep(0.014, 0.046, abs(rNorm - 0.98));
      let dash = step(-0.2, sin(angle01 * 6.2831853 * 24.0 - t * 2.0));
      let innerBand = 1.0 - smoothstep(0.012, 0.036, abs(rNorm - 0.86));
      let inSweep = step(angle01, absProg);
      let tintFill = (1.0 - smoothstep(0.15, 0.98, rNorm)) * 0.20;

      var ringCol = mix(zCol, progCol, innerBand * inSweep);
      var ringAlpha = outerBand * (0.45 + 0.45 * dash) + innerBand * inSweep * 0.78 + tintFill;
      if (contesting > 0.5) {
        let flash = 0.5 + 0.5 * sin(t * 12.0);
        ringCol = mix(ringCol, vec3<f32>(1.0, 0.90, 0.22), flash * 0.75);
      }
      col = mix(col, ringCol, clamp(ringAlpha, 0.0, 0.88));
    }
  }

  col += blastLight(in.worldPos,N);
  col = applyFogOfWar(col, in.worldPos);
  col = applyFog(col, in.worldPos);
  return vec4<f32>(col, 1.0);
}
`;

export const PROPS_SHADER = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct VertIn {
  @location(0) pos: vec3<f32>,
  @location(1) norm: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) partTint: f32,
};

struct VertOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNorm: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) material: f32,
};

@vertex
fn vs_main(v: VertIn) -> VertOut {
  var out: VertOut;
  out.clipPos = frame.viewProj * vec4<f32>(v.pos, 1.0);
  out.worldPos = v.pos;
  out.worldNorm = normalize(v.norm);
  out.color = v.color;
  out.material = v.partTint;
  return out;
}

fn foliageNoise(p: vec3<f32>) -> f32 {
  let cell = floor(p);
  let q = fract(cell * vec3<f32>(0.1031,0.11369,0.13787));
  let q2 = q + vec3<f32>(dot(q,q.yzx + vec3<f32>(19.19)));
  return fract((q2.x+q2.y)*q2.z)-0.5;
}

@fragment
fn fs_main(in: VertOut) -> @location(0) vec4<f32> {
  let N = normalize(in.worldNorm);
  let L = normalize(frame.sunDir.xyz);
  let ndl = max(dot(N, L), 0.0);
  let hemi = mix(vec3<f32>(0.24, 0.27, 0.30), vec3<f32>(0.54, 0.62, 0.72), N.y * 0.5 + 0.5);
  var col = in.color * (hemi + vec3<f32>(1.05, 0.99, 0.88) * ndl * 0.98);
  let footprint = length(fwidth(in.worldPos));
  let detail = 1.0-smoothstep(0.08,0.55,footprint);
  if (in.material > 1.5) {
    let leafPatch = foliageNoise(in.worldPos*2.3);
    let fleck = foliageNoise(in.worldPos*10.0);
    col *= 1.0 + leafPatch*0.28 + detail*fleck*0.46;
    col += vec3<f32>(0.045,0.065,0.014)*max(0.0,leafPatch+fleck)*detail;
  } else if (in.material > 0.5) {
    col *= 1.0+0.55*detail*foliageNoise(in.worldPos*vec3<f32>(15.0,1.6,15.0));
  }
  col += blastLight(in.worldPos,N);
  col = applyFogOfWar(col, in.worldPos);
  col = applyFog(col, in.worldPos);
  return vec4<f32>(col, 1.0);
}
`;

export const UNIT_SHADER = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct VertIn {
  @location(0) pos: vec3<f32>,
  @location(1) norm: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) partTint: f32,

  // Per-instance RenderUnit (64 bytes)
  @location(4) posYaw: vec4<f32>,     // x, y, z, yaw
  @location(5) animStats: vec4<f32>,  // anim_yaw, pitch, hp_ratio, ammo_ratio
  @location(6) uMeta: vec4<f32>,      // kind, faction, flags, cargo_or_stride
  @location(7) extra: vec4<f32>,      // unit_id, ground_y, flash, recoil
};

struct VertOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNorm: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) emissive: vec3<f32>,
};

fn rotY(v: vec3<f32>, a: f32) -> vec3<f32> {
  let c = cos(a);
  let s = sin(a);
  return vec3<f32>(v.x * c - v.z * s, v.y, v.x * s + v.z * c);
}

fn rotZ(v: vec3<f32>, a: f32) -> vec3<f32> {
  let c = cos(a);
  let s = sin(a);
  return vec3<f32>(v.x * c - v.y * s, v.x * s + v.y * c, v.z);
}

@vertex
fn vs_main(v: VertIn) -> VertOut {
  var p = v.pos;
  var n = v.norm;

  let part = floor(v.partTint + 0.001);
  let tint = fract(v.partTint);
  let kind = floor(v.uMeta.x + 0.5);
  let flags = u32(max(v.uMeta.z, 0.0) + 0.5);
  let animYaw = v.animStats.x;
  let pitch = v.animStats.y;
  let cargoOrStride = v.uMeta.w;
  let wreck = v.extra.x < 0.0;
  let recoil = select(v.extra.w, 0.0, wreck);

  // Part animations
  if (part == 1.0) {
    if (kind == 0.0) {
      // Tank turret rotation + 120mm barrel recoil kickback
      p.x -= recoil * 0.65;
      p = rotY(p, animYaw);
      n = rotY(n, animYaw);
    } else if (kind == 7.0) {
      p = rotY(p, animYaw);
      n = rotY(n, animYaw);
    } else if (kind == 5.0) {
      // Mobile AA turret rotation
      p = rotY(p, animYaw);
      n = rotY(n, animYaw);
    } else if (kind == 6.0) {
      // 155mm Artillery turret rotation + elevated barrel recoil
      p.x -= recoil * 0.78;
      p.y -= recoil * 0.38;
      p = rotY(p, animYaw);
      n = rotY(n, animYaw);
    } else if (kind == 1.0 || kind == 2.0) {
      // Helicopter main rotor + mast radar spin
      p = rotY(p, animYaw);
      n = rotY(n, animYaw);
    } else if (kind == 4.0) {
      // Support vehicle SATCOM dish spin
      let radAngle = select(frame.cameraPos.w * 2.2, 0.6, wreck);
      p = rotY(p, radAngle);
      n = rotY(n, radAngle);
    }
  } else if (part == 2.0) {
    if (kind == 5.0) {
      // Mobile AA 360-deg top search radar spin around Y!
      let searchAngle = select(frame.cameraPos.w * 4.6, 1.3, wreck);
      p = rotY(p, searchAngle);
      n = rotY(n, searchAngle);
    } else {
      // Realistic tail rotor spin around tail pivot (Apache vs Black Hawk)
      let pivot = select(vec3<f32>(-7.75, 1.75, 0.36) * ${scale.apache[0]}, vec3<f32>(-8.85, 2.25, 0.40) * ${scale.blackHawk[0]}, kind > 1.5);
      let rel = p - pivot;
      p = pivot + rotZ(rel, animYaw * 1.9);
      n = rotZ(n, animYaw * 1.9);
    }
  } else if (kind == 3.0 && !wreck && part >= 8.0) {
    let soldier = floor(part/8.0)-1.0;
    let joint = part-(soldier+1.0)*8.0;
    let origin = select(select(-0.25,-2.1,soldier==3.0),1.85,soldier==0.0);
    let speed = v.extra.w;
    let motion = smoothstep(0.12,0.46,speed);
    let run = smoothstep(1.55,3.45,speed);
    let phase = cargoOrStride + soldier*2.21 + v.extra.x*0.43;
    let hip = vec3<f32>(origin,0.775,0.0);
    let bounce = motion*(abs(cos(phase))*mix(0.042,0.098,run)-0.038);
    if (joint > 0.5) {
      let cycle = phase + select(0.0,3.14159265,joint>3.5);
      let segment = (u32(joint)-1u)%3u;
      let swing = max(0.0,cos(cycle));
      let thigh = motion*(sin(cycle)*mix(0.44,0.69,run)+swing*0.26);
      let bend = -motion*(0.05+swing*mix(0.81,1.36,run));
      let knee = hip+vec3<f32>(0.036,-0.337,0.0);
      let ankle = hip+vec3<f32>(-0.012,-0.587,0.0);
      if (segment==2u) {
        let foot = -thigh-bend-0.29*swing*motion;
        p = ankle + rotZ(p-ankle,foot);
        n = rotZ(n,foot);
      }
      if (segment>=1u) {
        p = knee+rotZ(p-knee,bend);
        n = rotZ(n,bend);
      }
      p = hip+rotZ(p-hip,thigh);
      n = rotZ(n,thigh);
    } else {
      let lean = -motion*(0.045+run*0.17);
      p = hip+rotZ(p-hip,lean);
      n = rotZ(n,lean);
      p.z += 0.023*motion*sin(phase);
    }
    p.y = max(0.0,p.y+bounce);
  }

  // Forward pitch: helicopter nose-dip when flying AND ground vehicle hill-slope tilt!
  if (kind != 3.0) {
    p = rotZ(p, -pitch);
    n = rotZ(n, -pitch);
  }

  if (wreck) {
    let fall = smoothstep(0.0, 1.0, v.extra.w);
    let air = kind == 1.0 || kind == 2.0;
    if (kind == 3.0) {
      let angle = fall * 1.54;
      p = rotZ(p, angle);
      n = rotZ(n, angle);
      p.y += 0.22 * fall;
    } else {
      let roll = select(0.17*fall, min(1.12, v.uMeta.w*0.65), air);
      let rot = mat2x2<f32>(cos(roll), sin(roll), -sin(roll), cos(roll));
      let yz = rot * p.yz;
      let normal = rot * n.yz;
      p = vec3<f32>(p.x,yz.x,yz.y);
      n = vec3<f32>(n.x,normal.x,normal.y);
      if (kind == 0.0 && part == 1.0) {
        // Use wreck age so the arc freezes on pause and tracks simulation speed.
        let flight = clamp((cargoOrStride-0.14)/2.16,0.0,1.0);
        let bounce = clamp((cargoOrStride-2.3)/0.44,0.0,1.0);
        let spin = flight*4.3 + bounce*0.24;
        let pivot = vec3<f32>(0.0,1.95,0.0);
        p = rotY(p-pivot,spin)+pivot;
        n = rotY(n,spin);
        p.y += 31.0*flight*(1.0-flight)+2.0*bounce*(1.0-bounce)-0.42*flight;
        p.z += 1.25*flight;
      } else if (part == 1.0 || part == 2.0) {
        p.y += sin(v.extra.w*3.14159)*1.4 - 0.32*fall;
        p.z += 0.55*fall;
      }
      p.y = max(p.y * (1.0-0.27*fall), -0.2*fall);
    }
  }

  // World yaw orientation
  p = rotY(p, v.posYaw.w);
  n = rotY(n, v.posYaw.w);

  let worldPos = p + v.posYaw.xyz;

  // Authentic military base color with crisp tactical faction markings
  let fCol = factionColor(v.uMeta.y);
  var baseCol = mix(v.color, v.color * 0.22 + fCol * 0.86, tint);

  var emissive = vec3<f32>(0.0);
  if (part == 5.0) {
    if (cargoOrStride > 0.5) {
      baseCol = vec3<f32>(0.22, 1.0, 0.88);
      emissive = vec3<f32>(0.20, 0.88, 0.78);
    } else {
      baseCol = vec3<f32>(0.10, 0.14, 0.18);
    }
  }

  if (wreck) {
    let charred = vec3<f32>(0.065,0.052,0.045) + v.color * 0.24;
    baseCol = mix(baseCol,charred,smoothstep(0.0,0.55,cargoOrStride));
    emissive = vec3<f32>(0.62,0.105,0.012) * exp(-cargoOrStride*0.74);
  }
  // Combat hit flash, repair pulse, resupply pulse, selection highlight
  emissive += vec3<f32>(1.0, 0.76, 0.40) * v.extra.z * 0.90;
  if ((flags & 2u) != 0u) {
    emissive += vec3<f32>(0.10, 0.55, 0.28) * (0.5 + 0.5 * sin(frame.cameraPos.w * 8.0));
  }
  if ((flags & 4u) != 0u) {
    emissive += vec3<f32>(0.68, 0.48, 0.08) * (0.5 + 0.5 * cos(frame.cameraPos.w * 8.0));
  }
  if ((flags & 1u) != 0u) {
    emissive += vec3<f32>(0.07, 0.18, 0.26);
  }

  var out: VertOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldPos = worldPos;
  out.worldNorm = normalize(n);
  out.color = baseCol;
  out.emissive = emissive;
  return out;
}

@fragment
fn fs_main(in: VertOut) -> @location(0) vec4<f32> {
  let N = normalize(in.worldNorm);
  let L = normalize(frame.sunDir.xyz);
  let V = normalize(frame.cameraPos.xyz - in.worldPos);
  let H = normalize(L + V);

  let ndl = max(dot(N, L), 0.0);
  let spec = pow(max(dot(N, H), 0.0), 34.0) * 0.42;
  let rim = pow(max(1.0 - max(dot(N, V), 0.0), 0.0), 3.0) * 0.22;
  let hemi = mix(vec3<f32>(0.24, 0.27, 0.30), vec3<f32>(0.58, 0.66, 0.78), N.y * 0.5 + 0.5);

  var col = in.color * (hemi + vec3<f32>(1.06, 1.00, 0.90) * ndl * 0.98)
          + vec3<f32>(0.85, 0.92, 1.0) * (spec + rim)
          + in.emissive + blastLight(in.worldPos,N);

  col = applyFog(col, in.worldPos);
  return vec4<f32>(col, 1.0);
}
`;

/** Projected ground shadows + crisp selection rings + Support Vehicle logistics aura rings. */
export const GROUND_EFFECTS_SHADER = radius => /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct InstIn {
  @location(4) posYaw: vec4<f32>,
  @location(5) animStats: vec4<f32>,
  @location(6) uMeta: vec4<f32>,
  @location(7) extra: vec4<f32>,
};

struct VertOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) kind: f32,
  @location(2) flags: f32,
  @location(3) alt: f32,
  @location(4) faction: f32,
};

const supportRadius = ${radius.toFixed(6)};
const supportQuad = max(10.0, supportRadius + 1.0);

@vertex
fn vs_main(@builtin(vertex_index) vid: u32, inst: InstIn) -> VertOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0)
  );
  let uv = corners[vid];
  let kind = floor(inst.uMeta.x + 0.5);
  let flags = u32(max(inst.uMeta.z, 0.0) + 0.5);

  var quadRad = 8.5;
  if (kind == 4.0) {
    quadRad = supportQuad;
  } else if (kind == 1.0 || kind == 2.0) {
    quadRad = 11.5;
  } else if (kind == 3.0) {
    quadRad = 4.6;
  }
  if ((flags & 1u) != 0u) {
    quadRad = max(quadRad, 9.5);
  }

  let wy = inst.extra.y + 0.45;
  let worldPos = vec3<f32>(inst.posYaw.x + uv.x * quadRad, wy, inst.posYaw.z + uv.y * quadRad);

  var out: VertOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = uv;
  out.kind = kind;
  out.flags = inst.uMeta.z;
  out.alt = max(0.0, inst.posYaw.y - inst.extra.y);
  out.faction = inst.uMeta.y;
  return out;
}

@fragment
fn fs_main(in: VertOut) -> @location(0) vec4<f32> {
  let r = length(in.uv);
  if (r > 1.0) { discard; }

  let flags = u32(max(in.flags, 0.0) + 0.5);
  let isSel = (flags & 1u) != 0u;
  let isLeaving = (flags & 32u) != 0u;
  let isSupport = abs(in.kind - 4.0) < 0.5;

  var col = vec3<f32>(0.0);
  var alpha = 0.0;

  let shadowRad = select(0.58, 6.8 / supportQuad, isSupport);
  let shadowSoft = exp(-(r / shadowRad) * (r / shadowRad) * 2.2);
  let altFade = clamp(1.0 - in.alt * 0.015, 0.22, 0.62);
  alpha = max(alpha, shadowSoft * altFade);

  // Support Vehicle Logistics Aura Ring (hidden once supply is depleted & truck is leaving battle)
  if (isSupport && !isLeaving) {
    let ringDist = abs(r * supportQuad - supportRadius);
    let outerRing = 1.0 - smoothstep(0.3, 1.0, ringDist);
    let angle = atan2(in.uv.y, in.uv.x);
    let dash = step(0.0, sin(angle * 22.0 - frame.cameraPos.w * 2.4));
    let auraCol = mix(vec3<f32>(0.18, 0.95, 0.56), vec3<f32>(1.0, 0.80, 0.22), 0.5 + 0.5 * sin(frame.cameraPos.w * 3.0));
    let auraA = outerRing * (0.28 + 0.48 * dash) + (1.0 - smoothstep(0.18, 1.0, r * supportQuad / supportRadius)) * 0.05;
    if (auraA > 0.01) {
      col = mix(col, auraCol, clamp(auraA * 2.0, 0.0, 1.0));
      alpha = max(alpha, auraA);
    }
  }

  // Selection ring
  if (isSel) {
    let selRad = select(0.84, 8.7 / supportQuad, isSupport);
    let selW = select(0.08, 0.87 / supportQuad, isSupport);
    let selRing = 1.0 - smoothstep(selW * 0.25, selW, abs(r - selRad));
    let selCol = vec3<f32>(0.32, 1.0, 0.72);
    col = mix(col, selCol, selRing);
    alpha = max(alpha, selRing * 0.96);
  }

  if (alpha < 0.02) { discard; }
  return vec4<f32>(col, alpha);
}
`;

/** Tall 28m 3D Zone Command Pylons with rising capture progress beacon ring. */
export const ZONE_PYLON_SHADER = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct VertIn {
  @location(0) pos: vec3<f32>,
  @location(1) norm: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) partTint: f32,

  @location(4) posRad: vec4<f32>,
  @location(5) state: vec4<f32>,
};

struct VertOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) worldNorm: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) emissive: vec3<f32>,
};

@vertex
fn vs_main(v: VertIn) -> VertOut {
  var p = v.pos;
  let part = floor(v.partTint + 0.001);
  let owner = v.state.x;
  let progress = v.state.y;
  let absProg = abs(progress);

  let blueCol = vec3<f32>(0.18, 0.75, 1.0);
  let redCol = vec3<f32>(1.0, 0.30, 0.24);
  let neutCol = vec3<f32>(0.88, 0.92, 0.96);

  var zoneCol = neutCol;
  if (absProg > 0.05) {
    zoneCol = select(redCol, blueCol, progress > 0.0);
  }
  if (owner > -0.5 && owner < 0.5) { zoneCol = blueCol; }
  if (owner > 0.5) { zoneCol = redCol; }

  var col = v.color;
  var emissive = vec3<f32>(0.0);

  if (part == 1.0) {
    p.y += 3.2 + absProg * 21.8;
    col = zoneCol;
    emissive = zoneCol * 0.85;
  } else if (part == 2.0) {
    col = zoneCol;
    emissive = zoneCol * (0.55 + 0.45 * sin(frame.cameraPos.w * 5.0));
  }

  let worldPos = p + v.posRad.xyz;
  var out: VertOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.worldPos = worldPos;
  out.worldNorm = normalize(v.norm);
  out.color = col;
  out.emissive = emissive;
  return out;
}

@fragment
fn fs_main(in: VertOut) -> @location(0) vec4<f32> {
  let N = normalize(in.worldNorm);
  let L = normalize(frame.sunDir.xyz);
  let ndl = max(dot(N, L), 0.0);
  var col = in.color * (0.38 + ndl * 0.72) + in.emissive;
  col = applyFog(col, in.worldPos);
  return vec4<f32>(col, 1.0);
}
`;

/** High-Visibility Blazing Projectiles (Tank 120mm tracer shells, Heli Hydra rockets, Rifle/30mm tracers, AA missiles).
 *  Dynamically scales streak visibility with camera distance so EVERY shot pops across the 1 km battlefield! */
export const PROJECTILE_SHADER = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct VertIn {
  @location(0) pos: vec3<f32>,
  @location(1) norm: vec3<f32>,
  @location(2) color: vec3<f32>,
  @location(3) partTint: f32,

  @location(4) posScale: vec4<f32>,   // x, y, z, scale
  @location(5) velKind: vec4<f32>,    // vx, vy, vz, kind + faction*8
};

struct VertOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) color: vec3<f32>,
  @location(1) along: f32,
};

@vertex
fn vs_main(v: VertIn) -> VertOut {
  let vel = v.velKind.xyz;
  let spd = max(length(vel), 0.01);
  let fwd = vel / spd;
  let upRef = select(vec3<f32>(0.0, 1.0, 0.0), vec3<f32>(1.0, 0.0, 0.0), abs(fwd.y) > 0.95);
  let right = normalize(cross(upRef, fwd));
  let up = cross(fwd, right);

  let camDist = length(v.posScale.xyz - frame.cameraPos.xyz);
  let distBoost = clamp(camDist * 0.0042, 0.55, 2.2);
  let s = v.posScale.w * distBoost;

  // Flatten the bullet mesh to a hairline ribbon at every zoom level.
  if ((u32(v.velKind.w + 0.5) & 7u) == 2u) {
    let viewport = vec2<f32>(frame.camRight.w, frame.camUp.w);
    let center = frame.viewProj * vec4<f32>(v.posScale.xyz, 1.0);
    let axis = frame.viewProj * vec4<f32>(fwd, 0.0);
    let dir = (axis.xy * center.w - center.xy * axis.w) * viewport;
    let side = vec2<f32>(-dir.y, dir.x) / max(length(dir), 0.00001);
    let end = center + axis * (sign(v.pos.x) * 2.5);
    let offset = side * (sign(v.pos.y) * 0.8 * end.w) / viewport;
    var tracer: VertOut;
    tracer.clipPos = vec4<f32>(end.xy + offset, end.zw);
    tracer.color = vec3<f32>(1.0, 0.94, 0.42);
    tracer.along = select(0.0, 1.0, v.pos.x > 0.0);
    return tracer;
  }
  let streakWidth = 0.32;
  let worldPos = v.posScale.xyz
    + fwd * (v.pos.x * s * 1.25)
    + up * (v.pos.y * s * streakWidth)
    + right * (v.pos.z * s * streakWidth);

  let kf = u32(max(v.velKind.w, 0.0) + 0.5);
  let pkind = kf & 7u;
  let faction = f32(kf >> 3u);

  var col = vec3<f32>(1.0, 0.92, 0.45);
  if (pkind == 0u) {
    col = vec3<f32>(1.0, 0.78, 0.24); // Blazing 120mm tank cannon shell
  } else if (pkind == 1u) {
    col = vec3<f32>(1.0, 0.52, 0.16); // Apache Hydra rocket motor glow
  } else if (pkind == 3u) {
    col = vec3<f32>(0.42, 1.0, 0.96); // Mobile AA missile flare
  } else if (pkind == 4u) {
    col = vec3<f32>(1.0, 0.62, 0.14); // Massive 155mm Artillery HE shell!
  } else if (pkind == 5u) {
    col = vec3<f32>(0.45, 0.96, 1.0); // High-velocity 35mm AA flak tracer!
  } else if (pkind == 6u) {
    col = vec3<f32>(0.81,0.59,1.0);
  } else {
    col = mix(vec3<f32>(1.0, 0.96, 0.58), factionColor(faction), 0.35); // High-vis tracer burst
  }

  var out: VertOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.color = col;
  out.along = clamp(v.pos.x / 1.4 * 0.5 + 0.5, 0.0, 1.0);
  return out;
}

@fragment
fn fs_main(in: VertOut) -> @location(0) vec4<f32> {
  // White-hot tip grading into vivid tracer tail
  let hot = mix(in.color, vec3<f32>(1.0, 1.0, 0.95), in.along * 0.65);
  return vec4<f32>(hot, 1.0);
}
`;

/** Glowing Repair / Ammo Resupply / Airlift Hoist Beams. */
export const BEAM_SHADER = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct BeamInst {
  @location(4) startKind: vec4<f32>,
  @location(5) endAlpha: vec4<f32>,
};

struct VertOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) kind: f32,
  @location(2) alpha: f32,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32, b: BeamInst) -> VertOut {
  var uvs = array<vec2<f32>, 6>(
    vec2<f32>(0.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0)
  );
  let uv = uvs[vid];
  let p0 = b.startKind.xyz;
  let p1 = b.endAlpha.xyz;
  let base = mix(p0, p1, uv.x);
  let seg = normalize(p1 - p0 + vec3<f32>(0.0001));
  let toCam = normalize(frame.cameraPos.xyz - base);
  let side = normalize(cross(seg, toCam) + vec3<f32>(0.0, 0.001, 0.0));
  let width = 0.72;
  let worldPos = base + side * (uv.y * width);

  var out: VertOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = uv;
  // Pulse fire uses a beam instance, separate from moving bullet meshes.
  if (b.startKind.w == 3.0) {
    let viewport = vec2<f32>(frame.camRight.w,frame.camUp.w);
    let a = frame.viewProj * vec4<f32>(p0,1.0);
    let c = frame.viewProj * vec4<f32>(p1,1.0);
    let dir = (c.xy*a.w-a.xy*c.w)*viewport;
    let normal = vec2<f32>(-dir.y,dir.x)/max(length(dir),0.00001);
    let clip = mix(a,c,uv.x);
    let offset = normal*(uv.y*0.8*clip.w)/viewport;
    out.clipPos = vec4<f32>(clip.xy+offset,clip.zw);
  }
  out.kind = b.startKind.w;
  out.alpha = b.endAlpha.w;
  return out;
}

@fragment
fn fs_main(in: VertOut) -> @location(0) vec4<f32> {
  if (in.kind == 3.0) {
    return vec4<f32>(1.0,0.91,0.43+0.24*in.uv.x,0.88*in.alpha);
  }
  let core = 1.0 - abs(in.uv.y);
  let pulse = 0.65 + 0.35 * sin(in.uv.x * 20.0 - frame.cameraPos.w * 14.0);
  var col = vec3<f32>(0.2, 1.0, 0.55);
  if (in.kind > 0.5 && in.kind < 1.5) {
    col = vec3<f32>(1.0, 0.80, 0.22);
  } else if (in.kind >= 1.5) {
    col = vec3<f32>(0.25, 0.92, 1.0);
  }
  return vec4<f32>(col * (1.0 + core * 0.5), core * pulse * in.alpha);
}
`;

const CLOUD_NOISE = /* wgsl */ `
fn cloudHash(cell: vec2<f32>) -> f32 {
  var q = fract(vec3<f32>(cell.xyx) * 0.1031);
  q = q + vec3<f32>(dot(q,q.yzx+vec3<f32>(33.33)));
  return fract((q.x+q.y)*q.z);
}

fn cloudNoise(p: vec2<f32>) -> f32 {
  let i=floor(p);
  let f=fract(p);
  let u=f*f*(vec2<f32>(3.0)-2.0*f);
  return mix(mix(cloudHash(i),cloudHash(i+vec2<f32>(1.,0.)),u.x),
             mix(cloudHash(i+vec2<f32>(0.,1.)),cloudHash(i+vec2<f32>(1.)),u.x),u.y);
}

`;

export const BLAST_SHADER = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}
${CLOUD_NOISE}
struct BlastIn {
  @location(4) centerRadius: vec4<f32>,
  @location(5) vectorKind: vec4<f32>,
  @location(6) state: vec4<f32>,
};
struct BlastOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) @interpolate(flat) params: vec4<f32>,
};
@vertex
fn vs_main(@builtin(vertex_index) vid: u32, v: BlastIn) -> BlastOut {
  var corners=array<vec2<f32>,6>(vec2f(-1,-1),vec2f(1,-1),vec2f(1,1),
    vec2f(-1,-1),vec2f(1,1),vec2f(-1,1));
  let uv=corners[vid];
  let r=v.centerRadius.w;
  let center=v.centerRadius.xyz;
  let axis=v.vectorKind.xyz;
  let kind=v.vectorKind.w;
  var p=center;
  if (kind==2.) {
    let along=uv.x*.5+.5;
    let side=normalize(cross(axis,frame.cameraPos.xyz-center)+vec3f(.0001));
    p+=axis*along+side*uv.y*r*(1.1-along);
  } else if (kind==3.) {
    let tangent=normalize(cross(axis,vec3f(0.,1.,.1)));
    let bitangent=normalize(cross(axis,tangent));
    let width=tangent*cos(v.state.z)+bitangent*sin(v.state.z);
    p+=r*(uv.x*axis+uv.y*width*(.36+.17*uv.x));
  } else {
    let stretch=select(1.,.58,kind==1.);
    p+=r*(frame.camRight.xyz*uv.x+frame.camUp.xyz*uv.y*stretch);
  }
  var o: BlastOut;
  o.pos=frame.viewProj*vec4f(p,1.);
  o.uv=uv;
  o.params=vec4f(v.state.xyz,kind);
  return o;
}
@fragment
fn fs_main(in: BlastOut) -> @location(0) vec4f {
  let uv=in.uv;
  let alpha=in.params.x;
  let heat=in.params.y;
  let phase=in.params.z;
  let kind=in.params.w;
  if (kind==2.) {
    let h=.5-.5*uv.x;
    return vec4f(1.,.28+.69*h,.05+.57*h*h,alpha*h);
  }
  if (kind==3.) {
    let edge=smoothstep(.71,1.,abs(uv.y));
    return vec4f(vec3f(.045,.034,.033)+vec3f(1.,.38,.07)*heat*(.18+edge),alpha);
  }
  let d=length(uv);
  if (d>1.) {discard;}
  if (kind==4.) {
    return vec4f(1.,.57+.42*exp(-18.*d*d),.13+.7*exp(-29.*d*d),alpha*exp(-5.*d*d));
  }
  let p=uv*2.6+vec2f(phase,phase*.6);
  let n=.51*cloudNoise(p)+.28*cloudNoise(p*2.14)+.14*cloudNoise(p*4.6)+.07*cloudNoise(p*9.2);
  let density=1.-smoothstep(.28,1.,d+.83*(.5-n));
  if (kind==1.) {
    return vec4f(vec3f(.69,.54,.38)*(.56+n),density*alpha);
  }
  if (kind==5.) {
    let earth=mix(vec3f(.085,.052,.035),vec3f(.48,.34,.21),n*n+.15*uv.y);
    return vec4f(earth,density*alpha);
  }
  let hot=clamp(heat*1.25+.95*(n-.5)-.54*d,0.,1.);
  let soot=vec3f(.055,.047,.046)+vec3f(.18,.17,.16)*n*(1.+uv.y);
  let red=mix(soot,vec3f(.91,.14,.016),smoothstep(.04,.44,hot));
  let amber=mix(red,vec3f(1.,.63,.06),smoothstep(.4,.78,hot));
  let col=mix(amber,vec3f(1.,.98,.74),smoothstep(.74,1.,hot));
  return vec4f(col,alpha*density);
}
`;

/** Soft radial billboard particles (muzzle blasts, rocket smoke contrails, explosions). */
export const PARTICLE_SHADER = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct PartInst {
  @location(4) posSize: vec4<f32>,
  @location(5) colAlpha: vec4<f32>,
};

struct VertOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) colAlpha: vec4<f32>,
  @location(2) cloud: vec3<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32, p: PartInst) -> VertOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0)
  );
  let uv = corners[vid];
  let radius = abs(p.posSize.w);
  let flattened = select(1.0, 0.35 + 0.55 * abs(frame.camUp.y - 1.0), p.colAlpha.a < 0.0);
  let worldPos = p.posSize.xyz
    + frame.camRight.xyz * (uv.x * radius)
    + frame.camUp.xyz * (uv.y * radius * flattened);

  var out: VertOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = uv;
  out.colAlpha = p.colAlpha;
  out.cloud = vec3<f32>(p.posSize.xz * 0.12, p.posSize.w);
  return out;
}

${CLOUD_NOISE}
@fragment
fn fs_main(in: VertOut) -> @location(0) vec4<f32> {
  let d = length(in.uv);
  if (d > 1.0) { discard; }
  if (in.cloud.z < 0.0) {
    let p = in.uv*2.8 + in.cloud.xy;
    let n = 0.62*cloudNoise(p) + 0.26*cloudNoise(p*2.17) + 0.12*cloudNoise(p*5.3);
    let density = (1.0-smoothstep(0.06,0.99,d + (0.5-n)*0.52)) * (0.38+0.86*n);
    let shade = 0.82 + 0.39*n + 0.18*in.uv.y;
    return vec4<f32>(in.colAlpha.rgb*shade, density*abs(in.colAlpha.a));
  }
  let soft = pow(max(1.0 - d, 0.0), 1.55);
  return vec4<f32>(in.colAlpha.rgb, soft * in.colAlpha.a * 0.92);
}
`;

/** 3D Distance-Scaled Billboarded HP + Ammo + Transport Cargo Bars. */
export const UNIT_BAR_SHADER = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct InstIn {
  @location(4) posYaw: vec4<f32>,
  @location(5) animStats: vec4<f32>,
  @location(6) uMeta: vec4<f32>,
  @location(7) extra: vec4<f32>,
};

struct VertOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) hpAmmo: vec2<f32>,
  @location(2) uMeta: vec4<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32, inst: InstIn) -> VertOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 0.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(0.0, 0.0), vec2<f32>(1.0, 1.0), vec2<f32>(0.0, 1.0)
  );
  let uv = corners[vid];
  let kind = floor(inst.uMeta.x + 0.5);

  var yOff = 5.0;
  if (kind == 1.0 || kind == 2.0) { yOff = 5.8; }
  else if (kind == 3.0) { yOff = select(3.0, 10.0, (u32(inst.uMeta.z) & 64u) != 0u); }
  else if (kind == 4.0) { yOff = 5.2; }
  else if (kind == 5.0 || kind == 6.0) { yOff = 5.7; }

  let camDist = length(inst.posYaw.xyz - frame.cameraPos.xyz);
  let distScale = clamp(camDist * 0.0058, 0.85, 2.8);
  let barW = select(3.7, 4.5, kind == 0.0 || kind == 2.0) * distScale;
  let barH = 0.825 * distScale;

  let center = inst.posYaw.xyz + vec3<f32>(0.0, yOff, 0.0);
  let worldPos = center
    + frame.camRight.xyz * ((uv.x - 0.5) * barW)
    + frame.camUp.xyz * ((uv.y - 0.5) * barH);

  var out: VertOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = uv;
  out.hpAmmo = inst.animStats.zw;
  out.uMeta = inst.uMeta;
  return out;
}

@fragment
fn fs_main(in: VertOut) -> @location(0) vec4<f32> {
  let u = in.uv.x;
  let v = in.uv.y;
  let kind = floor(in.uMeta.x + 0.5);
  let faction = in.uMeta.y;
  let flags = u32(max(in.uMeta.z, 0.0) + 0.5);
  let cargo = in.uMeta.w;
  let hp = in.hpAmmo.x;
  let ammo = in.hpAmmo.y;

  let isSel = (flags & 1u) != 0u;
  if (u < 0.025 || u > 0.975 || v < 0.06 || v > 0.94) {
    let bCol = select(vec3<f32>(0.06, 0.09, 0.14), vec3<f32>(0.35, 1.0, 0.75), isSel);
    return vec4<f32>(bCol, 0.88);
  }

  let innerU = (u - 0.025) / 0.95;

  if (v > 0.50) {
    if (innerU <= hp) {
      let hpCol = mix(
        mix(vec3<f32>(1.0, 0.25, 0.22), vec3<f32>(0.20, 0.92, 0.45), smoothstep(0.25, 0.75, hp)),
        factionColor(faction),
        0.20
      );
      return vec4<f32>(hpCol, 0.96);
    }
    return vec4<f32>(0.08, 0.10, 0.14, 0.78);
  }

  if (v > 0.42) {
    return vec4<f32>(0.04, 0.06, 0.10, 0.88);
  }

  if (kind == 2.0 && cargo > 0.5) {
    let slot = floor(innerU * 4.0);
    let slotFrac = fract(innerU * 4.0);
    if (slotFrac > 0.12 && slotFrac < 0.88 && slot < cargo) {
      return vec4<f32>(0.22, 0.96, 1.0, 0.96);
    }
    return vec4<f32>(0.08, 0.12, 0.18, 0.78);
  }

  let isSupport = abs(kind - 4.0) < 0.5;
  let isLeaving = (flags & 32u) != 0u;
  if (isSupport && isLeaving) {
    let blink = 0.35 + 0.65 * (0.5 + 0.5 * sin(frame.cameraPos.w * 10.0));
    return vec4<f32>(vec3<f32>(1.0, 0.52, 0.14) * blink, 0.90);
  }
  if (innerU <= ammo) {
    var aCol = select(vec3<f32>(0.98, 0.76, 0.20), vec3<f32>(0.22, 0.90, 0.65), isSupport);
    if ((!isSupport && ammo < 0.25) || (isSupport && ammo < 0.20)) {
      let blink = 0.5 + 0.5 * sin(frame.cameraPos.w * 12.0);
      aCol = mix(vec3<f32>(1.0, 0.24, 0.18), aCol, blink);
    }
    return vec4<f32>(aCol, 0.96);
  }
  return vec4<f32>(0.08, 0.10, 0.14, 0.78);
}
`;

/** Animated expanding ground waypoint pings. */
export const PING_SHADER = /* wgsl */ `
${FRAME_UNIFORMS_WGSL}

struct PingInst {
  @location(4) posAge: vec4<f32>,
  @location(5) colorKind: vec4<f32>,
};

struct VertOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec3<f32>,
  @location(2) age: f32,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32, p: PingInst) -> VertOut {
  var corners = array<vec2<f32>, 6>(
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0),
    vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0)
  );
  let uv = corners[vid];
  let rad = mix(2.5, p.colorKind.w, p.posAge.w);
  let worldPos = vec3<f32>(p.posAge.x + uv.x * rad, p.posAge.y + 0.9, p.posAge.z + uv.y * rad);

  var out: VertOut;
  out.clipPos = frame.viewProj * vec4<f32>(worldPos, 1.0);
  out.uv = uv;
  out.color = p.colorKind.rgb;
  out.age = p.posAge.w;
  return out;
}

@fragment
fn fs_main(in: VertOut) -> @location(0) vec4<f32> {
  let r = length(in.uv);
  if (r > 1.0) { discard; }
  let ring = 1.0 - smoothstep(0.03, 0.14, abs(r - 0.82));
  let fade = (1.0 - in.age) * (1.0 - in.age);
  let a = ring * fade;
  if (a < 0.02) { discard; }
  return vec4<f32>(in.color, a);
}
`;

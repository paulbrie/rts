import {MAP_HALF, MAP_SIZE, MAP_NAME, fogCell} from './battlefield.js';
import {neighborhoods,villageSprites} from './buildings.js';
import {createDestruction, drawDestruction, BLAST_STRIDE} from './destruction.js';
import {createCraters} from './craters.js';
import {forestSprites} from './trees.js';
import { projectToScreen } from './math.js';
// Pure WebGPU 3D Renderer (Zero intermediary libraries)
// Features: 4-layer mipmapped procedural GPU terrain textures, terrain-draped zone rings,
// static GPURenderBundle, 4x MSAA + depth24plus, zero-copy Rust WASM instance uploads,
// high-visibility projectile tracers, and graceful Canvas2D fallback.

import {
  buildAntiAirMesh,
  buildArtilleryMesh,
  buildStrykerMesh,
  buildAttackHeliMesh,
  buildEnvironmentPropsMesh,
  buildBuildingMesh,
  buildInfantryMesh,
  buildProjectileMesh,
  buildPylonMesh,
  buildStaticWorldMesh,
  buildSupportVehicleMesh,
  buildTankMesh,
  buildTransportHeliMesh,
} from './meshes.js';
import {
  BLAST_SHADER,
  BEAM_SHADER,
  GROUND_EFFECTS_SHADER,
  PARTICLE_SHADER,
  PING_SHADER,
  PROJECTILE_SHADER,
  PROPS_SHADER,
  TERRAIN_SHADER,
  UNIT_BAR_SHADER,
  UNIT_SHADER,
  ZONE_PYLON_SHADER,
} from './shaders.js';
import { createTerrainTextureArray } from './textures.js';
import {
  BEAM_STRIDE_FLOATS,
  MAX_BEAMS,
  MAX_PARTICLES,
  MAX_PROJECTILES,
  MAX_UNITS,
  NUM_ZONES,
  PARTICLE_STRIDE_FLOATS,
  PROJ_STRIDE_FLOATS,
  UNIT_STRIDE_FLOATS,
  ZONE_STRIDE_FLOATS,
} from './wasm-bridge.js';

const SAMPLE_COUNT = 4;
const DEPTH_FORMAT = 'depth24plus';
const MAX_PINGS = 16;
const FRAME_UNIFORM_FLOATS = 36 + NUM_ZONES*8 + 16;

const MESH_VERTEX_LAYOUT = {
  arrayStride: 40,
  stepMode: 'vertex',
  attributes: [
    { shaderLocation: 0, offset: 0, format: 'float32x3' },
    { shaderLocation: 1, offset: 12, format: 'float32x3' },
    { shaderLocation: 2, offset: 24, format: 'float32x3' },
    { shaderLocation: 3, offset: 36, format: 'float32' },
  ],
};

const UNIT_INSTANCE_LAYOUT = {
  arrayStride: UNIT_STRIDE_FLOATS * 4,
  stepMode: 'instance',
  attributes: [
    { shaderLocation: 4, offset: 0, format: 'float32x4' },
    { shaderLocation: 5, offset: 16, format: 'float32x4' },
    { shaderLocation: 6, offset: 32, format: 'float32x4' },
    { shaderLocation: 7, offset: 48, format: 'float32x4' },
  ],
};

const TWO_VEC4_INSTANCE_LAYOUT = {
  arrayStride: 32,
  stepMode: 'instance',
  attributes: [
    { shaderLocation: 4, offset: 0, format: 'float32x4' },
    { shaderLocation: 5, offset: 16, format: 'float32x4' },
  ],
};

export async function createRenderer(canvas, terrainHeightFn, obstacles, onStatus, supportRadius = 16) {
  if ('gpu' in navigator) {
    try {
      const timed = async (promise,stage) => {
        onStatus?.('Starting WebGPU · '+stage);
        let timer;
        try {
          return await Promise.race([promise,new Promise((_,reject)=>{
            timer=setTimeout(()=>reject(Error('GPU timeout during '+stage)),stage==='pipelines'?30000:10000);
          })]);
        } finally { clearTimeout(timer); }
      };
      const adapter = await timed(navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }), 'adapter');
      if (adapter) {
        const device = await timed(adapter.requestDevice(), 'device');
        const format = navigator.gpu.getPreferredCanvasFormat();
        const gpuRenderer = await timed(initWebGPURenderer(canvas, device, format, terrainHeightFn, obstacles, onStatus, supportRadius), 'pipelines');
        if (gpuRenderer) {
          onStatus?.('WebGPU 3D · '+MAP_NAME+' · Rust');
          return gpuRenderer;
        }
      }
    } catch (err) {
      console.warn('WebGPU init failed, using tactical fallback renderer:', err);
    }
  }
  onStatus?.('Tactical 2.5D · '+MAP_NAME);
  return createFallbackRenderer(canvas,obstacles,terrainHeightFn);
}

async function initWebGPURenderer(canvas, device, format, terrainHeightFn, obstacles, onStatus, supportRadius = 16) {
  device.pushErrorScope('out-of-memory');
  device.pushErrorScope('validation');

  // Shared @group(0) camera + lighting + zone uniforms + live 64x64 Fog of War texture
  const frameBindGroupLayout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform' },
      },
      {
        binding: 1,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'float', viewDimension: '2d' },
      },
      {
        binding: 2,
        visibility: GPUShaderStage.FRAGMENT,
        sampler: { type: 'filtering' },
      },
    ],
  });
  const sharedPipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [frameBindGroupLayout],
  });

  // @group(1) for Textured Terrain: 2D Texture Array + Anisotropic Sampler
  const terrainTexBindGroupLayout = device.createBindGroupLayout({
    entries: [
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {sampleType:'float'} },
      {
        binding: 0,
        visibility: GPUShaderStage.FRAGMENT,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      {
        binding: 1,
        visibility: GPUShaderStage.FRAGMENT,
        sampler: { type: 'filtering' },
      },
    ],
  });
  const terrainPipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [frameBindGroupLayout, terrainTexBindGroupLayout],
  });

  const frameUniformBuffer = device.createBuffer({
    size: FRAME_UNIFORM_FLOATS * 4,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });

  // Live 64x64 Fog of War GPU texture updated directly from Rust WASM memory
  const fogTexture = device.createTexture({
    size: [64, 64, 1],
    format: 'r8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  const fogSampler = device.createSampler({
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    magFilter: 'linear',
    minFilter: 'linear',
  });

  const frameBindGroup = device.createBindGroup({
    layout: frameBindGroupLayout,
    entries: [
      { binding: 0, resource: { buffer: frameUniformBuffer } },
      { binding: 1, resource: fogTexture.createView() },
      { binding: 2, resource: fogSampler },
    ],
  });

  // Generate & upload 4-layer mipmapped procedural terrain textures
  const terrainTex = createTerrainTextureArray(device);
  const craters=createCraters(device);
  const terrainTexBindGroup = device.createBindGroup({
    layout: terrainTexBindGroupLayout,
    entries: [
      { binding: 0, resource: terrainTex.view },
      { binding: 1, resource: terrainTex.sampler },
      { binding: 2, resource: craters.view },
    ],
  });

  const uploadMesh = (mesh) => {
    const vb = device.createBuffer({
      size: mesh.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(vb, 0, mesh.vertices);
    const ib = device.createBuffer({
      size: mesh.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(ib, 0, mesh.indices);
    return { vb, ib, indexCount: mesh.indexCount };
  };

  const ground = buildStaticWorldMesh(terrainHeightFn);
  const blocks=neighborhoods(obstacles);
  ground.setPaths(blocks.paths);
  const terrainMesh = uploadMesh(ground);
  const uploadGround = (offset,data)=>device.queue.writeBuffer(terrainMesh.vb,offset,data);
  let applied = 0;
  function resetGround(){
    if(applied){
      ground.deform(0,0,MAP_HALF);
      uploadGround(0,ground.vertices);
      applied=0;
    }
    craters.clear();
  }
  let propsMesh = uploadMesh(buildEnvironmentPropsMesh(terrainHeightFn, obstacles,false));
  // Cache small groups so a hit never regenerates the entire forest or town.
  function villageMeshes(lots){
    const chunks=[];
    for(let i=0;i<lots.length;i+=8){
      const group=lots.slice(i,i+8);
      chunks.push({group,mesh:uploadMesh(buildBuildingMesh(group))});
    }
    return chunks;
  }
  let villages=villageMeshes(blocks.lots);
  function updateBuildings(stages){
    if(!stages)return;
    let changed=false;
    for(const chunk of villages){
      if(!chunk.group.some(lot=>stages[lot.id]!==lot.stage))continue;
      for(const lot of chunk.group)lot.stage=stages[lot.id];
      chunk.mesh.vb.destroy();
      chunk.mesh.ib.destroy();
      chunk.mesh=uploadMesh(buildBuildingMesh(chunk.group));
      changed=true;
    }
    if(changed)staticWorldBundle=recordMap();
  }
  const pylonMesh = uploadMesh(buildPylonMesh());
  const projMesh = uploadMesh(buildProjectileMesh());
  const unitMeshes = [
    uploadMesh(buildTankMesh()),
    uploadMesh(buildAttackHeliMesh()),
    uploadMesh(buildTransportHeliMesh()),
    uploadMesh(buildInfantryMesh()),
    uploadMesh(buildSupportVehicleMesh()),
    uploadMesh(buildAntiAirMesh()),
    uploadMesh(buildArtilleryMesh()),
    uploadMesh(buildStrykerMesh()),
  ];

  const makeInstBuf = (floats) =>
    device.createBuffer({
      size: floats * 4,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });

  const unitInstBuf = makeInstBuf(MAX_UNITS * UNIT_STRIDE_FLOATS);
  let wreckBuffer;
  const projInstBuf = makeInstBuf(MAX_PROJECTILES * PROJ_STRIDE_FLOATS);
  const blast=createDestruction();
  const blastBuf=makeInstBuf(blast.data.length);
  const partInstBuf = makeInstBuf(MAX_PARTICLES * PARTICLE_STRIDE_FLOATS);
  const beamInstBuf = makeInstBuf(MAX_BEAMS * BEAM_STRIDE_FLOATS);
  const zoneInstBuf = makeInstBuf(NUM_ZONES * ZONE_STRIDE_FLOATS);
  const pingInstBuf = makeInstBuf(MAX_PINGS * 8);

  const alphaBlend = {
    color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  };
  const additiveBlend = {
    color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
  };

  const makePipeline = (
    code,
    buffers,
    { layout = sharedPipelineLayout, cull = 'back', depthWrite = true, blend = undefined, depthCompare = 'less' } = {},
  ) => {
    const mod = device.createShaderModule({ code });
    return device.createRenderPipeline({
      layout,
      vertex: { module: mod, entryPoint: 'vs_main', buffers },
      fragment: {
        module: mod,
        entryPoint: 'fs_main',
        targets: [{ format, blend }],
      },
      primitive: { topology: 'triangle-list', cullMode: cull },
      depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: depthWrite, depthCompare },
      multisample: { count: SAMPLE_COUNT },
    });
  };

  const terrainPipeline = makePipeline(TERRAIN_SHADER, [MESH_VERTEX_LAYOUT], {
    layout: terrainPipelineLayout,
    cull: 'back',
  });
  const propsPipeline = makePipeline(PROPS_SHADER, [MESH_VERTEX_LAYOUT], { cull: 'none' });
  const unitPipeline = makePipeline(UNIT_SHADER, [MESH_VERTEX_LAYOUT, UNIT_INSTANCE_LAYOUT], { cull: 'none' });
  const pylonPipeline = makePipeline(ZONE_PYLON_SHADER, [MESH_VERTEX_LAYOUT, TWO_VEC4_INSTANCE_LAYOUT], { cull: 'none' });
  const projPipeline = makePipeline(PROJECTILE_SHADER, [MESH_VERTEX_LAYOUT, TWO_VEC4_INSTANCE_LAYOUT], { cull: 'none' });

  const groundFxPipeline = makePipeline(GROUND_EFFECTS_SHADER(supportRadius), [UNIT_INSTANCE_LAYOUT], {
    cull: 'none',
    depthWrite: false,
    blend: alphaBlend,
  });
  const pingPipeline = makePipeline(PING_SHADER, [TWO_VEC4_INSTANCE_LAYOUT], {
    cull: 'none',
    depthWrite: false,
    blend: additiveBlend,
  });
  const beamPipeline = makePipeline(BEAM_SHADER, [TWO_VEC4_INSTANCE_LAYOUT], {
    cull: 'none',
    depthWrite: false,
    blend: additiveBlend,
  });
  const blastPipeline = makePipeline(BLAST_SHADER, [{
    arrayStride: BLAST_STRIDE*4, stepMode:'instance', attributes:UNIT_INSTANCE_LAYOUT.attributes.slice(0,3),
  }], {cull:'none',depthWrite:false,blend:alphaBlend});
  const particlePipeline = makePipeline(PARTICLE_SHADER, [TWO_VEC4_INSTANCE_LAYOUT], {
    cull: 'none',
    depthWrite: false,
    blend: alphaBlend,
  });
  const barPipeline = makePipeline(UNIT_BAR_SHADER, [UNIT_INSTANCE_LAYOUT], {
    cull: 'none',
    depthWrite: false,
    depthCompare: 'always',
    blend: alphaBlend,
  });

  // Record static 1 km x 1 km textured terrain + HQ FOBs + forest/boulders ONCE into a GPURenderBundle!
  function recordMap(){
    const bundleEncoder = device.createRenderBundleEncoder({
      colorFormats: [format],
      depthStencilFormat: DEPTH_FORMAT,
      sampleCount: SAMPLE_COUNT,
    });
    bundleEncoder.setBindGroup(0, frameBindGroup);
    bundleEncoder.setPipeline(terrainPipeline);
    bundleEncoder.setBindGroup(1, terrainTexBindGroup);
    bundleEncoder.setVertexBuffer(0, terrainMesh.vb);
    bundleEncoder.setIndexBuffer(terrainMesh.ib, 'uint32');
    bundleEncoder.drawIndexed(terrainMesh.indexCount);

    bundleEncoder.setPipeline(propsPipeline);
    bundleEncoder.setVertexBuffer(0, propsMesh.vb);
    bundleEncoder.setIndexBuffer(propsMesh.ib, 'uint32');
    bundleEncoder.drawIndexed(propsMesh.indexCount);
    for(const {mesh} of villages){
      bundleEncoder.setVertexBuffer(0,mesh.vb);
      bundleEncoder.setIndexBuffer(mesh.ib,'uint32');
      bundleEncoder.drawIndexed(mesh.indexCount);
    }
    return bundleEncoder.finish();
  }
  let staticWorldBundle = recordMap();

  const valErr = await device.popErrorScope();
  const oomErr = await device.popErrorScope();
  if (valErr || oomErr) {
    console.error('WebGPU setup error:', valErr?.message || oomErr?.message);
    device.destroy();
    return null;
  }

  const context = canvas.getContext('webgpu');
  if (!context) {
    device.destroy();
    return null;
  }
  context.configure({ device, format, alphaMode: 'opaque' });

  let msaaTexture = null;
  let depthTexture = null;
  let texW = 0;
  let texH = 0;
  let active = true;

  device.addEventListener('uncapturederror', (e) => {
    console.error('WebGPU uncaptured error:', e.error?.message);
  });
  device.lost.then((info) => {
    if (info.reason !== 'destroyed') {
      active = false;
      onStatus?.(`WebGPU device lost (${info.reason})`);
    }
  });

  const frameData = new Float32Array(FRAME_UNIFORM_FLOATS);
  const pingBuffer = new Float32Array(MAX_PINGS * 8);
  const visibleBeams = new Float32Array(MAX_BEAMS * BEAM_STRIDE_FLOATS);

  function ensureAttachments(w, h) {
    if (w === texW && h === texH && msaaTexture && depthTexture) return;
    texW = Math.max(1, w);
    texH = Math.max(1, h);
    msaaTexture?.destroy();
    depthTexture?.destroy();
    msaaTexture = device.createTexture({
      size: [texW, texH],
      sampleCount: SAMPLE_COUNT,
      format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    depthTexture = device.createTexture({
      size: [texW, texH],
      sampleCount: SAMPLE_COUNT,
      format: DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  return {
    backend: 'webgpu',
    replaceMap(obstacles){
      resetGround();
      propsMesh.vb.destroy();
      propsMesh.ib.destroy();
      for(const {mesh} of villages){mesh.vb.destroy();mesh.ib.destroy();}
      const next=neighborhoods(obstacles);
      villages=villageMeshes(next.lots);
      ground.setPaths(next.paths);
      uploadGround(0,ground.vertices);
      propsMesh=uploadMesh(buildEnvironmentPropsMesh(terrainHeightFn,obstacles,false));
      staticWorldBundle=recordMap();
    },
    render(camera, simViews, hud, pings, timeSec, fogEnabled = true) {
      if (!active) return;
      updateBuildings(simViews.buildingStages);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ensureAttachments(w, h);
      const hits=simViews.craters;
      if(hits.length<applied)resetGround();
      for(;applied<hits.length;applied+=4)
        ground.deform(hits[applied],hits[applied+2],hits[applied+3],uploadGround);
      craters.update(hits);

      // Update FrameUniforms (camera, sun, horizon atmosphere, and terrain-draped zones!)
      frameData.set(camera.viewProj, 0);
      frameData[16] = camera.eye[0];
      frameData[17] = camera.eye[1];
      frameData[18] = camera.eye[2];
      frameData[19] = timeSec;
      frameData[20] = camera.right[0];
      frameData[21] = camera.right[1];
      frameData[22] = camera.right[2];
      frameData[23] = canvas.clientWidth || w;
      frameData[24] = camera.up[0];
      frameData[25] = camera.up[1];
      frameData[26] = camera.up[2];
      frameData[27] = canvas.clientHeight || h;
      // Crisp sunlit highland directional light + sunDir.w = fogEnabled flag
      frameData[28] = 0.58;
      frameData[29] = 0.72;
      frameData[30] = 0.38;
      frameData[31] = fogEnabled ? 1.0 : 0.0;
      // Realistic atmospheric haze matching clear mountain-sky backdrop
      frameData[32] = 0.34;
      frameData[33] = 0.46;
      frameData[34] = 0.58;
      frameData[35] = 1.0;

      // Pack zones directly into FrameUniforms for terrain-draped capture rings!
      const z = simViews.zones;
      for (let i = 0; i < NUM_ZONES; i++) {
        const zo = i * ZONE_STRIDE_FLOATS;
        const posDst = 36 + i * 4;
        const stDst = 36 + NUM_ZONES*4 + i * 4;
        frameData[posDst] = z[zo];
        frameData[posDst + 1] = z[zo + 1];
        frameData[posDst + 2] = z[zo + 2];
        frameData[posDst + 3] = camera.onboard ? -1 : z[zo + 3];
        frameData[stDst] = z[zo + 4];
        frameData[stDst + 1] = z[zo + 5];
        frameData[stDst + 2] = z[zo + 6];
        frameData[stDst + 3] = z[zo + 7];
      }
      const burstCount=blast.update(simViews.wrecks,simViews.impacts);
      frameData.set(blast.lights,36+NUM_ZONES*8);
      if(burstCount)device.queue.writeBuffer(blastBuf,0,blast.data,0,burstCount*BLAST_STRIDE);
      device.queue.writeBuffer(frameUniformBuffer, 0, frameData);

      // Upload live 64x64 Fog of War grid (4 KB zero-copy from WASM linear memory)
      if (simViews.fog) {
        device.queue.writeTexture(
          { texture: fogTexture },
          simViews.fog,
          { bytesPerRow: 64, rowsPerImage: 64 },
          [64, 64, 1],
        );
      }

      // Zero-copy uploads directly from Rust WASM linear memory
      const unitCount = hud.renderUnitTotal;
      if (unitCount > 0) {
        device.queue.writeBuffer(
          unitInstBuf,
          0,
          simViews.units.buffer,
          simViews.units.byteOffset,
          unitCount * UNIT_STRIDE_FLOATS * 4,
        );
      }
      const projCount = hud.renderProjCount;
      if (projCount > 0) {
        device.queue.writeBuffer(
          projInstBuf,
          0,
          simViews.projectiles.buffer,
          simViews.projectiles.byteOffset,
          projCount * PROJ_STRIDE_FLOATS * 4,
        );
      }
      const partCount = hud.renderParticleCount;
      if (partCount > 0) {
        device.queue.writeBuffer(
          partInstBuf,
          0,
          simViews.particles.buffer,
          simViews.particles.byteOffset,
          partCount * PARTICLE_STRIDE_FLOATS * 4,
        );
      }
      let beams = simViews.beams;
      let beamCount = hud.renderBeamCount;
      if ((camera.onboard || hud.selectedCount === 1) && beamCount) {
        // Don't reveal a distant repair or pickup through its visual effect.
        const visible = (x, z) => {
          const col = Math.floor((x + MAP_HALF) * 64 / MAP_SIZE);
          const row = Math.floor((z + MAP_HALF) * 64 / MAP_SIZE);
          return simViews.fog[row * 64 + col] >= 200;
        };
        let written = 0;
        for (let i = 0; i < beamCount; i++) {
          const o = i * BEAM_STRIDE_FLOATS;
          if (!visible(beams[o], beams[o+2]) || !visible(beams[o+4], beams[o+6])) continue;
          visibleBeams.set(beams.subarray(o, o + BEAM_STRIDE_FLOATS), written * BEAM_STRIDE_FLOATS);
          written++;
        }
        beams = visibleBeams;
        beamCount = written;
      }
      if (beamCount > 0) {
        device.queue.writeBuffer(
          beamInstBuf,
          0,
          beams.buffer,
          beams.byteOffset,
          beamCount * BEAM_STRIDE_FLOATS * 4,
        );
      }
      device.queue.writeBuffer(
        zoneInstBuf,
        0,
        simViews.zones.buffer,
        simViews.zones.byteOffset,
        NUM_ZONES * ZONE_STRIDE_FLOATS * 4,
      );

      const pingCount = Math.min(pings.length, MAX_PINGS);
      if (pingCount > 0) {
        for (let i = 0; i < pingCount; i++) {
          const p = pings[i];
          const o = i * 8;
          pingBuffer[o] = p.x;
          pingBuffer[o + 1] = p.y;
          pingBuffer[o + 2] = p.z;
          pingBuffer[o + 3] = p.age;
          pingBuffer[o + 4] = p.r;
          pingBuffer[o + 5] = p.g;
          pingBuffer[o + 6] = p.b;
          pingBuffer[o + 7] = p.maxRad;
        }
        device.queue.writeBuffer(pingInstBuf, 0, pingBuffer, 0, pingCount * 8);
      }

      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: msaaTexture.createView(),
            resolveTarget: context.getCurrentTexture().createView(),
            clearValue: { r: 0.34, g: 0.46, b: 0.58, a: 1.0 },
            loadOp: 'clear',
            storeOp: 'discard',
          },
        ],
        depthStencilAttachment: {
          view: depthTexture.createView(),
          depthClearValue: 1.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });

      // 1. Replay static 1 km x 1 km textured hills + FOBs + pine forests via GPURenderBundle!
      pass.executeBundles([staticWorldBundle]);

      // 2. Capture Zone 3D Pylons
      pass.setPipeline(pylonPipeline);
      pass.setBindGroup(0, frameBindGroup);
      pass.setVertexBuffer(0, pylonMesh.vb);
      pass.setVertexBuffer(1, zoneInstBuf);
      pass.setIndexBuffer(pylonMesh.ib, 'uint32');
      if(!camera.onboard)pass.drawIndexed(pylonMesh.indexCount, NUM_ZONES);

      // 3. Instanced Realistic 3D Units (all 8 unit categories)
      if (unitCount > 0) {
        pass.setPipeline(unitPipeline);
        pass.setBindGroup(0, frameBindGroup);
        for (let k = 0; k < unitMeshes.length; k++) {
          const cnt = hud.kindCounts[k];
          if (cnt <= 0) continue;
          const offBytes = hud.kindOffsets[k] * UNIT_STRIDE_FLOATS * 4;
          const m = unitMeshes[k];
          pass.setVertexBuffer(0, m.vb);
          pass.setVertexBuffer(1, unitInstBuf, offBytes);
          pass.setIndexBuffer(m.ib, 'uint32');
          if(camera.onboard && k!==0 && k===camera.onboard.kind){
            // Exclude the camera owner without changing the selection or unit list.
            let index=0;
            while(index<cnt && simViews.units[(hud.kindOffsets[k]+index)*UNIT_STRIDE_FLOATS+12]!==camera.onboard.id)index++;
            if(index)pass.drawIndexed(m.indexCount,index);
            if(index+1<cnt)pass.drawIndexed(m.indexCount,cnt-index-1,0,0,index+1);
          }else pass.drawIndexed(m.indexCount,cnt);
        }
      }

      // Wrecks use the original meshes but never the live picking or bar buffers.
      const wrecks = simViews.wrecks;
      if (wrecks.length) {
        if (!wreckBuffer || wreckBuffer.size < wrecks.byteLength) {
          wreckBuffer?.destroy();
          wreckBuffer = makeInstBuf(Math.max(1024, wrecks.length * 2));
        }
        device.queue.writeBuffer(wreckBuffer,0,wrecks);
        pass.setPipeline(unitPipeline);
        pass.setBindGroup(0,frameBindGroup);
        for(let i=0;i<wrecks.length;) {
          const kind=wrecks[i+8], mesh=unitMeshes[kind], start=i;
          do { i+=UNIT_STRIDE_FLOATS; } while(i<wrecks.length && wrecks[i+8]===kind);
          pass.setVertexBuffer(0,mesh.vb);
          pass.setVertexBuffer(1,wreckBuffer,start*4);
          pass.setIndexBuffer(mesh.ib,'uint32');
          pass.drawIndexed(mesh.indexCount,(i-start)/UNIT_STRIDE_FLOATS);
        }
      }

      // 4. High-Visibility Blazing Projectiles (shells, rockets, tracers, AA missiles)
      if (projCount > 0) {
        pass.setPipeline(projPipeline);
        pass.setBindGroup(0, frameBindGroup);
        pass.setVertexBuffer(0, projMesh.vb);
        pass.setVertexBuffer(1, projInstBuf);
        pass.setIndexBuffer(projMesh.ib, 'uint32');
        pass.drawIndexed(projMesh.indexCount, projCount);
      }

      // 5. Shadows, Selection Rings, Support Vehicle Auras, Waypoint Pings
      if (!camera.onboard && unitCount > 0) {
        pass.setPipeline(groundFxPipeline);
        pass.setBindGroup(0, frameBindGroup);
        pass.setVertexBuffer(0, unitInstBuf);
        pass.draw(6, unitCount);
      }

      if (!camera.onboard && pingCount > 0) {
        pass.setPipeline(pingPipeline);
        pass.setBindGroup(0, frameBindGroup);
        pass.setVertexBuffer(0, pingInstBuf);
        pass.draw(6, pingCount);
      }

      // 6. Logistics & Airlift Beams
      if (beamCount > 0) {
        pass.setPipeline(beamPipeline);
        pass.setBindGroup(0, frameBindGroup);
        pass.setVertexBuffer(0, beamInstBuf);
        pass.draw(6, beamCount);
      }

      // 7. Muzzle Blasts, Smoke Contrails & Explosions
      if (partCount > 0) {
        pass.setPipeline(particlePipeline);
        pass.setBindGroup(0, frameBindGroup);
        pass.setVertexBuffer(0, partInstBuf);
        pass.draw(6, partCount);
      }

      if(burstCount){
        pass.setPipeline(blastPipeline);
        pass.setBindGroup(0,frameBindGroup);
        pass.setVertexBuffer(0,blastBuf);
        pass.draw(6,burstCount);
      }

      // 8. 3D Billboarded HP + Ammo + Cargo Bars
      if (!camera.onboard && unitCount > 0) {
        pass.setPipeline(barPipeline);
        pass.setBindGroup(0, frameBindGroup);
        pass.setVertexBuffer(0, unitInstBuf);
        pass.draw(6, unitCount);
      }

      pass.end();
      device.queue.submit([encoder.finish()]);
    },
  };
}

// Draw the same foreground geometry on machines without WebGPU. Cache
// local triangles and project them relative to the onboard camera each frame.
function canvasTurret(){
  const {vertices:v,indices}=buildTankMesh();
  const triangles=[];
  const points=new Array(v.length/10);
  for(let i=0;i<indices.length;i+=3){
    const a=indices[i],k=a*10;
    if(Math.floor(v[k+9])!==1)continue;
    const light=.64+Math.max(0,.7*v[k+4]-.25*v[k+3]);
    const rgb=[6,7,8].map(c=>Math.round(255*v[k+c]*light));
    triangles.push({a,b:indices[i+1],c:indices[i+2],color:'rgb('+rgb.join(',')+')'});
  }
  return (ctx,project,u,o)=>{
    const cy=Math.cos(u[o+3]),sy=Math.sin(u[o+3]);
    const ct=Math.cos(u[o+4]),st=Math.sin(u[o+4]);
    const cp=Math.cos(-u[o+5]),sp=Math.sin(-u[o+5]);
    for(let k=0;k<v.length;k+=10){
      if(Math.floor(v[k+9])!==1)continue;
      const x=v[k]-.65*u[o+15],y=v[k+1],z=v[k+2];
      const tx=x*ct-z*st,tz=x*st+z*ct;
      const px=tx*cp-y*sp;
      const p=project(u[o]+px*cy-tz*sy,u[o+1]+tx*sp+y*cp,u[o+2]+px*sy+tz*cy);
      points[k/10]=p&&p.z>=0&&p.z<=1?p:null;
    }
    const visible=[];
    for(const t of triangles){
      const a=points[t.a],b=points[t.b],c=points[t.c];
      if(!a||!b||!c)continue;
      t.depth=a.z+b.z+c.z;
      visible.push(t);
    }
    visible.sort((a,b)=>b.depth-a.depth);
    for(const t of visible){
      const a=points[t.a],b=points[t.b],c=points[t.c];
      ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.lineTo(c.x,c.y);
      ctx.closePath();ctx.fillStyle=t.color;ctx.fill();
    }
  };
}

/** Graceful 2.5D Canvas fallback when WebGPU is unavailable. */
function createFallbackRenderer(canvas,obstacles,terrainHeightFn) {
  const blast=createDestruction();
  let turret;
  let forest=forestSprites(obstacles),village=villageSprites(obstacles,terrainHeightFn);
  const ctx = canvas.getContext('2d');
  return {
    backend: 'canvas2d-fallback',
    replaceMap(obstacles){forest=forestSprites(obstacles);village=villageSprites(obstacles,terrainHeightFn);},
    render(camera, simViews, hud) {
      if (!ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
      const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.fillStyle = '#0e1726';
      ctx.fillRect(0, 0, w, h);

      const project = (x,y,z) => projectToScreen(camera.viewProj,x,y,z,w,h);
      const visible = p => p && p.z>=0 && p.z<=1;
      const z = simViews.zones;
      for (let i = 0; !camera.onboard && i < NUM_ZONES; i++) {
        const o = i * ZONE_STRIDE_FLOATS;
        const owner = Math.round(z[o + 4]);
        ctx.strokeStyle = owner === 0 ? '#29a8ff' : owner === 1 ? '#ff4a42' : '#cfd8e3';
        ctx.lineWidth = 3;
        ctx.beginPath();
        for(let j=0;j<=48;j++){
          const a=j*Math.PI/24;
          const p=project(z[o]+Math.cos(a)*z[o+3],z[o+1],z[o+2]+Math.sin(a)*z[o+3]);
          if(visible(p))ctx.lineTo(p.x,p.y);
        }
        ctx.stroke();
      }

      const marks=simViews.craters;
      for(let i=0;i<marks.length;i+=4){
        const x=marks[i],y=marks[i+1],z=marks[i+2],r=marks[i+3];
        const c=project(x,terrainHeightFn(x,z),z);
        const a=project(x+r,terrainHeightFn(x+r,z),z),b=project(x,terrainHeightFn(x,z+r),z+r);
        if(!visible(c)||!a||!b)continue;
        ctx.save();
        ctx.transform(a.x-c.x,a.y-c.y,b.x-c.x,b.y-c.y,c.x,c.y);
        const g=ctx.createRadialGradient(0,0,0,0,0,1.6);
        g.addColorStop(0,'#190f0a');g.addColorStop(.42,'#30241c');
        g.addColorStop(.55,'#967855');g.addColorStop(1,'#63412600');
        ctx.fillStyle=g;ctx.fillRect(-1.6,-1.6,3.2,3.2);ctx.restore();
      }
      village(ctx,project,simViews.buildingStages);
      forest(ctx,project);
      const dead=simViews.wrecks;
      for(let i=0;i<dead.length;i+=16){
        const p=project(dead[i],dead[i+1],dead[i+2]);
        if(!visible(p))continue;
        ctx.save();
        ctx.translate(p.x,p.y);
        ctx.rotate(dead[i+3]+dead[i+15]*0.7);
        ctx.scale(dpr,dpr);
        ctx.fillStyle='#382f2a';
        ctx.strokeStyle='#897768';
        ctx.fillRect(-6,-3,12,6);
        ctx.strokeRect(-6,-3,12,6);
        ctx.save();
        ctx.fillStyle='#11161e';
        if(dead[i+8]===0){
          const age=dead[i+11];
          const flight=Math.min(1,Math.max(0,(age-.14)/2.16));
          const bounce=Math.min(1,Math.max(0,(age-2.3)/.44));
          const lift=31*flight*(1-flight)+2*bounce*(1-bounce);
          const top=project(dead[i],dead[i+1]+lift,dead[i+2]);
          if(top){
            ctx.setTransform(dpr,0,0,dpr,top.x,top.y);
            ctx.rotate(dead[i+3]+dead[i+4]+flight*4.3+bounce*.24);
            ctx.fillRect(2,-.6,6,1.2);
          }
        }
        ctx.fillRect(-3,-2,6,4);
        ctx.restore();
        if(dead[i+14]>0){
          ctx.fillStyle='rgba(255,155,43,'+dead[i+14]+')';
          ctx.beginPath();ctx.arc(0,0,16*(1-dead[i+14])+4,0,Math.PI*2);ctx.fill();
        }
        ctx.restore();
      }
      const u = simViews.units;
      for (let i = 0; i < hud.renderUnitTotal; i++) {
        const o = i * UNIT_STRIDE_FLOATS;
        if(camera.onboard?.id===u[o+12])continue;
        const pos=project(u[o],u[o+1]+1,u[o+2]);
        if(!visible(pos))continue;
        const ux=pos.x, uy=pos.y;
        const faction = u[o + 9];
        const flags = Math.round(u[o + 10]);
        ctx.fillStyle = faction < 0.5 ? '#29a8ff' : '#ff4a42';
        ctx.beginPath();
        if(u[o+8]===3){
          const angle=u[o+3], c=Math.cos(angle), s=Math.sin(angle);
          for(const [dx,dz] of [[1.85,0],[-.25,-1.75],[-.25,1.75],[-2.1,.15]]){
            const x=u[o]+dx*c-dz*s, z=u[o+2]+dx*s+dz*c, y=u[o+1];
            const torso=project(x,y+1,z);
            if(!visible(torso))continue;
            const step=(flags&16)?Math.sin(u[o+11]+dx+dz)*Math.min(.62,.33+u[o+15]*.07):0;
            ctx.strokeStyle=ctx.fillStyle;ctx.lineWidth=1.45*dpr;
            ctx.beginPath();
            for(const side of [-1,1]){
              const foot=project(x+side*(c*step-s*.14),y,z+side*(s*step+c*.14));
              if(visible(foot)){ctx.moveTo(torso.x,torso.y);ctx.lineTo(foot.x,foot.y)}
            }
            ctx.stroke();
            ctx.beginPath();ctx.arc(torso.x,torso.y,1.65*dpr,0,Math.PI*2);ctx.fill();
          }
        } else {
          ctx.arc(ux, uy, 5, 0, Math.PI * 2);
          ctx.fill();
        }
        if (flags & 1) {
          ctx.strokeStyle = '#4ef5a8';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(ux, uy, 9, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      const shots=simViews.projectiles;
      ctx.save();
      ctx.lineWidth=0.8*dpr;
      ctx.strokeStyle='#fff59a';
      ctx.beginPath();
      const beams=simViews.beams;
      for(let i=0;i<hud.renderBeamCount*BEAM_STRIDE_FLOATS;i+=BEAM_STRIDE_FLOATS){
        if(beams[i+3]!==3)continue;
        const seen=o=>simViews.fog[fogCell(beams[o],beams[o+2])]>=200;
        if((camera.onboard||hud.selectedCount===1) && (!seen(i)||!seen(i+4)))continue;
        const a=project(beams[i],beams[i+1],beams[i+2]);
        const b=project(beams[i+4],beams[i+5],beams[i+6]);
        if(!visible(a)||!visible(b))continue;
        ctx.moveTo(a.x,a.y);
        ctx.lineTo(b.x,b.y);
      }
      for(let i=0;i<hud.renderProjCount*PROJ_STRIDE_FLOATS;i+=PROJ_STRIDE_FLOATS){
        const style=shots[i+7]&7;
        if(style!==2 && style!==6)continue;
        const vx=shots[i+4],vy=shots[i+5],vz=shots[i+6];
        const t=2.5/Math.max(0.01,Math.hypot(vx,vy,vz));
        const a=project(shots[i]-vx*t,shots[i+1]-vy*t,shots[i+2]-vz*t);
        const b=project(shots[i]+vx*t,shots[i+1]+vy*t,shots[i+2]+vz*t);
        if(!visible(a)||!visible(b))continue;
        if(style===6){
          ctx.fillStyle='#eddcff';
          ctx.fillRect(b.x-1.5*dpr,b.y-1.5*dpr,3*dpr,3*dpr);
        }
        ctx.moveTo(a.x,a.y);
        ctx.lineTo(b.x,b.y);
      }
      ctx.stroke();
      ctx.restore();
      const particles=simViews.particles;
      for(let i=0;i<hud.renderParticleCount*8;i+=8){
        const p=project(particles[i],particles[i+1],particles[i+2]);
        if(!visible(p))continue;
        const cloud=particles[i+3]<0, mist=particles[i+7]<0;
        const size=Math.abs(particles[i+3]);
        const edge=cloud && project(particles[i]+size,particles[i+1],particles[i+2]);
        const radius=Math.max(1,edge?Math.hypot(edge.x-p.x,edge.y-p.y):size*dpr);
        ctx.save();
        ctx.translate(p.x,p.y);
        if(mist)ctx.scale(1,.55);
        const color=Array.from(particles.subarray(i+4,i+7),v=>Math.round(v*255)).join(',');
        const g=ctx.createRadialGradient(0,0,0,0,0,radius);
        g.addColorStop(0,'rgba('+color+','+Math.abs(particles[i+7])+')');
        g.addColorStop(1,'rgba('+color+',0)');
        ctx.fillStyle=g;ctx.fillRect(-radius,-radius,radius*2,radius*2);
        ctx.restore();
      }
      drawDestruction(ctx,blast,simViews.wrecks,project,dpr,simViews.impacts);
      if(camera.onboard?.kind===0){
        turret??=canvasTurret();
        turret(ctx,project,u,camera.onboard.offset);
      }
    },
  };
}

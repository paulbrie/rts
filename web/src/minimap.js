import {MAP_SIZE,MAP_HALF,HQ_X,ZONE_NAMES} from './battlefield.js';
import {unitRanges} from './range-rings.js';
import {onPavement} from './city.js';
// Interactive 2D Tactical Minimap for the 1 km x 1 km Hills Battlefield (shaded relief + contour lines).

import { NUM_ZONES, UNIT_STRIDE_FLOATS, ZONE_STRIDE_FLOATS } from './wasm-bridge.js';


const ZONE_LABELS = ZONE_NAMES.map(name=>name[0]);

export function createMinimap(canvas, terrainHeightFn, camera, sim, addPing) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;

  // Pre-render topographic shaded-relief 1 km x 1 km heightmap
  const bgCanvas = document.createElement('canvas');
  bgCanvas.width = W;
  bgCanvas.height = H;
  const bgCtx = bgCanvas.getContext('2d');
  const img = bgCtx.createImageData(W, H);
  const step = (MAP_HALF * 2) / W;

  for (let py = 0; py < H; py++) {
    const wz = ((py / H) * 2 - 1) * MAP_HALF;
    for (let px = 0; px < W; px++) {
      const wx = ((px / W) * 2 - 1) * MAP_HALF;
      const h = terrainHeightFn(wx, wz);
      const hR = terrainHeightFn(wx + step, wz);
      const hU = terrainHeightFn(wx, wz + step);
      const shade = Math.max(0.6, Math.min(1.35, 1.0 + ((h - hR) * 0.65 + (h - hU) * 0.45) * 0.14));

      let r, g, b;
      const t = Math.max(0, Math.min(1, h / 55));
      r = Math.round((36 + t * 72) * shade);
      g = Math.round((56 + t * 58) * shade);
      b = Math.round((38 + t * 50) * shade);
      // Subtle 10m topo contour ring
      const frac = ((h * 0.1) % 1 + 1) % 1;
      if (frac < 0.09) {
        r = Math.round(r * 0.82);
        g = Math.round(g * 0.82);
        b = Math.round(b * 0.82);
      }
      if (onPavement(wx,wz)) {
        r=133; g=137; b=139;
      }
      const idx = (py * W + px) * 4;
      img.data[idx] = Math.min(255, r);
      img.data[idx + 1] = Math.min(255, g);
      img.data[idx + 2] = Math.min(255, b);
      img.data[idx + 3] = 255;
    }
  }
  bgCtx.putImageData(img, 0, 0);

  // 200m NATO grid lines
  bgCtx.strokeStyle = 'rgba(200, 225, 245, 0.14)';
  bgCtx.lineWidth = 1;
  for (let i = 1; i < 5; i++) {
    const p = (i / 5) * W;
    bgCtx.beginPath();
    bgCtx.moveTo(p, 0);
    bgCtx.lineTo(p, H);
    bgCtx.moveTo(0, p);
    bgCtx.lineTo(W, p);
    bgCtx.stroke();
  }

  const worldToMap = (wx, wz) => [
    ((wx + MAP_HALF) / (MAP_HALF * 2)) * W,
    ((wz + MAP_HALF) / (MAP_HALF * 2)) * H,
  ];
  const mapToWorld = (mx, my) => [
    (mx / W) * MAP_HALF * 2 - MAP_HALF,
    (my / H) * MAP_HALF * 2 - MAP_HALF,
  ];

  let dragging = false;
  const moveCameraFromEvent = (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * W;
    const my = ((e.clientY - rect.top) / rect.height) * H;
    const [wx, wz] = mapToWorld(mx, my);
    camera.focus(wx, wz);
  };

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    const rect = canvas.getBoundingClientRect();
    const mx = ((e.clientX - rect.left) / rect.width) * W;
    const my = ((e.clientY - rect.top) / rect.height) * H;
    const [wx, wz] = mapToWorld(mx, my);
    if (e.button === 2) {
      sim.orderMove(wx, wz, e.altKey, e.shiftKey);
      addPing(wx, terrainHeightFn(wx, wz), wz, [0.30, 0.95, 0.65], 18.0);
    } else if (e.button === 0) {
      dragging = true;
      camera.focus(wx, wz);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (dragging) moveCameraFromEvent(e);
  });
  window.addEventListener('pointerup', () => {
    dragging = false;
  });

  // Offscreen 64x64 canvas for smooth bilinear Fog of War overlay on the minimap
  const fogCanvas = document.createElement('canvas');
  fogCanvas.width = 64;
  fogCanvas.height = 64;
  const fogCtx = fogCanvas.getContext('2d');
  const fogImg = fogCtx.createImageData(64, 64);

  return {
    draw(simViews, hud, fogEnabled = true) {
      ctx.drawImage(bgCanvas, 0, 0);
      const forest=simViews.forests;
      ctx.fillStyle='#174b28c9';
      ctx.strokeStyle='#89cd84';
      ctx.lineWidth=1;
      for(let i=0;i<forest.length;i+=3){
        const [x,y]=worldToMap(forest[i],forest[i+1]);
        ctx.beginPath();
        ctx.arc(x,y,forest[i+2]*W/MAP_SIZE,0,Math.PI*2);
        ctx.fill();
        ctx.stroke();
      }

      // Overlay live Fog of War shading onto minimap terrain
      if (fogEnabled && simViews.fog) {
        const f = simViews.fog;
        const d = fogImg.data;
        for (let i = 0; i < 4096; i++) {
          const vis = f[i];
          const o = i * 4;
          d[o] = 6;
          d[o + 1] = 12;
          d[o + 2] = 22;
          // 0 (shroud) -> 0.78 dark, 112 (explored) -> 0.44 dim, 255 (visible) -> 0.0 clear!
          d[o + 3] = vis >= 240 ? 0 : Math.round((1 - vis / 255) * 200);
        }
        fogCtx.putImageData(fogImg, 0, 0);
        ctx.save();
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(fogCanvas, 0, 0, W, H);
        ctx.restore();
      }

      // HQ FOB markers at (-HQ_X, 0) and (+HQ_X, 0)
      const [bx, by] = worldToMap(-HQ_X, 0);
      const [rx, ry] = worldToMap(HQ_X, 0);
      ctx.fillStyle = 'rgba(41, 168, 255, 0.40)';
      ctx.fillRect(bx - 5, by - 9, 10, 18);
      ctx.fillStyle = 'rgba(255, 74, 66, 0.40)';
      ctx.fillRect(rx - 5, ry - 9, 10, 18);

      // 3 Capture Zones
      const z = simViews.zones;
      for (let i = 0; i < NUM_ZONES; i++) {
        const o = i * ZONE_STRIDE_FLOATS;
        const [zx, zy] = worldToMap(z[o], z[o + 2]);
        const rad = (z[o + 3] / (MAP_HALF * 2)) * W;
        const owner = Math.round(z[o + 4]);
        const col = owner === 0 ? '#29a8ff' : owner === 1 ? '#ff4a42' : '#eef4fa';

        ctx.fillStyle =
          owner === 0
            ? 'rgba(41, 168, 255, 0.24)'
            : owner === 1
            ? 'rgba(255, 74, 66, 0.24)'
            : 'rgba(230, 240, 250, 0.14)';
        ctx.beginPath();
        ctx.arc(zx, zy, rad, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = col;
        ctx.lineWidth = 1.6;
        ctx.stroke();

        ctx.fillStyle = '#fff';
        ctx.font = '700 10px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(ZONE_LABELS[i], zx, zy);
      }

      // Units
      const u = simViews.units;
      for (let i = 0; i < hud.renderUnitTotal; i++) {
        const o = i * UNIT_STRIDE_FLOATS;
        const [ux, uy] = worldToMap(u[o], u[o + 2]);
        const kind = Math.round(u[o + 8]);
        const faction = Math.round(u[o + 9]);
        const flags = Math.round(u[o + 10]);
        if(hud.selectedCount===1 && u[o+12]===hud.selectedPrimaryId){
          ctx.save();
          for(const {radius,color,dash} of unitRanges(sim,kind)){
            if(!radius)continue;
            ctx.beginPath();
            ctx.ellipse(ux,uy,radius*W/MAP_SIZE,radius*H/MAP_SIZE,0,0,2*Math.PI);
            ctx.setLineDash(dash.length?[4,3]:[]);
            ctx.strokeStyle=color;ctx.lineWidth=1.25;ctx.stroke();
          }
          ctx.restore();
        }

        ctx.fillStyle = faction === 0 ? '#38bdf8' : '#ff554d';
        if (kind === 0) {
          ctx.fillRect(ux - 2.6, uy - 2.6, 5.2, 5.2);
        } else if (kind === 1 || kind === 2) {
          ctx.beginPath();
          ctx.moveTo(ux, uy - 3.6);
          ctx.lineTo(ux + 3.2, uy);
          ctx.lineTo(ux, uy + 3.6);
          ctx.lineTo(ux - 3.2, uy);
          ctx.closePath();
          ctx.fill();
        } else if (kind === 4) {
          ctx.fillStyle = faction === 0 ? '#34d399' : '#fb923c';
          ctx.fillRect(ux - 2.2, uy - 2.2, 4.4, 4.4);
        } else if (kind === 5) {
          // Mobile AA radar triangle
          ctx.fillStyle = faction === 0 ? '#67e8f9' : '#fda4af';
          ctx.beginPath();
          ctx.moveTo(ux, uy - 3.6);
          ctx.lineTo(ux + 3.4, uy + 2.8);
          ctx.lineTo(ux - 3.4, uy + 2.8);
          ctx.closePath();
          ctx.fill();
        } else if (kind === 7) {
          ctx.fillRect(ux-4,uy-2.5,8,5);
          ctx.fillStyle='#162635';
          ctx.fillRect(ux-2,uy-1,4,2);
        } else if (kind === 6) {
          // 155mm Artillery bold square with bright rim
          ctx.fillStyle = faction === 0 ? '#60a5fa' : '#f87171';
          ctx.fillRect(ux - 3.0, uy - 3.0, 6.0, 6.0);
          ctx.strokeStyle = '#fde68a';
          ctx.lineWidth = 1.0;
          ctx.strokeRect(ux - 3.0, uy - 3.0, 6.0, 6.0);
        } else {
          ctx.beginPath();
          ctx.arc(ux, uy, 2.0, 0, Math.PI * 2);
          ctx.fill();
        }

        if (flags & 1) {
          ctx.strokeStyle = '#6ee7b7';
          ctx.lineWidth = 1.2;
          ctx.strokeRect(ux - 4, uy - 4, 8, 8);
        }
      }

      // Camera view reticle
      const [cx, cy] = worldToMap(camera.targetX, camera.targetZ);
      const boxW = Math.max(14, (camera.distance / MAP_SIZE) * W * 1.15);
      const boxH = boxW * 0.62;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(cx - boxW * 0.5, cy - boxH * 0.5, boxW, boxH);
    },
  };
}

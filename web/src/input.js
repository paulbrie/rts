import {MAP_KM} from './battlefield.js';
// RTS Mouse & Keyboard controller: click/marquee selection, smart orders, airlift embark/unload, camera pan/orbit.

import { projectToScreen } from './math.js';
import { UNIT_STRIDE_FLOATS } from './wasm-bridge.js';

export function setupInput({ canvas, marqueeEl, camera, sim, addPing, onModeChange, onToast, onProduce, onVehicleView, onExitView }) {
  const keys = new Set();
  let attackMoveMode = false;
  let unloadMode = false;

  let draggingSelect = false;
  let draggingOrbit = false;
  let draggingPan = false;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let lastClickTime = 0;
  let lastClickedKind = -1;
  let lastClickedId = -1;

  const setSpecialMode = (mode) => {
    attackMoveMode = mode === 'attack';
    unloadMode = mode === 'unload';
    canvas.style.cursor = attackMoveMode
      ? 'crosshair'
      : unloadMode
      ? 'cell'
      : 'default';
    onModeChange?.(mode);
  };

  function getCanvasCoords(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      w: rect.width,
      h: rect.height,
    };
  }

  /** Pick closest visible unit to screen pixel (sx, sy) using Rust render_units buffer. */
  function pickUnitAt(sx, sy, w, h) {
    const views = sim.views();
    const hud = sim.readHud();
    const u = views.units;
    let best = null;
    let bestDist = 28; // pixels

    for (let i = 0; i < hud.renderUnitTotal; i++) {
      const o = i * UNIT_STRIDE_FLOATS;
      const wx = u[o];
      const wy = u[o + 1] + ((u[o+10] & 64) ? 6 : 1);
      const wz = u[o + 2];
      const proj = projectToScreen(camera.viewProj, wx, wy, wz, w, h);
      if (!proj || proj.z < 0 || proj.z > 1) continue;
      const d = Math.hypot(proj.x - sx, proj.y - sy);
      if (d < bestDist) {
        bestDist = d;
        best = {
          id: Math.round(u[o + 12]),
          kind: Math.round(u[o + 8]),
          faction: Math.round(u[o + 9]),
          x: wx,
          y: u[o + 1],
          z: wz,
        };
      }
    }
    return best;
  }

  function attackUnit(hit) {
    if (sim.orderAttackUnit(hit.id)) {
      addPing(hit.x, sim.terrainHeight(hit.x, hit.z), hit.z, [1.0, 0.28, 0.24], 15.0);
    } else {
      onToast?.([1,2].includes(hit.kind)
        ? 'Only Mobile AA can attack helicopters'
        : 'Selected units cannot attack this target');
    }
  }

  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('pointerdown', (e) => {
    if (e.target !== canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const { x, y, w, h } = getCanvasCoords(e);
    startX = lastX = x;
    startY = lastY = y;
    if(camera.onboard)return;

    // Middle mouse or Alt+Left = orbit/pan
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      draggingOrbit = true;
      return;
    }

    // Left click
    if (e.button === 0) {
      if (attackMoveMode) {
        const hit = pickUnitAt(x, y, w, h);
        if (hit && hit.faction === 1) {
          attackUnit(hit);
        } else {
          const pt = camera.pickTerrain(x, y, w, h, sim.terrainHeight);
          sim.orderMove(pt.x, pt.z, true, e.shiftKey);
          addPing(pt.x, pt.y, pt.z, [1.0, 0.45, 0.22], 18.0);
        }
        setSpecialMode(null);
        return;
      }

      if (unloadMode) {
        const pt = camera.pickTerrain(x, y, w, h, sim.terrainHeight);
        sim.orderUnload(true, pt.x, pt.z);
        addPing(pt.x, pt.y, pt.z, [0.22, 0.96, 1.0], 20.0);
        onToast?.('Transport moving to drop zone');
        setSpecialMode(null);
        return;
      }

      draggingSelect = true;
      marqueeEl.hidden = true;
      return;
    }

    // Right click = Smart Context Order (Move / Attack / Embark / Pickup / Resupply)
    if (e.button === 2) {
      if (attackMoveMode || unloadMode) {
        setSpecialMode(null);
        return;
      }
      const hud = sim.readHud();
      if (hud.selectedCount === 0) {
        draggingPan = true;
        return;
      }
      const hit = e.shiftKey ? null : pickUnitAt(x, y, w, h);
      if (hit && !e.altKey) {
        const n = sim.orderFollow(hit.id);
        if (n) {
          addPing(hit.x,sim.terrainHeight(hit.x,hit.z),hit.z,[0.28,0.9,1],10);
          onToast?.('Following unit · X to stop');
        } else onToast?.('Choose a different unit to follow');
        return;
      }
      if (!hit && hud.selectedKind === 3) {
        const { data, count } = sim.readObstacles();
        for (let i = 0; i < count * 8; i += 8) {
          if (data[i+5] !== 4) continue;
          const [hx, hy, hz] = data.subarray(i, i+3);
          const corners = [];
          for (const dx of [-5.9,5.9]) for (const dz of [-5,5]) for (const dy of [0,8]) {
            const p = projectToScreen(camera.viewProj, hx+dx,hy+dy,hz+dz,w,h);
            if (p && p.z >= 0 && p.z <= 1) corners.push(p);
          }
          const xs = corners.map(p => p.x), ys = corners.map(p => p.y);
          if (x >= Math.min(...xs) && x <= Math.max(...xs) && y >= Math.min(...ys) && y <= Math.max(...ys)) {
            sim.orderMove(hx, hz, false, e.shiftKey);
            addPing(hx,hy+8,hz,[0.35,1,0.75],9);
            onToast?.('Entering house · 5× armor while inside');
            return;
          }
        }
      }
      if (hit && hit.faction === 1) {
        attackUnit(hit);
      } else if (hit && hit.faction === 0) {
        sim.orderInteractFriendly(hit.id);
        addPing(hit.x, sim.terrainHeight(hit.x, hit.z), hit.z, [0.22, 0.96, 0.85], 15.0);
        if ([2,7].includes(hit.kind)) onToast?.('Infantry ordered to board transport');
        else if (hit.kind === 3) onToast?.('Transport ordered to pick up Infantry');
        else if (hit.kind === 4) onToast?.('Heading to Support Vehicle for repair & ammo');
      } else {
        const pt = camera.pickTerrain(x, y, w, h, sim.terrainHeight);
        sim.orderMove(pt.x, pt.z, false, e.shiftKey);
        addPing(pt.x, pt.y, pt.z, [0.30, 0.95, 0.65], 16.0);
      }
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const { x, y } = getCanvasCoords(e);
    const dx = x - lastX;
    const dy = y - lastY;
    lastX = x;
    lastY = y;

    if(camera.onboard){
      if(e.buttons&1){
        camera.onboard.pan+=dx*.006;
        camera.onboard.tilt=Math.max(-1.3,Math.min(1.3,camera.onboard.tilt-dy*.005));
      }
      return;
    }
    if (draggingOrbit) {
      camera.orbit(dx * 0.0065, dy * 0.0055);
      return;
    }
    if (draggingPan) {
      const scale = camera.distance * 0.0022;
      camera.panLocal(-dx * scale, dy * scale);
      return;
    }
    if (draggingSelect) {
      const dist = Math.hypot(x - startX, y - startY);
      if (dist > 6) {
        const left = Math.min(startX, x);
        const top = Math.min(startY, y);
        marqueeEl.hidden = false;
        marqueeEl.style.left = `${left}px`;
        marqueeEl.style.top = `${top}px`;
        marqueeEl.style.width = `${Math.abs(x - startX)}px`;
        marqueeEl.style.height = `${Math.abs(y - startY)}px`;
      }
    }
  });

  canvas.addEventListener('pointerup', (e) => {
    const { x, y, w, h } = getCanvasCoords(e);
    if (draggingSelect) {
      draggingSelect = false;
      marqueeEl.hidden = true;
      const dragDist = Math.hypot(x - startX, y - startY);

      if (dragDist > 8) {
        // Marquee box selection
        const x0 = Math.min(startX, x);
        const x1 = Math.max(startX, x);
        const y0 = Math.min(startY, y);
        const y1 = Math.max(startY, y);
        if (!e.shiftKey) sim.clearSelection();
        const views = sim.views();
        const hud = sim.readHud();
        const u = views.units;
        // Selection repacks the visible buffer. Collect IDs before changing it.
        const ids = [];
        for (let i = 0; i < hud.renderUnitTotal; i++) {
          const o = i * UNIT_STRIDE_FLOATS;
          if (Math.round(u[o + 9]) !== 0) continue; // Blue only
          const proj = projectToScreen(camera.viewProj, u[o], u[o + 1] + 0.8, u[o + 2], w, h);
          if (proj && proj.x >= x0 && proj.x <= x1 && proj.y >= y0 && proj.y <= y1) {
            ids.push(Math.round(u[o + 12]));
          }
        }
        for (const id of ids) sim.selectUnit(id, true);
      } else {
        const hit = pickUnitAt(x, y, w, h);
        const now = performance.now();
        const twice=hit && now-lastClickTime<340 && hit.id===lastClickedId && hit.kind===lastClickedKind;
        if(twice && hit.kind<=2 && !e.shiftKey){
          onVehicleView(hit);
        }else if(hit && hit.faction===0){
          if(twice)sim.selectAllOfKind(hit.kind);
          else sim.selectUnit(hit.id,e.shiftKey);
        }else if(!e.shiftKey){
          sim.clearSelection();
        }
        lastClickTime=now;
        lastClickedKind=hit?.kind??-1;
        lastClickedId=twice?-1:(hit?.id??-1);
      }
    }
    draggingOrbit = false;
    draggingPan = false;
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      if(!camera.onboard)camera.zoom(Math.sign(e.deltaY));
    },
    { passive: false },
  );

  window.addEventListener('blur',()=>keys.clear());
  window.addEventListener('keydown', (e) => {
    if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||canvas.ownerDocument?.querySelector('dialog[open]'))return;
    if(e.code==='Space'&&e.target.closest?.('button,summary'))return;
    if(e.repeat&&keys.has(e.code))return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
    if(camera.onboard){
      if(e.code==='Escape')onExitView();
      else if(e.code==='KeyR'){camera.onboard.pan=0;camera.onboard.tilt=camera.onboard.restTilt;}
      if(e.code!=='Space')return;
    }
    keys.add(e.code);

    if (e.code === 'Escape') {
      setSpecialMode(null);
      sim.clearSelection();
    } else if (e.code === 'KeyF') {
      setSpecialMode('attack');
    } else if (e.code === 'KeyU') {
      const hud = sim.readHud();
      if ([2,7].includes(hud.selectedKind) && hud.selectedCargo > 0) {
        sim.orderUnload(false, 0, 0);
        onToast?.('Transport deploying Infantry');
      } else {
        setSpecialMode('unload');
      }
    } else if (e.code === 'KeyL') {
      sim.orderLoadNearest();
      onToast?.('Transport moving to pick up nearest Infantry');
    } else if (e.code === 'KeyX') {
      sim.orderStop();
    } else if (e.code === 'KeyH') {
      camera.focus(-165*MAP_KM, 0, 210*MAP_KM);
    } else if (e.code === 'Space') {
      e.preventDefault();
      const hud = sim.readHud();
      sim.setPaused(!hud.paused);
    } else if (e.code === 'Digit1') {
      onProduce ? onProduce(0) : sim.produce(0);
    } else if (e.code === 'Digit2') {
      onProduce ? onProduce(1) : sim.produce(1);
    } else if (e.code === 'Digit3') {
      onProduce ? onProduce(2) : sim.produce(2);
    } else if (e.code === 'Digit4') {
      onProduce ? onProduce(3) : sim.produce(3);
    } else if (e.code === 'Digit5') {
      onProduce ? onProduce(4) : sim.produce(4);
    } else if (e.code === 'Digit6') {
      onProduce ? onProduce(5) : sim.produce(5);
    } else if (e.code === 'Digit7') {
      onProduce ? onProduce(6) : sim.produce(6);
    } else if (e.code === 'Digit8') {
      onProduce ? onProduce(7) : sim.produce(7);
    }
  });

  window.addEventListener('keyup', (e) => {
    keys.delete(e.code);
  });

  return {
    keys,
    setSpecialMode,
  };
}

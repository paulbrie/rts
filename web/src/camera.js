import {MAP_KM,MAP_HALF} from './battlefield.js';
// Smooth 1 km x 1 km RTS perspective camera (zoom from 32m close-up inspection to 680m theater overview).

import {
  clamp,
  mat4Invert,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
  screenToRay,
} from './math.js';

export class RtsCamera {
  constructor() {
    this.targetX = -95*MAP_KM;
    this.targetZ = 10.0;
    this.targetY = 18.0;
    this.distance = 235*MAP_KM;
    this.pitch = 0.72; // ~41 deg scenic elevation showing textured hills & units clearly
    this.yaw = -Math.PI * 0.5; // West HQ Left, East HQ Right

    this.goalX = this.targetX;
    this.goalZ = this.targetZ;
    this.goalDistance = this.distance;
    this.goalPitch = this.pitch;
    this.goalYaw = this.yaw;

    this.eye = new Float32Array(3);
    this.right = new Float32Array(3);
    this.up = new Float32Array(3);
    this.view = new Float32Array(16);
    this.proj = new Float32Array(16);
    this.viewProj = new Float32Array(16);
    this.invViewProj = new Float32Array(16);
    this.onboard = null;
    this.aspect = 16 / 9;
    this.fov = (46 * Math.PI) / 180;
  }

  focus(x, z, dist = null) {
    this.goalX = clamp(x, 40-MAP_HALF, MAP_HALF-40);
    this.goalZ = clamp(z, 40-MAP_HALF, MAP_HALF-40);
    if (dist !== null) {
      this.goalDistance = clamp(dist, 32, 680*MAP_KM);
    }
  }

  panLocal(dxRight, dzForward) {
    const fx = Math.cos(this.yaw);
    const fz = Math.sin(this.yaw);
    const rx = -fz;
    const rz = fx;
    this.goalX = clamp(this.goalX + rx * dxRight + fx * dzForward, 40-MAP_HALF, MAP_HALF-40);
    this.goalZ = clamp(this.goalZ + rz * dxRight + fz * dzForward, 40-MAP_HALF, MAP_HALF-40);
  }

  zoom(delta) {
    this.goalDistance = clamp(this.goalDistance * (1 + delta * 0.13), 32, 680*MAP_KM);
    const t = (this.goalDistance - 32) / (680*MAP_KM - 32);
    this.goalPitch = clamp(0.32 + t * 0.82, 0.28, 1.24);
  }

  orbit(dYaw, dPitch = 0) {
    this.goalYaw += dYaw;
    this.goalPitch = clamp(this.goalPitch + dPitch, 0.24, 1.28);
  }

  update(dt, width, height, terrainHeightFn, keys) {
    const panSpeed = 0.92 * this.distance * dt;
    let rightIn = 0;
    let fwdIn = 0;
    if (keys.has('KeyW') || keys.has('ArrowUp')) fwdIn += 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) fwdIn -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) rightIn += 1;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) rightIn -= 1;
    if (rightIn !== 0 || fwdIn !== 0) {
      const len = Math.hypot(rightIn, fwdIn);
      this.panLocal((rightIn / len) * panSpeed, (fwdIn / len) * panSpeed);
    }
    if (keys.has('KeyQ')) this.orbit(-1.5 * dt, 0);
    if (keys.has('KeyE')) this.orbit(1.5 * dt, 0);

    const smooth = Math.min(1, dt * 11.0);
    this.targetX += (this.goalX - this.targetX) * smooth;
    this.targetZ += (this.goalZ - this.targetZ) * smooth;
    this.distance += (this.goalDistance - this.distance) * smooth;
    this.pitch += (this.goalPitch - this.pitch) * smooth;
    this.yaw += (this.goalYaw - this.yaw) * smooth;
    this.targetY = terrainHeightFn(this.targetX, this.targetZ) + 4.0;

    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);
    const cosY = Math.cos(this.yaw);
    const sinY = Math.sin(this.yaw);

    this.eye[0] = this.targetX - cosY * cosP * this.distance;
    this.eye[1] = Math.max(
      terrainHeightFn(this.eye[0], this.targetZ - sinY * cosP * this.distance) + 6.0,
      this.targetY + sinP * this.distance,
    );
    this.eye[2] = this.targetZ - sinY * cosP * this.distance;

    this.projectView(width,height,[this.targetX,this.targetY,this.targetZ],this.fov,2);
  }

  // Leave all overhead camera goals untouched while looking from a unit.
  updateVehicle(units,offset,width,height){
    const t=this.onboard;
    this.eye[0]=units[offset];
    this.eye[1]=units[offset+1]+t.height;
    this.eye[2]=units[offset+2];
    // Aircraft animation yaw is rotor phase, independent of flight direction.
    const tank=units[offset+8]===0;
    const yaw=units[offset+3]+(tank?units[offset+4]:0)+t.pan;
    t.yaw=yaw;
    t.offset=offset;
    const look=[this.eye[0]+Math.cos(yaw),this.eye[1]+Math.tan(t.tilt),this.eye[2]+Math.sin(yaw)];
    this.projectView(width,height,look,Math.PI*0.39,.12);
  }

  projectView(width,height,look,fov,near){
    this.aspect = Math.max(0.2, width / Math.max(1, height));
    mat4Perspective(this.proj, fov, this.aspect, near, 2400*MAP_KM);
    mat4LookAt(this.view, this.eye, look, [0, 1, 0]);
    mat4Multiply(this.viewProj, this.proj, this.view);
    mat4Invert(this.invViewProj, this.viewProj);

    this.right[0] = this.view[0];
    this.right[1] = this.view[4];
    this.right[2] = this.view[8];
    this.up[0] = this.view[1];
    this.up[1] = this.view[5];
    this.up[2] = this.view[9];
  }

  /** Intersect screen pixel (sx, sy) with the 1 km x 1 km hilly terrain heightfield. */
  pickTerrain(sx, sy, width, height, terrainHeightFn) {
    const { origin, dir } = screenToRay(this.invViewProj, sx, sy, width, height);
    if (dir[1] > -0.02) {
      const t = (12.0 - origin[1]) / Math.min(-0.02, dir[1]);
      const x = clamp(origin[0] + dir[0] * t, 10-MAP_HALF, MAP_HALF-10);
      const z = clamp(origin[2] + dir[2] * t, 10-MAP_HALF, MAP_HALF-10);
      return { x, y: terrainHeightFn(x, z), z };
    }

    let prevT = 0;
    for (let t = 8; t < 1800*MAP_KM; t += 10) {
      const px = origin[0] + dir[0] * t;
      const py = origin[1] + dir[1] * t;
      const pz = origin[2] + dir[2] * t;
      const h = terrainHeightFn(px, pz);
      if (py <= h) {
        let lo = prevT;
        let hi = t;
        for (let k = 0; k < 7; k++) {
          const mid = (lo + hi) * 0.5;
          const mx = origin[0] + dir[0] * mid;
          const my = origin[1] + dir[1] * mid;
          const mz = origin[2] + dir[2] * mid;
          if (my <= terrainHeightFn(mx, mz)) hi = mid;
          else lo = mid;
        }
        const x = clamp(origin[0] + dir[0] * hi, 10-MAP_HALF, MAP_HALF-10);
        const z = clamp(origin[2] + dir[2] * hi, 10-MAP_HALF, MAP_HALF-10);
        return { x, y: terrainHeightFn(x, z), z };
      }
      prevT = t;
    }
    const t = (10.0 - origin[1]) / dir[1];
    const x = clamp(origin[0] + dir[0] * t, 10-MAP_HALF, MAP_HALF-10);
    const z = clamp(origin[2] + dir[2] * t, 10-MAP_HALF, MAP_HALF-10);
    return { x, y: terrainHeightFn(x, z), z };
  }
}

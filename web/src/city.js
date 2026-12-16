import {ROAD_END} from './battlefield.js';
// Half extents of Bravo's street grid and half width of the asphalt in metres.
// These match sim/src/obstacles.rs. The two avenues also appear in sim_lanes.
export const CITY_X = 52, CITY_Z = 40, STREET_HALF = 4;

export function highwayZ(x) {
  return Math.sin(x*.0085)*28;
}

export function onPavement(x,z) {
  if(Math.abs(x)<=ROAD_END && Math.abs(z-highwayZ(x))<=4.25)return true;
  x=Math.abs(x);
  z=Math.abs(z);
  return x<=CITY_X+STREET_HALF && z<=CITY_Z+STREET_HALF &&
    (x<=STREET_HALF || x>=CITY_X-STREET_HALF || z>=CITY_Z-STREET_HALF);
}

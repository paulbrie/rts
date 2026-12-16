// Each compiled simulation has a matching terrain grid, zone count and HQ layout.
// Resolve once, before creating the renderer or any training workers.
const requested=Number(new URLSearchParams(globalThis.location?.search).get('map'));
export const MAP_KM = [2,3].includes(requested)?requested:1;
export const MAP_SIZE = MAP_KM * 1000;
export const MAP_HALF = MAP_SIZE / 2;
export const HQ_X = MAP_HALF - 115;
export const ZONE_NAMES = ['Alpha','Bravo','Charlie','Delta','Echo','Foxtrot','Golf'].slice(0,2*MAP_KM+1);
export const NUM_ZONES = ZONE_NAMES.length;
export const MAP_NAME = MAP_KM+'×'+MAP_KM+' km';
export const wasmUrl = km=>km===1?'./sim.wasm':'./sim-'+km+'.wasm';
export const WASM_URL = wasmUrl(MAP_KM);
export const ROAD_END = HQ_X-18;
export function fogCell(x,z){
  return Math.floor((z+MAP_HALF)*64/MAP_SIZE)*64+Math.floor((x+MAP_HALF)*64/MAP_SIZE);
}

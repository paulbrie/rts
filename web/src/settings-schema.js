// Field order matches sim_setting. Stored values use simulation units.
const field = (key, label, unit, min, max, scale = 1, integer = false) =>
  ({key, label, unit, min, max, scale, integer});
export const stats = [
  field('cost','Deployment cost','CP',1,600,1,true),
  field('hp','Health','HP',1,10000),
  field('ammo','Ammo / supply capacity','units',1,1000,1,true),
  field('speed','Top speed','km/h',0.1,150,3.6),
  field('acceleration','Acceleration','m/s²',0.01,50),
  field('turn','Turn rate','°/s',0.01,12,180/Math.PI),
  field('radius','Collision radius','m',0.25,15),
  field('altitude','Cruise altitude','m',0,120),
  field('groundRange','Ground range','m',0,1000),
  field('airRange','Air range','m',0,1000),
  field('groundDamage','Ground damage','HP',0,1000),
  field('airDamage','Air damage','HP',0,1000),
  field('cooldown','Cooldown','s',0.05,60),
  field('splash','Area radius','m',0,100),
  field('capture','Capture power','×',0,20),
  field('projectile','Projectile speed','m/s',0,1000),
  field('response','Steering and braking response','1/s',0.1,60),
];
export const rules = [
  field('points','Victory score','pts',10,100000,1,true),
  field('limit','Unit cap per side','units',16,100,1,true),
  field('start','Initial budget','CP',0,600,1,true),
  field('income','Passive income','CP/s',0,100),
  field('killReward','Enemy destruction reward','% of cost',0,1,100),
  field('offroad','Off-road speed','%',0.01,1,100),
  field('building','Building protection','×',1,20),
  field('cargo','Transport capacity','squads',1,4,1,true),
  field('refund','Support refund','%',0,1,100),
  field('support','Support radius','m',1,250),
  field('retreat','AI retreat health','%',0,1,100),
  field('resupply','AI resupply threshold','%',0,1,100),
  field('repair','Support repair','HP/s',0,100),
  field('refill','Support refill','units/s',0,100,0.2),
  field('depotRepair','Base repair','HP/s',0,100),
  field('depotRefill','Base refill','units/s',0,100,0.2),
  field('repairCost','Supply per HP','units',0.01,20),
  field('refillCost','Supply per refill unit','units',0.01,20),
  field('minutes','Time limit (0 disables)','min',0,240,1,true),
  field('startingUnits','Starting units per side','units',0,14,1,true),
];
const pulse = field('pulseAmmo','Pulse capacity','charges',1,10000,1,true);
// Keep the existing SQLite and worker field name for old presets.
const missiles = field('echoAmmo','Air-to-ground missiles','rounds',2,4,1,true);
const missileDamage = field('missileDamage','Missile damage','HP',0,1000);
const interception = field('interceptionPercent','Artillery interception chance','%',0,100,1,true);
export function upgradeMissileSettings(data) {
  // Keep legacy rows and their network revision IDs, ignoring obsolete air stats.
  for(const i of [0,1,2,3,4,6,8]){
    const row=data?.[i];
    if(row && typeof row==='object'){
      if('airRange' in row)row.airRange=0;
      if('airDamage' in row)row.airDamage=0;
    }
  }
  if(data?.[1] && data[1].missileDamage===undefined)data[1].missileDamage=240;
  if(data?.[5] && data[5].interceptionPercent===undefined)data[5].interceptionPercent=20;
  const old=data?.[1]?.echoAmmo;
  if(Number.isInteger(old) && old>=1 && old<=10000)
    data[1].echoAmmo=Math.max(missiles.min,Math.min(missiles.max,old));
  return data;
}
function withAttacks(label,...extras) {
  const fields = [...stats,...extras];
  fields[2] = {...stats[2],label};
  return fields;
}
export const rows = [withAttacks('Impact capacity',pulse),withAttacks('Volley capacity',pulse,missiles,missileDamage),
  [...stats,field('verticalSpeed','Vertical speed','m/s',0.1,50),
    field('unloadTime','Unloading time','s',0,120)],
  stats, stats, [...stats,interception], stats, rules, stats];
export function defaults(ex) {
  return rows.map((fields,i)=>Object.fromEntries(fields.map(({key},j)=>[key,ex.sim_setting(i,j,NaN)])));
}
export function validate(data) {
  if (!Array.isArray(data) || data.length !== rows.length) throw Error('Expected eight unit types and match rules.');
  rows.forEach((fields,i)=>{
    if (!data[i] || Object.keys(data[i]).length !== fields.length) throw Error('Incomplete settings');
    fields.forEach(({key,label,min,max,integer})=>{
      const v = data[i][key];
      if (!Number.isFinite(v) || v < min || v > max || (integer && !Number.isInteger(v)))
        throw Error('Invalid value for '+label);
    });
    if (i!==7 && !data[i].projectile && (data[i].groundRange || data[i].airRange))
      throw Error('Ranged units need positive projectile speed.');
  });
}
export function configure(ex,data) {
  validate(data);
  rows.forEach((fields,i)=>fields.forEach(({key},j)=>ex.sim_setting(i,j,data[i][key])));
}

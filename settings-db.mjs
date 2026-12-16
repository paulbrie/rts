import {networkModes,validateNetwork} from './web/src/network-library.js';
import { DatabaseSync } from 'node:sqlite';
import { validate,upgradeMissileSettings } from './web/src/settings-schema.js';

export function openSettings(file, initial) {
  validate(initial);
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS revisions (
      id INTEGER PRIMARY KEY, name TEXT COLLATE NOCASE, version INTEGER,
      created TEXT DEFAULT CURRENT_TIMESTAMP, data TEXT NOT NULL, UNIQUE(name,version));
    CREATE TABLE IF NOT EXISTS active (
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER REFERENCES revisions(id));
    CREATE TABLE IF NOT EXISTS networks (
      id INTEGER PRIMARY KEY, mode TEXT NOT NULL, version INTEGER NOT NULL,
      name TEXT NOT NULL, revision INTEGER NOT NULL REFERENCES revisions(id),
      created TEXT DEFAULT CURRENT_TIMESTAMP, generation INTEGER NOT NULL,
      hidden INTEGER NOT NULL, weights TEXT NOT NULL, UNIQUE(mode,version));
    CREATE TABLE IF NOT EXISTS runs (
      run TEXT PRIMARY KEY, revision INTEGER NOT NULL REFERENCES revisions(id), mode TEXT,
      started TEXT DEFAULT CURRENT_TIMESTAMP, generation INTEGER, score REAL, config TEXT);
  `);
  // Backfill fields absent in the initial settings schema with their original behavior.
  for(const r of db.prepare('SELECT id,data FROM revisions').all()) {
    const saved=JSON.parse(r.data);
    const oldEconomy=saved[7].killReward===undefined;
    if(oldEconomy){
      delete saved[7].zone;
      saved[7].income=initial[7].income;
      saved[7].killReward=initial[7].killReward;
    }
    if(!saved[8] || oldEconomy || saved[7].startingUnits===undefined || saved[7].minutes===undefined || saved[0].pulseAmmo===undefined || saved[1].pulseAmmo===undefined || saved[1].echoAmmo===undefined ||
       saved[2].verticalSpeed===undefined || saved[2].unloadTime===undefined) {
      const migrated=initial.map((row,i)=>({...row,...saved[i]}));
      validate(upgradeMissileSettings(migrated));
      db.prepare('UPDATE revisions SET data=? WHERE id=?').run(JSON.stringify(migrated),r.id);
    }
  }
  const insert = db.prepare('INSERT INTO revisions(name, version, data) VALUES(?,?,?)');
  const latest = db.prepare('SELECT * FROM revisions WHERE name=? ORDER BY version DESC LIMIT 1');
  const current = db.prepare('SELECT revision FROM active').get()?.revision;
  const base = latest.get('Default');
  const data = JSON.stringify(initial);
  // Match and training selections are keyed by revision. Obsolete fields
  // alone should not switch the player to a new default revision.
  if (!base || JSON.stringify(upgradeMissileSettings(JSON.parse(base.data))) !== data) {
    const id = insert.run('Default',(base?.version || 0)+1,data).lastInsertRowid;
    if (!current || current === base?.id) db.prepare('INSERT OR REPLACE INTO active VALUES(1,?)').run(id);
  }
  function read() {
    const active = db.prepare('SELECT revision FROM active').get().revision;
    const versions = db.prepare('SELECT * FROM revisions ORDER BY id DESC').all()
      .map(r=>({...r,data:upgradeMissileSettings(JSON.parse(r.data))}));
    const runs = db.prepare('SELECT * FROM runs ORDER BY rowid DESC LIMIT 50').all();
    return {active,versions,runs};
  }
  function write(b) {
    if (b.action === 'run') {
      if (!/^[a-f0-9-]{36}$/.test(b.run) || !networkModes.includes(b.mode)
        || !Number.isSafeInteger(b.generation) || !Number.isFinite(b.score)) throw Error('Invalid run');
      db.prepare(`INSERT INTO runs(run,revision,mode,generation,score,config) VALUES(?,?,?,?,?,?)
        ON CONFLICT(run) DO UPDATE SET generation=excluded.generation,score=excluded.score
        WHERE excluded.generation > runs.generation`).run(b.run,b.id,b.mode,b.generation,b.score,JSON.stringify(b.config));
      return {ok:true};
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      let id = b.id;
      if (b.action === 'save') {
        validate(b.data);
        const name = b.name?.trim();
        if (!name || name.length>48 || name.toLowerCase()==='default') throw Error('Choose a custom preset name.');
        const last = latest.get(name);
        if ((last?.id ?? null)!==b.parent) throw Error('Name already used or preset modified. Refresh or choose another name.');
        id = insert.run(name,(last?.version || 0)+1,JSON.stringify(b.data)).lastInsertRowid;
      } else if (b.action !== 'apply') throw Error('Unknown action');
      if (b.action === 'apply' || b.apply) {
        const record = db.prepare('SELECT data FROM revisions WHERE id=?').get(id);
        if (!record) throw Error('Unknown version');
        validate(upgradeMissileSettings(JSON.parse(record.data)));
        db.prepare('UPDATE active SET revision=?').run(id);
      }
      db.exec('COMMIT');
      return {id};
    } catch(e) { db.exec('ROLLBACK'); throw e; }
  }
  function listNetworks(id=null) {
    return db.prepare(`SELECT n.*,r.name AS preset,r.version AS presetVersion
      FROM networks n JOIN revisions r ON r.id=n.revision
      WHERE ? IS NULL OR n.id=? ORDER BY n.id DESC`).all(id,id)
      .map(r=>({...r,weights:JSON.parse(r.weights)}));
  }
  function saveNetwork(snapshot) {
    validateNetwork(snapshot);
    const {mode,name,revision,generation,hidden,weights}=snapshot;
    if(typeof name!=='string' || name.length>48 || !Number.isSafeInteger(revision))
      throw Error('Invalid name or settings revision');
    const {lastInsertRowid}=db.prepare(`INSERT INTO networks(mode,version,name,revision,generation,hidden,weights)
      SELECT ?,coalesce(max(version),0)+1,?,?,?,?,? FROM networks WHERE mode=?`)
      .run(mode,name.trim(),revision,generation,hidden,JSON.stringify(weights),mode);
    return listNetworks(lastInsertRowid)[0];
  }
  return {read,write,listNetworks,saveNetwork,close:()=>db.close()};
}

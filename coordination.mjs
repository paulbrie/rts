import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';

export function inbox(path=fileURLToPath(new URL('./coordination.sqlite',import.meta.url))){
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS exchanges(
      id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL,
      question TEXT NOT NULL, answer TEXT NOT NULL, desktop TEXT,
      created INTEGER NOT NULL, updated INTEGER);
    CREATE INDEX IF NOT EXISTS room_id ON exchanges(room,id)`);
  function validate(room){
    if(typeof room!=='string'||!/^([a-f0-9]{8}-([a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(room))throw Error('Invalid desktop link');
  }
  return {
    validate,
    add(room,question,answer){
      validate(room);
      db.prepare('INSERT INTO exchanges(room,question,answer,created) VALUES(?,?,?,?)').run(room,question,answer,Date.now());
      db.prepare('DELETE FROM exchanges WHERE room=? AND id NOT IN (SELECT id FROM exchanges WHERE room=? ORDER BY id DESC LIMIT 50)').run(room,room);
    },
    notes(room){
      validate(room);
      return db.prepare('SELECT id,desktop FROM exchanges WHERE room=? AND desktop IS NOT NULL ORDER BY updated DESC,id DESC LIMIT 6').all(room).reverse();
    },
    clear(room){
      validate(room);
      db.prepare('DELETE FROM exchanges WHERE room=?').run(room);
    },
    pending(){
      return db.prepare('SELECT id,question,answer FROM exchanges WHERE desktop IS NULL ORDER BY id LIMIT 10').all();
    },
    reply(id,text){
      if(!text?.trim()||text.length>3000)throw Error('Expected a reply of 1–3000 characters');
      if(!db.prepare('UPDATE exchanges SET desktop=?,updated=? WHERE id=? AND desktop IS NULL').run(text,Date.now(),id).changes)
        throw Error('Already answered or cleared');
    },
    close(){db.close();}
  };
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const box=inbox();
  const [, ,action,id,text]=process.argv;
  if(action==='pending')console.log(JSON.stringify(box.pending()));
  else if(action==='reply')box.reply(Number(id),text);
  else throw Error('Use pending or reply <id> <message>');
  box.close();
}

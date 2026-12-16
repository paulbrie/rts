import {inbox} from './coordination.mjs';
import {interfaceRequest} from './interface-bridge.mjs';
import {gameChat} from './game-chat.mjs';
import {openSettings} from './settings-db.mjs';
import {defaults} from './web/src/settings-schema.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.join(__dirname, 'web');
const PORT = Number(process.env.PORT || 4173);

const {instance} = await WebAssembly.instantiate(fs.readFileSync(path.join(WEB_DIR,'sim.wasm')));
const store = openSettings(process.env.RTS_DB || path.join(__dirname,'settings.sqlite'), defaults(instance.exports));

const messages=inbox(process.env.RTS_DB===':memory:'?':memory:':undefined);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath.startsWith('/api/')) {
    res.setHeader('Content-Type','application/json');
    res.setHeader('Cache-Control','no-store');
    try {
      if (!['localhost:'+PORT,'127.0.0.1:'+PORT].includes(req.headers.host) ||
          (req.headers.origin && req.headers.origin !== 'http://'+req.headers.host)) throw Error('Local access only');
      if (req.method === 'GET' && urlPath === '/api/settings') return res.end(JSON.stringify(store.read()));
      if (req.method === 'GET' && urlPath === '/api/active') {
        const {active,versions} = store.read();
        return res.end(JSON.stringify(versions.find(v=>v.id===active)));
      }
      if (urlPath==='/api/networks' && req.method==='GET') return res.end(JSON.stringify(store.listNetworks()));
      const desktop=urlPath==='/api/desktop';
      const bridge=['/api/interface/connect','/api/interface/result','/api/interface/call'].includes(urlPath);
      const cli=bridge && urlPath==='/api/interface/call';
      if(cli && req.headers.origin)throw Error('CLI only');
      if ((desktop || urlPath==='/api/chat' || (bridge && !cli)) && (req.headers.origin!=='http://'+req.headers.host || req.headers['x-game-chat']!=='1'))
        throw Error('Open chat from the local game.');
      if ((!desktop && !bridge && !['/api/settings','/api/networks','/api/chat'].includes(urlPath)) || req.method !== 'POST' || req.headers['content-type'] !== 'application/json')
        throw Error('Invalid request');
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        body += chunk;
        if (body.length>64000) throw Error('Request too large');
      }
      const input=JSON.parse(body);
      if(bridge)return await interfaceRequest(urlPath,input,req,res,PORT);
      if(desktop){
        if(input.clear===true)messages.clear(input.room);
        else if(input.review){
          const fields=['generations','lastGeneration','sampledFlights','hqEntries','hpIncreases','ammoIncreases','cappedGenerations'];
          const data={};
          for(const key of fields){
            const n=input.review[key];
            if(!Number.isSafeInteger(n)||n<0)throw Error('Invalid flight report');
            data[key]=n;
          }
          messages.add(input.room,'Automatic review of a completed Attack Heli batch. Summarize the observed changes and evidence gaps.',
            'Candidate 0 only, sampled once per simulated second. HQ proximity does not prove safety. Counts are events, not success rates. '+JSON.stringify(data));
        }
        return res.end(JSON.stringify(messages.notes(input.room)));
      }
      if(urlPath==='/api/chat'){
        const room=input.room;
        const notes=room?messages.notes(room).map(n=>n.desktop):[];
        const result=await gameChat(input,res,PORT,notes);
        if(room)messages.add(room,input.turns.at(-1).text,result.reply);
        return res.end(JSON.stringify(result));
      }
      res.end(JSON.stringify(urlPath==='/api/networks'?store.saveNetwork(input):store.write(input)));
    } catch(e) { res.statusCode=400; res.end(JSON.stringify({error:e.message})); }
    return;
  }
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  const fullPath = path.resolve(WEB_DIR, rel);
  if (!fullPath.startsWith(WEB_DIR + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(fullPath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`RTS server listening at http://127.0.0.1:${PORT}`);
});

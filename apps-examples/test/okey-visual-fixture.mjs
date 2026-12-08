// Local-only visual fixture backed by the actual Okey reducer; no account or DB access.
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { createOkey } = require('../../apps-server/examples/okey.cjs')
const directory = path.resolve(import.meta.dirname, '..')
const games = new Map()
const players = ['4', '5', '6', '7']
for (const variant of ['okey', '101']) {
  const engine = createOkey(variant)
  let state = engine.initialize()
  for (const userId of players) state = engine.reduce(state, { name: 'ready' }, { userId })
  games.set(variant, { engine, state })
}
const html = `<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/src/style.css"><link rel="stylesheet" href="/src/okey.css"><title>Okey · Görsel kontrol</title><body><header><strong>Jubbio · Oyun masası</strong><span>Yerel oyun testi</span></header><p id="error" role="alert"></p><main id="app"></main><script type="module">
import { createOkeyView } from '/src/okey-view.js';
const query=new URLSearchParams(location.search), id=query.get('player')||'4', variant=query.get('variant')==='101'?'101':'okey';
document.body.dataset.appKind=variant==='101'?'okey101':'okey';
const participants=['4','5','6','7'].map((id,i)=>({id,displayName:['Deniz','Ece','Mert','Selin'][i]}));
let snapshot,version='';
const root=document.querySelector('#app');
const view=createOkeyView({root,kind:variant==='101'?'okey101':'okey',user:()=>({id}),displayName:id=>participants.find(p=>p.id===id)?.displayName||'İzleyici',onLeave:()=>{},onRedraw:render,onCommand:async(name,data)=>{
const response=await fetch('/command?player='+id+'&variant='+variant,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,data})});
if(!response.ok){document.querySelector('#error').textContent='Geçersiz hamle';throw Error('Illegal action')}; await refresh();}});
function render(){if(snapshot)view.render(snapshot.publicState,{roomId:variant,role:participants.some(p=>p.id===id)?'player':'spectator',participants,privateState:snapshot.privateState})}
async function refresh(){const response=await fetch('/state?player='+id+'&variant='+variant);const next=await response.json();const value=JSON.stringify(next);if(value!==version){version=value;snapshot=next;render()}}
await refresh();setInterval(refresh,350);
</script></body></html>`
const lobbyHTML = `<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/src/style.css"><link rel="stylesheet" href="/src/okey.css"><link rel="stylesheet" href="/src/lobby.css"><title>Oyun lobisi · Görsel kontrol</title><body><p id="error" role="alert"></p><main id="app"></main><script type="module">
import {mountLobby} from '/src/lobby-view.js';
const query=new URLSearchParams(location.search); document.body.dataset.appKind=query.get('kind')||'okey';
let rooms=query.has('empty')?[]:[
{id:'evening',name:'Akşam masası',participants:2,capacity:4,status:'waiting',canClose:true},
{id:'friends',name:'Arkadaşlarla okey',participants:4,capacity:4,status:'running',myRole:'player'},
{id:'quick',name:'Hızlı bir el',participants:4,capacity:4,status:'running'},
{id:'archive',name:'Dünkü oyun',participants:4,capacity:4,status:'finished',canClose:true}];
let listener,active=true; const emit=()=>{if(active)listener([...rooms])};
const element=(tag,text,className)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node};
const input=placeholder=>{const node=element('input');node.placeholder=placeholder;return node};
const button=(label,action,disabled)=>{const node=element('button',label);node.type='button';node.disabled=disabled;node.onclick=()=>Promise.resolve().then(action).catch(error=>document.querySelector('#error').textContent=error.message);return node};
const app={rooms:{watch:(callback)=>{listener=callback;queueMicrotask(emit);return {refresh:async()=>emit(),dispose:()=>active=false}},create:async name=>{rooms.push({id:'created',name,participants:0,capacity:4,status:'waiting',canClose:true});emit()},close:async id=>{rooms.find(room=>room.id===id).status='finished';emit()},delete:async id=>{rooms=rooms.filter(room=>room.id!==id);emit()}}};
let dispose;dispose=await mountLobby({root:document.querySelector('#app'),app,element,input,button,onJoin:async(id,role)=>{window.joined={id,role};dispose();document.querySelector('#app').textContent='Odaya katıldın'},onError:error=>document.querySelector('#error').textContent=error.message});
</script></body></html>`
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1:5065')
  const game = games.get(url.searchParams.get('variant') === '101' ? '101' : 'okey')
  const userId = url.searchParams.get('player') || '4'
  try {
    if (url.pathname === '/lobby') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(lobbyHTML); return }
    if (url.pathname === '/reset' && req.method === 'POST' && req.headers['x-test-key'] === 'local-fixture-only') {
      for (const game of games.values()) {
        game.state = game.engine.initialize()
        for (const id of players) game.state = game.engine.reduce(game.state, { name: 'ready' }, { userId: id })
      }
      res.end('{}'); return
    }
    if (url.pathname === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end(html); return }
    if (url.pathname === '/state') {
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(game.engine.project(game.state, { userId }))); return
    }
    if (url.pathname === '/command' && req.method === 'POST' && players.includes(userId)) {
      let body = ''; for await (const chunk of req) { body += chunk; if (body.length > 16384) throw Error('Large request') }
      game.state = game.engine.reduce(structuredClone(game.state), JSON.parse(body), { userId })
      res.end('{}'); return
    }
    if (!url.pathname.startsWith('/src/')) { res.writeHead(404); res.end(); return }
    const file = path.resolve(directory, '.' + url.pathname)
    if (!file.startsWith(path.join(directory, 'src') + path.sep)) throw Error('Invalid path')
    res.setHeader('Content-Type', file.endsWith('.woff2') ? 'font/woff2' : file.endsWith('.css') ? 'text/css' : 'text/javascript')
    res.end(await fs.readFile(file))
  } catch { res.writeHead(400); res.end('{}') }
})
server.listen(5065, '127.0.0.1', () => console.log('OKEY_VISUAL_READY http://127.0.0.1:5065'))

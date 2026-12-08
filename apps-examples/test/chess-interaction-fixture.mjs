// Local visual fixture: real chess rules, deliberately delayed/rejected replies.
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { build } from 'esbuild'
const directory = path.resolve(import.meta.dirname, '..')
const { outputFiles } = await build({ stdin: {
  contents: `export {createChessView} from './src/chess-view.js'; export {mountLobby} from './src/lobby-view.js'; export {applyAppTheme} from './src/theme.js'; import engine from '../apps-server/examples/chess.cjs'; export {engine};`,
  resolveDir: directory,
}, bundle: true, write: false, format: 'esm', platform: 'browser' })
const html = `<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/src/style.css"><link rel="stylesheet" href="/src/lobby.css"><link rel="stylesheet" href="/src/theme.css"><title>Satranç etkileşim kontrolü</title><body data-app-kind="chess"><p id="error" role="alert"></p><main id="app"></main><script type="module">
import {createChessView,mountLobby,engine,applyAppTheme} from '/bundle.js';
const root=document.querySelector('#app');let state,cleanup=()=>{},view;window.fixture={rejectNext:false,applyTheme:applyAppTheme};applyAppTheme({theme:new URLSearchParams(location.search).get('theme')||'dark'});
const render=()=>{cleanup();cleanup=view.render(state.public,{roomId:'local',role:'player',participants:[{id:'4',displayName:'Deniz'},{id:'5',displayName:'Ece'}]})};
const attempt=async fn=>{try{await fn()}catch(error){document.querySelector('#error').textContent=error.message}};
view=createChessView({root,user:()=>({id:'4'}),clock:()=>Date.now(),attempt,onRedraw:render,onLeave:()=>{},onRetry:()=>{},onCommand:async(name,data)=>{
window.fixture.sent={name,data,at:performance.now()};await new Promise(resolve=>setTimeout(resolve,800));if(window.fixture.rejectNext){window.fixture.rejectNext=false;throw Error('Sunucu hamleyi reddetti')};state=engine.reduce(structuredClone(state),{name,data},{userId:'4'});render();}});
const element=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n};
const input=placeholder=>{const n=element('input');n.placeholder=placeholder;return n};
const button=(label,fn,disabled)=>{const n=element('button',label);n.type='button';n.disabled=disabled;n.onclick=()=>attempt(fn);return n};
let settings;const app={rooms:{watch:next=>{queueMicrotask(()=>next([]));return{refresh:async()=>next([]),dispose:()=>{}}},create:async(name,value)=>{settings=value;return{id:'local',name}}}};
cleanup=await mountLobby({root,app,element,input,button,onError:console.error,onJoin:async()=>{cleanup();state=engine.initialize({state:{public:{timeControl:settings}}});for(const userId of ['4','5'])engine.reduce(state,{name:'ready'},{userId});render()}});
</script></body></html>`
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1:5068')
    if (url.pathname === '/') { res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(html) }
    if (url.pathname === '/bundle.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(outputFiles[0].text) }
    const file = path.resolve(directory, '.' + url.pathname)
    if (!file.startsWith(path.join(directory, 'src') + path.sep)) { res.writeHead(404); return res.end() }
    res.setHeader('Content-Type', file.endsWith('.woff2') ? 'font/woff2' : 'text/css')
    res.end(await fs.readFile(file))
  } catch { res.writeHead(500); res.end() }
})
server.listen(5068, '127.0.0.1', () => console.log('CHESS_INTERACTION_READY http://127.0.0.1:5068'))

import {createRequire} from 'node:module'
import {performance,monitorEventLoopDelay} from 'node:perf_hooks'
const require=createRequire(new URL('../../apps-server/package.json',import.meta.url))
const {WebSocket}=require('ws'),{decode}=require('@msgpack/msgpack')
export async function benchmark({service,repo,durationMs=10000}){
 const players=[],latencies=[],intervals=[],loop=monitorEventLoopDelay({resolution:10})
 let bytes=0,snapshots=0,lastSnapshot=0,errors=0
 const launch=await service.launch({id:'4',displayName:'Benchmark'},'2','301')
 const owner=await service.authenticate(launch.ticket),room=await service.createRoom(owner,{name:'8-player benchmark'})
 for(let index=0;index<8;index++){
  const user={id:String(4+index),displayName:`Player ${index+1}`},context=await service.launch(user,'2','301'),scope=await service.authenticate(context.ticket),joined=await service.join(scope,{roomId:room.id,role:'player'})
  const ws=new WebSocket(joined.transport.endpoint),pending=new Map()
  ws.on('message',(buffer,binary)=>{
   bytes+=buffer.length;const message=binary?decode(buffer):JSON.parse(buffer)
   if(['snapshot','delta'].includes(message.type)){snapshots++;if(index===0){const now=performance.now();if(lastSnapshot)intervals.push(now-lastSnapshot);lastSnapshot=now;}}
   if(message.type==='command_result'){const request=pending.get(message.data.requestId);if(request){latencies.push(performance.now()-request.at);pending.delete(message.data.requestId);request.resolve(message.data);}}
   if(message.type==='error'){errors++;const request=pending.get(message.requestId);if(request){pending.delete(message.requestId);request.reject(new Error(message.code));}}
  })
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject)})
  const first=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Initial snapshot timeout')),5000);ws.once('message',()=>{clearTimeout(timer);resolve()})})
  ws.send(JSON.stringify({v:1,type:'join',ticket:joined.transport.ticket,encoding:'msgpack'}));await first
  const send=(command,data)=>new Promise((resolve,reject)=>{const requestId=crypto.randomUUID();pending.set(requestId,{at:performance.now(),resolve,reject});ws.send(JSON.stringify({v:1,type:'command',command,data,requestId}))})
  await send('ready',{});players.push({ws,send,sequence:0})
 }
 latencies.length=0;intervals.length=0;bytes=0;snapshots=0;lastSnapshot=0
 const started=performance.now(),cpu=process.cpuUsage(),memory=process.memoryUsage().rss;loop.enable()
 const timer=setInterval(()=>{for(const player of players){const sequence=++player.sequence;void player.send('input',{x:sequence%40<20?1:-1,y:0,sequence}).catch(()=>{})}},100)
 try{await new Promise(resolve=>setTimeout(resolve,durationMs))}finally{clearInterval(timer);loop.disable();players.forEach(player=>player.ws.terminate())}
 const elapsed=performance.now()-started,used=process.cpuUsage(cpu),percentile=(values,p)=>values.length?[...values].sort((a,b)=>a-b)[Math.min(values.length-1,Math.floor(values.length*p))]:0
 const stored=await repo.room(room.id)
 return {players:8,tickTargetHz:20,durationSeconds:Number((elapsed/1000).toFixed(2)),acknowledgedInputs:latencies.length,commandErrors:errors,ackP50Ms:Number(percentile(latencies,.5).toFixed(2)),ackP95Ms:Number(percentile(latencies,.95).toFixed(2)),snapshotMedianIntervalMs:Number(percentile(intervals,.5).toFixed(2)),snapshotsPerClientPerSecond:Number((snapshots/8/(elapsed/1000)).toFixed(2)),receivedKiBPerSecond:Number((bytes/1024/(elapsed/1000)).toFixed(2)),eventLoopP95Ms:Number((loop.percentile(95)/1e6).toFixed(2)),cpuEquivalentSingleCorePercent:Number(((used.user+used.system)/(elapsed*1000)*100).toFixed(2)),processRssBeforeMiB:Number((memory/1024/1024).toFixed(2)),processRssAfterMiB:Number((process.memoryUsage().rss/1024/1024).toFixed(2)),durableStateVersion:Number(stored.revision),note:'Local PostgreSQL + real HTTP/grants/WebSocket. Authority fixture; includes app service, game server and eight Node clients in one process. Not Electron RAM or production-network latency.'}
}

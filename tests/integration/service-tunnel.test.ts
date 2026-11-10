import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import {serviceTunnel} from '../../src/runtime/service-tunnel.js';

test('owned stdio service tunnel carries concurrent binary responses and closes its worker',async()=>{
 const reserve=net.createServer();reserve.listen(0,'127.0.0.1');await once(reserve,'listening');
 const port=(reserve.address() as net.AddressInfo).port;await new Promise<void>(resolve=>reserve.close(()=>resolve()));
 const tunnel=await serviceTunnel();
 const source=`const http=require('node:http');console.log('application log');http.createServer((q,r)=>{r.writeHead(200);r.end(Buffer.alloc(300000,173))}).listen(${port},'127.0.0.1')`;
 const worker=fileURLToPath(new URL('../../src/runtime/service-bridge-worker.mjs',import.meta.url));
 const child=spawn(process.execPath,[worker,String(port),process.execPath,'-e',source],{stdio:['pipe','pipe','pipe']});
 const closed=once(child,'close');let error:unknown,logs='';
 child.stderr.on('data',bytes=>{logs+=bytes;});tunnel.transport.connect(child.stdin);
 child.stdout.on('data',bytes=>{try{tunnel.transport.stdout(bytes);}catch(e){error=e;child.kill('SIGTERM');}});
 try{
  const url='http://127.0.0.1:'+tunnel.port;let ready=false;
  for(let i=0;i<100;i++){try{const r=await fetch(url,{signal:AbortSignal.timeout(500)});await r.arrayBuffer();ready=r.ok;if(ready)break;}catch{}await new Promise(resolve=>setTimeout(resolve,20));}
  assert.equal(ready,true,logs);
  const responses=await Promise.all(Array.from({length:4},async()=>Buffer.from(await (await fetch(url,{signal:AbortSignal.timeout(5000)})).arrayBuffer())));
  for(const bytes of responses)assert.deepEqual(bytes,Buffer.alloc(300000,173));
  assert.match(logs,/application log/);assert.equal(error,undefined);
  await tunnel.close();await Promise.race([closed,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('Bridge worker survived close')),3000);timer.unref();})]);
  await assert.rejects(fetch(url,{signal:AbortSignal.timeout(500)}));
 }finally{await tunnel.close();if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');await closed;}
});

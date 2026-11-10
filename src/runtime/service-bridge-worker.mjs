// Runs inside the same filesystem/network isolation as the application. Only
// the configured loopback service port is reachable through this stdio channel.
import net from 'node:net';
import {spawn} from 'node:child_process';
const [portText,...argv]=process.argv.slice(2),port=Number(portText);
if(!Number.isInteger(port)||port<1||port>65535||!argv.length)throw Error('Invalid managed service bridge');
const sockets=new Map();let buffer='',stopping=false;
const send=message=>{if(process.stdout.writableLength>4*1024*1024)throw Error('Service tunnel output limit exceeded');return process.stdout.write(JSON.stringify(message)+'\n');};
// Keep application output off the bridge protocol channel.
const app=spawn(argv[0],argv.slice(1),{stdio:['ignore',2,2]});
const stop=()=>{if(stopping)return;stopping=true;for(const socket of sockets.values())socket.destroy();app.kill('SIGTERM');setTimeout(()=>process.exit(1),1000).unref();};
app.on('error',error=>{console.error(String(error));stop();process.exitCode=1;});
app.on('close',code=>{for(const socket of sockets.values())socket.destroy();process.exit(code??1);});
process.on('SIGTERM',stop);process.on('SIGINT',stop);process.stdin.on('end',stop);
process.stdin.on('data',bytes=>{try{
 buffer+=bytes.toString('utf8');if(buffer.length>256*1024)throw Error('Service tunnel frame limit exceeded');
 for(let end;(end=buffer.indexOf('\n'))>=0;){const m=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);if(!Number.isSafeInteger(m.id)||m.id<1)throw Error('Invalid tunnel connection');
  if(m.type==='open'){
   if(sockets.has(m.id)||sockets.size>=64)throw Error('Service tunnel connection limit exceeded');
   const socket=net.connect({host:'127.0.0.1',port});sockets.set(m.id,socket);
   socket.on('data',data=>{try{if(!send({type:'data',id:m.id,data:data.toString('base64')})){socket.pause();process.stdout.once('drain',()=>socket.resume());}}catch{stop();}});
   socket.on('end',()=>{try{send({type:'end',id:m.id});}catch{stop();}});socket.on('error',()=>{});
   socket.on('close',()=>{sockets.delete(m.id);try{send({type:'close',id:m.id});}catch{stop();}});
  }else{const socket=sockets.get(m.id);if(!socket)continue;
   if(m.type==='data'&&typeof m.data==='string'){const data=Buffer.from(m.data,'base64');if(socket.writableLength+data.length>4*1024*1024)throw Error('Service tunnel input limit exceeded');socket.write(data);}
   else if(m.type==='end')socket.end();else if(m.type==='close')socket.destroy();else throw Error('Invalid service tunnel frame');
  }
 }
}catch(error){console.error(String(error));stop();}});

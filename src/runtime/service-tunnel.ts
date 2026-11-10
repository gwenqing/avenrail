import net from 'node:net';
import type {Writable} from 'node:stream';
/** A loopback listener connected only to the owned sandbox's stdio. No host
 * namespace entry, arbitrary destination, or external network binding. */
export async function serviceTunnel(){
 const sockets=new Map<number,net.Socket>();let next=0,input:Writable|undefined,buffer='',closed=false;
 const send=(message:object)=>{if(!input||input.destroyed||closed)return false;if(input.writableLength>4*1024*1024)throw Error('Service tunnel input limit exceeded');return input.write(JSON.stringify(message)+'\n');};
 const server=net.createServer(socket=>{
  if(closed||!input||sockets.size>=64){socket.destroy();return;}
  const id=++next;
  try{send({type:'open',id});}catch{socket.destroy();return;}
  sockets.set(id,socket);
  socket.on('data',bytes=>{try{if(!send({type:'data',id,data:bytes.toString('base64')})){socket.pause();input?.once('drain',()=>socket.resume());}}catch{socket.destroy();}});
  socket.on('end',()=>{try{send({type:'end',id});}catch{socket.destroy();}});
  socket.on('error',()=>{});socket.on('close',()=>{sockets.delete(id);try{send({type:'close',id});}catch{}});
 });
 await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.off('error',reject);resolve();});});
 const port=(server.address() as net.AddressInfo).port;
 return {port,transport:{connect(stream:Writable){input=stream;stream.on('error',()=>{for(const socket of sockets.values())socket.destroy();});},stdout(bytes:Buffer){
  buffer+=bytes.toString('utf8');if(buffer.length>256*1024)throw Error('Service tunnel frame limit exceeded');
  for(let end;(end=buffer.indexOf('\n'))>=0;){const message=JSON.parse(buffer.slice(0,end));buffer=buffer.slice(end+1);if(!Number.isSafeInteger(message.id))throw Error('Invalid tunnel connection');const socket=sockets.get(message.id);if(!socket)continue;
   if(message.type==='data'&&typeof message.data==='string'){const data=Buffer.from(message.data,'base64');if(socket.writableLength+data.length>4*1024*1024){socket.destroy();continue;}socket.write(data);}
   else if(message.type==='end')socket.end();else if(message.type==='close')socket.destroy();else throw Error('Invalid service tunnel frame');
  }
 }},async close(){closed=true;for(const socket of sockets.values())socket.destroy();input?.end();await new Promise<void>(resolve=>server.close(()=>resolve()));}};
}

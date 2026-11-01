import http from 'node:http';
import path from 'node:path';
import {promises as fs} from 'node:fs';
const root=await fs.realpath(path.resolve(process.argv[2]??'.'));
const mime:Record<string,string>={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};
const server=http.createServer(async(req,res)=>{try{const name=decodeURIComponent(new URL(req.url??'/','http://127.0.0.1').pathname);let file=path.resolve(root,'.'+name);if((await fs.stat(file)).isDirectory())file=path.join(file,'index.html');file=await fs.realpath(file);if(file!==root&&!file.startsWith(root+path.sep))throw Error('Outside root');const data=await fs.readFile(file);res.writeHead(200,{'Content-Type':mime[path.extname(file)]??'application/octet-stream'});res.end(data);}catch{res.writeHead(404);res.end('Not found');}});
server.listen(Number(process.env.PORT??0),'127.0.0.1',()=>console.log(JSON.stringify({pid:process.pid,address:server.address(),root})));
for(const signal of ['SIGTERM','SIGINT'] as const)process.once(signal,()=>server.close(()=>process.exit(0)));

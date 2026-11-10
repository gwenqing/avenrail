import {armDeadline} from '../runtime/deadline-timer.js';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {randomBytes,timingSafeEqual,createHash} from 'node:crypto';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import type {CommandInput} from '../runtime/command-runner.js';
export type BrokerRunner = (signal:AbortSignal,onStop:(confirmed:boolean)=>void)=>(request:CommandInput)=>Promise<any>;
const tool={name:'run',description:'Run an argv command in the authorized task directory through Avenrail isolation. Use this for reading, editing, building and testing. No background services. cwd is relative to the role working directory. No access to host credentials or control writes.',
  inputSchema:{type:'object',additionalProperties:false,required:['argv','cwd','timeoutMs'],properties:{argv:{type:'array',items:{type:'string'},minItems:1},cwd:{type:'string'},timeoutMs:{type:'integer',minimum:1}}},
  annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false}};
const failure=(text:string)=>({content:[{type:'text',text}],isError:true});
const key=(id:string|number)=>typeof id+':'+String(id);
/** Private loopback, authenticated Streamable HTTP MCP endpoint; never a general host shell.
 * All process execution is supplied by the trusted isolation provider, not by the client.
 */
export async function openToolBroker(input:{work:string;deadline:number;signal:AbortSignal;createRunner:BrokerRunner;logFile:string}) {
  input.signal.throwIfAborted();
  const root=await fs.realpath(input.work),token=randomBytes(32).toString('hex');
  const abort=new AbortController();let stopping=false,resourceStopped=true,healthy=true,initialized=false;
  let activeId:string|number|undefined,toolCalls=0,origin='';
  const cache=new Map<string,{fingerprint:string;promise:Promise<any>}>();
  const run=input.createRunner(abort.signal,v=>{resourceStopped=v;});
  const cancel=()=>{abort.abort();};
  const clearDeadline=armDeadline(input.deadline,cancel);
  input.signal.addEventListener('abort',cancel,{once:true});
  const send=(res:ServerResponse,status:number,value?:unknown)=>{
    if(res.destroyed || res.writableEnded)return;
    res.writeHead(status,value===undefined?{}:{'Content-Type':'application/json'});
    res.end(value===undefined?undefined:JSON.stringify(value));
  };
  async function execute(args:any,id:string|number) {
    activeId=id;
    try {
      if (!args || typeof args!=='object' || Array.isArray(args) || Object.keys(args).some(k=>!['argv','cwd','timeoutMs'].includes(k)) ||
          !Array.isArray(args.argv) || !args.argv.length || args.argv.length>1024 || args.argv.some((v:any)=>typeof v!=='string'||v.includes('\0')) ||
          typeof args.cwd!=='string' || !Number.isInteger(args.timeoutMs) || args.timeoutMs<=0) throw Error('Invalid tool command');
      if (path.isAbsolute(args.cwd)) throw Error('cwd must be relative');
      const cwd=await fs.realpath(path.resolve(root,args.cwd));
      if (cwd!==root && !cwd.startsWith(root+path.sep)) throw Error('cwd escaped authorized role directory');
      abort.signal.throwIfAborted();if(stopping||Date.now()>=input.deadline)throw Error('Tool deadline reached');
      toolCalls++;
      const result=await run({argv:args.argv,cwd,timeoutMs:Math.min(120000,args.timeoutMs,input.deadline-Date.now())});
      if(!resourceStopped)throw Error('STOP_UNCONFIRMED: tool command');
      const actual={id,argv:args.argv,cwd,exit:result.exit,timedOut:result.timedOut,stdout:result.stdout,stderr:result.stderr,
        stdoutFile:result.stdoutFile,stderrFile:result.stderrFile,stopConfirmed:resourceStopped};
      try{await fs.appendFile(input.logFile,JSON.stringify(actual)+'\n');}catch(error){healthy=false;throw error;}
      return {content:[{type:'text',text:JSON.stringify({...actual,stdout:(actual.stdout??'').slice(-24000),stderr:(actual.stderr??'').slice(-12000)})}],
        isError:Boolean(result.timedOut||result.exit?.code!==0)};
    } catch(error) {
      if(!resourceStopped)healthy=false;
      return failure(String(error));
    } finally {activeId=undefined;}
  }
  async function handle(req:IncomingMessage,res:ServerResponse) {
    const auth=req.headers.authorization??'',expected='Bearer '+token;
    const received=Buffer.from(auth),wanted=Buffer.from(expected);
    if(received.length!==wanted.length || !timingSafeEqual(received,wanted))return send(res,401);
    if(req.headers.host!==new URL(origin).host || req.headers.origin && req.headers.origin!==origin)return send(res,403);
    if(req.url!=='/mcp')return send(res,404);
    if(req.method!=='POST')return send(res,405);
    if(stopping||abort.signal.aborted||Date.now()>=input.deadline)return send(res,503);
    if(!req.headers['content-type']?.startsWith('application/json'))return send(res,415);
    let size=0;const chunks:Buffer[]=[];
    for await(const chunk of req){size+=chunk.length;if(size>256*1024){req.resume();return send(res,413);}chunks.push(Buffer.from(chunk));}
    let message:any;try{message=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(res,400);}
    if(!message||Array.isArray(message)||message.jsonrpc!=='2.0'||typeof message.method!=='string')return send(res,400);
    const id=message.id;
    if(id===undefined){
      if(message.method==='notifications/cancelled' && message.params?.requestId===activeId && activeId!==undefined)cancel();
      return send(res,202);
    }
    if(typeof id!=='string' && typeof id!=='number')return send(res,400);
    const reply=(result:unknown)=>send(res,200,{jsonrpc:'2.0',id,result});
    const error=(code:number,text:string)=>send(res,200,{jsonrpc:'2.0',id,error:{code,message:text}});
    if(message.method==='initialize'){
      initialized=true;
      return reply({protocolVersion:['2025-03-26','2025-06-18','2025-11-25'].includes(message.params?.protocolVersion)?message.params.protocolVersion:'2025-03-26',
        capabilities:{tools:{}},serverInfo:{name:'avenrail-isolated-tools',version:'1.0.0'}});
    }
    if(!initialized)return error(-32002,'Initialize the session first');
    if(message.method==='ping')return reply({});
    if(message.method==='tools/list')return reply({tools:[tool]});
    if(message.method!=='tools/call')return error(-32601,'Method not found');
    if(message.params?.name!=='run')return error(-32602,'Unknown tool');
    const fingerprint=createHash('sha256').update(JSON.stringify(message.params)).digest('hex');
    const old=cache.get(key(id));
    if(old){if(old.fingerprint!==fingerprint)return error(-32600,'Request ID reused with different parameters');return reply(await old.promise);}
    if(activeId!==undefined)return reply(failure('Another command is still running; do not start concurrent writers'));
    if(cache.size>=128)return reply(failure('Tool call limit reached'));
    const promise=execute(message.params.arguments,id);cache.set(key(id),{fingerprint,promise});
    return reply(await promise);
  }
  const server=createServer((req,res)=>{void handle(req,res).catch(()=>send(res,500));});
  server.headersTimeout=5000;server.requestTimeout=15000;server.maxConnections=8;
  try{
    await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',()=>{server.removeListener('error',reject);resolve();});});
    origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  }catch(error){clearDeadline();input.signal.removeEventListener('abort',cancel);throw error;}
  server.on('error',()=>{healthy=false;cancel();});
  let closing:Promise<{confirmed:boolean;healthy:boolean;toolCalls:number;cancelled:boolean}>|undefined;
  return {config:{type:'http',url:origin+'/mcp',headers:{Authorization:'Bearer '+token}},
    close(){return closing??=(async()=>{
      stopping=true;const cancelled=abort.signal.aborted;cancel();clearDeadline();input.signal.removeEventListener('abort',cancel);
      const stopped=new Promise<void>(resolve=>server.close(()=>resolve()));
      let timeout:NodeJS.Timeout|undefined;
      const drained=await Promise.race([Promise.all([...cache.values()].map(v=>v.promise)).then(()=>true),
        new Promise<boolean>(resolve=>{timeout=setTimeout(()=>resolve(false),10000);})]);
      if(timeout)clearTimeout(timeout);server.closeAllConnections();await stopped;
      return {confirmed:drained&&resourceStopped,healthy,toolCalls,cancelled};
    })();},
  };
}

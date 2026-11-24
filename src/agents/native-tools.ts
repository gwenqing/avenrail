/** Names only; never persist MCP URLs, headers, environment values or authentication configuration. */
export function disableExternalTools(inventory:unknown) {
 if(!Array.isArray(inventory)||inventory.some(s=>!s||typeof s.name!=='string'||! /^[a-zA-Z0-9_-]+$/.test(s.name)))throw Error('Invalid or unsupported native MCP inventory names');
 // CLI override keys are dot-separated strings, not TOML-quoted key expressions.
 // Injected servers may lack a user-config transport table. A complete inert override
 // avoids retaining authentication settings or creating an invalid partial transport.
 return [...new Set(inventory.filter(s=>s.enabled!==false).map(s=>s.name))].flatMap(name=>['-c','mcp_servers.'+name+'={command="/usr/bin/false",enabled=false}']);
}

export type InventoryProbe={stage:'inventory'|'verify-disabled';attempt:number;elapsedMs:number;exitCode:number|null;signal:string|null;errorCode?:string};
type ToolListResult={status:number|null;signal:string|null;error?:NodeJS.ErrnoException;stdout:string};

/** Both probes use the role's actual working directory and effective overrides.
 * Keep only process diagnostics. The listing can contain transport credentials. */
export async function verifiedToolOverrides(list:(args:string[],timeout:number)=>ToolListResult|Promise<ToolListResult>,
    deadline:number,signal:AbortSignal,probes:InventoryProbe[]) {
 async function read(stage:InventoryProbe['stage'],overrides:string[]):Promise<unknown>{
  for(const [index,limit] of [10000,30000].entries()){
   signal.throwIfAborted();
   const start=Date.now(),timeout=Math.min(limit,deadline-start);
   if(timeout<1)throw Error('Deadline reached before native tool preflight: '+stage);
   const r=await list([...overrides,'mcp','list','--json'],timeout);
   const errorCode=r.error?.code;
   const receipt={stage,attempt:index+1,elapsedMs:Date.now()-start,exitCode:r.status,signal:r.signal,...errorCode?{errorCode}:{}};
   probes.push(receipt);
   signal.throwIfAborted();
   if(!r.error&&r.status===0){
    try{return JSON.parse(r.stdout);}catch{throw Error('Malformed native tool inventory JSON during '+stage);}
   }
   const transient=errorCode?['EAGAIN','EINTR','ETIMEDOUT','EBUSY'].includes(errorCode):r.status!==null&&r.status!==0;
   if(!transient||index===1)throw Error('Native tool preflight failed: '+JSON.stringify(receipt));
  }
  throw Error('Native tool preflight exhausted');
 }
 const overrides=disableExternalTools(await read('inventory',[]));
 const effective=await read('verify-disabled',overrides);
 if(disableExternalTools(effective).length)throw Error('External native tools remain enabled after scoped overrides');
 return overrides;
}

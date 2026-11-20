import {AsyncLocalStorage} from 'node:async_hooks';
import {spawn,type SpawnOptions,type ChildProcess} from 'node:child_process';
import {mkdirSync,openSync,writeFileSync,fsyncSync,closeSync,renameSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {LaunchOptions} from 'playwright';

export type ProcessScope={directory:string;owner:{pid:number;boot:string;unique:string};token:string};
export const supervisorFile=fileURLToPath(new URL('../../src/runtime/process-supervisor.py',import.meta.url));
export const pythonPath=process.env.AVENRAIL_PYTHON_PATH??'python3';
const scopes=new AsyncLocalStorage<ProcessScope>();
export function inProcessScope<T>(scope:ProcessScope|undefined,body:()=>Promise<T>){return scope?scopes.run(scope,body):body();}

function reserveResource(kind:string,metadata?:{name:string;endpoint:string}){
 const scope=scopes.getStore();if(!scope)return;
 const directory=path.join(scope.directory,'resources');mkdirSync(directory,{recursive:true});
 const file=path.join(directory,randomUUID()+'.json'),temporary=file+'.tmp';
 const fd=openSync(temporary,'wx',0o600);
 try{writeFileSync(fd,JSON.stringify({owner:scope.owner,token:scope.token,kind,...metadata,status:'RESERVED',createdAt:Date.now()}));fsyncSync(fd);}finally{closeSync(fd);}
 renameSync(temporary,file);const parent=openSync(directory,'r');try{fsyncSync(parent);}finally{closeSync(parent);}
 return file;
}

/** The guard registers and freezes its child before application code can run. */
export function spawnSupervised(executable:string,argv:string[],options:SpawnOptions):ChildProcess{
 const record=reserveResource('command');if(!record)return spawn(executable,argv,options);
 if(!Array.isArray(options.stdio)||options.stdio.length!==3)throw Error('Supervised process needs three explicit stdio entries');
 const child=spawn(pythonPath,[supervisorFile,'run',record],{cwd:options.cwd,env:process.env,shell:false,detached:true,stdio:[...options.stdio,'pipe']});
 const control=child.stdio[3] as import('node:stream').Writable;
 control.on('error',()=>{});
 control.write(JSON.stringify({executable,argv,cwd:options.cwd??process.cwd(),env:options.env??process.env})+'\n');
 return child;
}

/** Playwright still owns its protocol pipes; its process is a journaled guardian. */
export function superviseBrowser(options:LaunchOptions,executable:string):LaunchOptions{
 const record=reserveResource('browser');if(!record)return options;
 return {...options,executablePath:supervisorFile,env:{...options.env,AVENRAIL_GUARD_RECORD:record,AVENRAIL_GUARD_EXECUTABLE:executable}};
}

export function reserveOfflineContainer(name:string,endpoint:string){
 return reserveResource('offline-container',{name,endpoint});
}

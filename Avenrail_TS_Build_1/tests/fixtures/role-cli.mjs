// Explicit CLI wiring fixture. No model, sandbox or database execution.
import vm from 'node:vm';
import {promises as fs} from 'node:fs';
import * as nodeModule from 'node:module';
const captures=[],messages=[];
const processStub={argv:['node','cli',...process.argv.slice(2)],cwd:()=>'/fixture',exitCode:0};
const context=vm.createContext({process:processStub,console:{log:s=>messages.push(JSON.parse(s)),error:s=>messages.push(JSON.parse(s))}});
const modules=new Map();
const unexpected=()=>{throw Error('Unexpected fixture operation');};
const values={
 './executors/types.js':{backendId:v=>{if(!['codex','claude'].includes(v))throw Error('Unsupported executor');return v;}},
 './next.js':{productRoot:'/fixture/product',runNext:async input=>{captures.push(input);return {status:'SUCCESS'};}},
 './preview-next.js':{previewNext:unexpected},'./doctor.js':{doctor:unexpected},'node:child_process':{spawnSync:unexpected},
 'node:fs':{promises:{readFile:async()=> 'Fixture task text'}},'node:path':{default:(await import('node:path')).default},
 './run.js':{runTask:unexpected},'./executors/codex.js':{codexPath:'/fixture/codex'},
 './web.js':{verify:unexpected,serve:unexpected,validateDelivery:unexpected},
};
async function load(id){
 if(modules.has(id))return modules.get(id);
 let mod;
 if(values[id]){const exports=values[id];mod=new vm.SyntheticModule(Object.keys(exports),function(){for(const[k,v]of Object.entries(exports))this.setExport(k,v);},{context});}
 else{
  const name=id==='entry'?'cli':id==='./role-limits.js'?'role-limits':null;if(!name)throw Error('Unexpected import '+id);
  const source=await fs.readFile(new URL('../../src/'+name+'.ts',import.meta.url),'utf8');
  const output=nodeModule.stripTypeScriptTypes?nodeModule.stripTypeScriptTypes(source,{mode:'strip'}):(await import('esbuild')).transformSync(source,{loader:'ts',format:'esm',target:'es2022'}).code;
  mod=new vm.SourceTextModule(output,{context});
 }
 modules.set(id,mod);return mod;
}
const entry=await load('entry');await entry.link(load);await entry.evaluate();
console.log(JSON.stringify({captures,messages,exitCode:processStub.exitCode}));

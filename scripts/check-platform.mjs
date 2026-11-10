import {spawnSync} from 'node:child_process';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir,release} from 'node:os';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const checks=[];
const check=(id,pass,detail)=>checks.push({id,status:pass?'PASS':'FAIL',detail});
const run=(exe,args)=>spawnSync(exe,args,{encoding:'utf8',timeout:10000,maxBuffer:1024*1024});
check('platform',['linux','darwin'].includes(process.platform),{platform:process.platform,kernel:release(),wsl:/microsoft/i.test(release())});
check('node',Number(process.versions.node.split('.')[0])>=22,{version:process.version,executable:process.execPath});
const actualRoot=await fs.realpath(root),temp=await fs.realpath(tmpdir());
check('project-location',actualRoot!==temp&&!actualRoot.startsWith(temp+path.sep)&&!(process.platform==='linux'&&/^\/mnt\/[a-z](?:\/|$)/i.test(actualRoot)),actualRoot);
for(const [id,executable,args] of [['git','git',['--version']],['process-tools','ps',['-p',String(process.pid),'-o','pid=']],['listener-tools','lsof',['-v']]]){
 const r=run(executable,args);check(id,r.status===0,r.error?String(r.error):r.status===0?'Available':(r.stderr||r.stdout).slice(-1000));
}
if(['linux','darwin'].includes(process.platform)){
 const python=process.env.AVENRAIL_PYTHON_PATH??'python3';
 const r=run(python,[path.join(root,'src/runtime/process-supervisor.py'),'identity',String(process.pid)]);
 let identity;try{identity=JSON.parse(r.stdout);}catch{}
 check('kernel-process-identity',r.status===0&&identity?.pid===process.pid&&Boolean(identity.boot&&identity.unique),identity??(r.stderr||String(r.error)).slice(-1000));
}
try{
 const {resolveHostExecutable}=await import('../lib/runtime/executables.js');
 const executable=resolveHostExecutable('codex',process.env.AVENRAIL_CODEX_PATH);
 const version=run(executable,['--version']),help=run(executable,['sandbox','--help']);
 const isLinuxTool=!(process.platform==='linux'&&/^\/mnt\/[a-z](?:\/|$)/i.test(executable));
 check('codex',version.status===0&&isLinuxTool,{executable,version:version.stdout?.trim(),error:version.error?String(version.error):undefined});
 check('codex-isolation-interface',help.status===0&&help.stdout.includes('--permission-profile')&&help.stdout.includes('--include-managed-config'),'Requires explicit permission profiles; no unsandboxed fallback');
}catch(e){check('built-runtime',false,String(e)+'; run npm ci && npm run build first');}
const status=checks.every(c=>c.status==='PASS')?'PASS':'FAIL';
console.log(JSON.stringify({status,scope:'RUNTIME_PREREQUISITES_ONLY',checks,limitations:['Does not call a model or prove authentication, sandbox behavior, browser availability or task completion.']},null,2));
process.exitCode=status==='PASS'?0:3;

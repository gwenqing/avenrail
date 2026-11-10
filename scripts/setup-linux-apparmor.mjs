// Ubuntu may require a per-executable user-namespace permission for Codex.
// Never disable AppArmor or change the host-wide user namespace restriction.
import {promises as fs} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {homedir,tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
if(process.platform!=='linux')process.exit(0);
const restriction=await fs.readFile('/proc/sys/kernel/apparmor_restrict_unprivileged_userns','utf8').catch(e=>{if(e.code==='ENOENT')return '0';throw e;});
if(restriction.trim()!=='1'){console.log('No AppArmor user-namespace profile required.');process.exit(0);}
const triple={arm64:'aarch64-unknown-linux-musl',x64:'x86_64-unknown-linux-musl'}[process.arch];
if(!triple)throw Error('Unsupported architecture for the pinned Codex package');
const codex=await fs.realpath(path.join(homedir(),'.local/lib/node_modules/@openai/codex/node_modules/@openai',`codex-linux-${process.arch}`,'vendor',triple,'bin/codex'));
const binaries=[{binary:codex,label:'codex'}];
if(process.argv.includes('--browser')){
 const {chromium}=await import('playwright');const chrome=await fs.realpath(chromium.executablePath());
 binaries.push({binary:chrome,label:'chromium'});
 let directory=path.dirname(chrome);
 while(path.dirname(directory)!==directory&&!/^chromium-\d+$/.test(path.basename(directory)))directory=path.dirname(directory);
 const revision=/^chromium-(\d+)$/.exec(path.basename(directory))?.[1];
 if(!revision)throw Error('Cannot locate the installed Playwright browser revision');
 const shellRoot=path.join(path.dirname(directory),'chromium_headless_shell-'+revision),shells=[];
 for(const name of await fs.readdir(shellRoot)){
  if(!/^chrome-headless-shell-linux/.test(name)&&name!=='chrome-linux')continue;
  for(const executable of ['chrome-headless-shell','headless_shell']){
   const candidate=path.join(shellRoot,name,executable);
   try{const binary=await fs.realpath(candidate);if(!binary.startsWith(shellRoot+path.sep))throw Error('Browser executable escaped its cache');shells.push(binary);}catch(e){if(e.code!=='ENOENT')throw e;}
  }
 }
 if(shells.length!==1)throw Error('Expected one installed Playwright headless shell; run npx playwright install chromium first');
 binaries.push({binary:shells[0],label:'chromium'});
}
for(const {binary,label} of binaries){
if(/["\\*?{}\[\]\r\n]/.test(binary))throw Error('Codex path contains AppArmor pattern characters; configure an exact executable profile manually.');
const name='avenrail-'+label+'-'+createHash('sha256').update(binary).digest('hex').slice(0,16);
const profile=`# Managed by Avenrail setup; permits only this ${label==='codex'?'Codex':'Chromium'} executable to create user namespaces.\nabi <abi/4.0>,\ninclude <tunables/global>\nprofile ${name} "${binary}" flags=(unconfined) {\n  userns,\n}\n`;
const destination='/etc/apparmor.d/'+name;
const existing=await fs.readFile(destination,'utf8').catch(e=>{if(e.code==='ENOENT')return undefined;throw e;});
if(existing!==undefined&&existing!==profile)throw Error('Existing AppArmor profile differs; refusing to overwrite '+destination);
const stage=await fs.mkdtemp(path.join(tmpdir(),'avenrail-apparmor-'));
const run=(command,args)=>{const r=spawnSync(command,args,{stdio:'inherit'});if(r.error)throw r.error;if(r.status!==0)throw Error(command+' failed ('+r.status+')');};
try{
 const file=path.join(stage,'profile');await fs.writeFile(file,profile,{mode:0o600});
 run('sudo',['install','-m','0644',file,destination]);
 run('sudo',['apparmor_parser','-r',destination]);
 console.log('Installed per-executable AppArmor profile: '+destination);
}finally{await fs.rm(stage,{recursive:true,force:true});}

}

import {tmpdir as platformTmpdir} from 'node:os';
import {join as joinTempPath} from 'node:path';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const output=path.resolve(process.argv[2]??path.join(root,'releases','avenrail-source.tgz'));
const entries=['README.md','AGENTS.md','package.json','package-lock.json','tsconfig.json','tsconfig.tests.json','.gitignore','.env.example','src','tests','scripts','examples','docs','.github','runtime','.dockerignore','.gitattributes'];
const staging=await fs.mkdtemp(joinTempPath(platformTmpdir(),'avenrail-source-package-'));
try{
 const product=path.join(staging,'avenrail');await fs.mkdir(product);
 for(const name of entries)await fs.cp(path.join(root,name),path.join(product,name),{recursive:true,filter:async file=>{
  const stat=await fs.lstat(file);if(stat.isSymbolicLink())throw Error('Unexpected source symlink: '+file);return true;
 }});
 await fs.mkdir(path.dirname(output),{recursive:true});
 const result=spawnSync('tar',[...(process.platform==='darwin'?['--no-xattrs']:[]),'-czf',output,'-C',staging,'avenrail'],{encoding:'utf8',env:{...process.env,COPYFILE_DISABLE:'1'}});
 if(result.status!==0)throw Error(result.stderr||String(result.error));
 console.log(output);
}finally{await fs.rm(staging,{recursive:true,force:true});}

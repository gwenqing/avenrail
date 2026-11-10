import {promises as fs} from 'node:fs';
import path from 'node:path';
export async function readPlanArtifact(scratch:string,confirmation:any){
 if(confirmation?.planFile!=='plan.json')throw Error('Verifier must confirm fixed plan.json');
 const file=path.join(scratch,'plan.json'),stat=await fs.lstat(file);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2*1024*1024)throw Error('Invalid verifier plan artifact');
 const raw=await fs.readFile(file,'utf8');const plan=JSON.parse(raw);
 if(!plan||typeof plan.coverage!=='string'||!Array.isArray(plan.checks))throw Error('Invalid verifier plan structure');
 return raw;
}

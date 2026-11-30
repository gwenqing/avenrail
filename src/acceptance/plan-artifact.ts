import {constants,promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
export type FragmentReceipt = {candidateId:string;scope?:string;requirementIds:string[];digest:string;path:string;status:'UNACCEPTED_FRAGMENTS'|'UNACCEPTED_DRAFT';checks?:number;sources?:number;meaning?:string};

const maxBytes=2*1024*1024;
const itemName=/^item-[\w.-]+\.json$/u;
const priorItemName=/^prior-check-[a-f0-9]{64}\.json$/u;
const sourceName=/^check-[\w.-]+$/u;
const methods=new Set(['command','http','browser','semantic']);

export async function readBoundedArtifact(scratch:string,name:string,limit:number){
 const file=await fs.open(path.join(scratch,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const stat=await file.stat();
  if(!stat.isFile()||stat.nlink!==1||stat.size>limit)throw Error('Invalid verifier artifact: '+name);
  const bytes=await file.readFile();
  if(bytes.length>limit)throw Error('Verifier artifact exceeds size limit');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
 }finally{await file.close();}
}

export async function readFragmentArchive(directory:string,name:'unaccepted-plan-fragments.json'|'unaccepted-plan-draft.json'='unaccepted-plan-fragments.json'){
 return readBoundedArtifact(directory,name,maxBytes+1024*1024);
}

function boundedReader(scratch:string,remaining:number){
 return async(name:string)=>{
  const value=await readBoundedArtifact(scratch,name,remaining);
  remaining-=Buffer.byteLength(value);
  return value;
 };
}
type Reader=ReturnType<typeof boundedReader>;

async function expandArguments(check:any,read:Reader){
 const used:string[]=[];
 if(check?.method!=='command'||!Array.isArray(check.argv))return used;
 for(const [index,arg] of check.argv.entries()){
  if(!arg||typeof arg!=='object')continue;
  if(Object.hasOwn(arg,'browserEvidence'))
   throw Error('Browser evidence must be one argv string "{browserEvidence:CHECK_ID}" with the browser check listed in dependsOn. A JSON object in argv is not supported.');
  if(!Object.hasOwn(arg,'sourceFile'))
   throw Error('Command argv entries must be strings or a sourceFile object naming a check-* file in verifier scratch.');
  if(index===0||Object.keys(arg).length!==1||typeof arg.sourceFile!=='string'||!sourceName.test(arg.sourceFile))
   throw Error('A sourceFile must be one check-* filename in verifier scratch and a non-executable argv position. Example: ["node","-e",{"sourceFile":"check-example.js"}].');
  if(index===1&&typeof check.argv[0]==='string'&&['node','nodejs'].includes(path.basename(check.argv[0])))
   throw Error('Node treats the first argument as a script filename. Use ["node","-e",{"sourceFile":"check-name.js"}] to execute embedded source.');
  check.argv[index]=await read(arg.sourceFile);
  used.push(arg.sourceFile);
 }
 return used;
}

function parseArtifact(raw:string,name:string){
 try{return JSON.parse(raw);}catch(error){throw new SyntaxError(name+': '+String(error));}
}

async function readItem(name:string,read:Reader){
 const raw=await read(name);
 if(priorItemName.test(name)&&name!=='prior-check-'+createHash('sha256').update(raw).digest('hex')+'.json')
  throw Error('Prior diagnostic check changed. Save a reviewed revision as a new item-*.json.');
 const check=parseArtifact(raw,name);
 if(!check||typeof check!=='object'||Array.isArray(check)||Object.hasOwn(check,'checkFile')||
    typeof check.id!=='string'||!check.id.trim()||!methods.has(check.method))
  throw Error('Expected a single verifier check in '+name);
 const sources=await expandArguments(check,read);
 if(check.method==='command'&&(!Array.isArray(check.argv)||!check.argv.length||!check.argv.every((arg:unknown)=>typeof arg==='string')))
  throw Error('Missing command in verifier check '+name);
 if((check.method==='browser'||check.method==='http')&&(!check.service||!Array.isArray(check.steps)||!check.steps.length))
  throw Error('Missing service interactions in verifier check '+name);
 return {check,sources};
}

export async function readPlanArtifact(scratch:string,confirmation:any){
 if(confirmation?.planFile!=='plan.json')throw Error('Verifier must confirm fixed plan.json');
 if(!(await fs.lstat(scratch)).isDirectory())throw Error('Invalid verifier scratch directory');
 const raw=await readBoundedArtifact(scratch,'plan.json',maxBytes),plan=parseArtifact(raw,'plan.json');
 if(!plan||typeof plan.coverage!=='string'||!Array.isArray(plan.checks))throw Error('Invalid verifier plan structure');
 const read=boundedReader(scratch,maxBytes),seen=new Set<string>();
 let expanded=false;
 for(const [index,check] of plan.checks.entries()){
  if(check&&typeof check==='object'&&Object.hasOwn(check,'checkFile')){
   const name=check.checkFile;
   if(Object.keys(check).length!==1||typeof name!=='string'||(!itemName.test(name)&&!priorItemName.test(name))||seen.has(name.toLowerCase()))
    throw Error('A checkFile must refer to one unique item-*.json or supplied prior check in verifier scratch');
   if(seen.size>=256)throw Error('Too many verifier check files');
   seen.add(name.toLowerCase());
   plan.checks[index]=(await readItem(name,read)).check;
   expanded=true;
  }else if((await expandArguments(check,read)).length)expanded=true;
 }
 if(!expanded)return raw;
 const sealed=JSON.stringify(plan);
 if(Buffer.byteLength(sealed)>maxBytes)throw Error('Expanded verifier plan exceeds size limit');
 return sealed;
}

/** Recover independent, unaccepted drafts after a stopped call. The manifest
 * remains the sole authority on check selection and order for confirmation. */
export async function collectPlanFragments(scratch:string){
 const checks:any[]=[],sources:Record<string,string>={};
 const stat=await fs.lstat(scratch).catch(error=>{if(error.code!=='ENOENT')throw error;});
 if(!stat)return {checks,sources};
 if(!stat.isDirectory())throw Error('Invalid verifier scratch directory');
 const names:string[]=[];
 const directory=await fs.opendir(scratch);
 let scanned=0;
 for await(const file of directory){
  if(file.isFile()&&(itemName.test(file.name)||sourceName.test(file.name)))names.push(file.name);
  if(++scanned>=2048)break;
 }
 names.sort();
 const ids=new Set<string>(),used=new Set<string>();
 let remaining=maxBytes-Buffer.byteLength(JSON.stringify({checks,sources}));
 for(const name of names.filter(name=>itemName.test(name)).slice(0,256)){
  try{
   const item=await readItem(name,boundedReader(scratch,remaining));
   const size=Buffer.byteLength(JSON.stringify(item.check))+(checks.length?1:0);
   if(size>remaining||ids.has(item.check.id))continue;
   checks.push(item.check);ids.add(item.check.id);remaining-=size;
   for(const source of item.sources)used.add(source);
  }catch{
   // Partial JSON, missing companion files and unsafe scratch entries are not recoverable checks.
  }
 }
 for(const name of names.filter(name=>sourceName.test(name)&&!used.has(name)).slice(0,256)){
  try{
   const source=await readBoundedArtifact(scratch,name,remaining);
   if(!source.length||source.includes('\0'))continue;
   const size=Buffer.byteLength(JSON.stringify(name))+1+Buffer.byteLength(JSON.stringify(source))+(Object.keys(sources).length?1:0);
   if(size>remaining)continue;
   sources[name]=source;remaining-=size;
  }catch{
   // A single incomplete or oversized source must not discard other drafts.
  }
 }
 return {checks,sources};
}

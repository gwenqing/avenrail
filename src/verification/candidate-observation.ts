import {randomUUID} from 'node:crypto';
import {constants,promises as fs} from 'node:fs';
import path from 'node:path';
import {validateContract,type AcceptanceContract} from '../acceptance/acceptance.js';
import {atomic} from '../orchestration/run.js';
import {digest,fileIdentity,fileManifest} from '../workspace/project.js';
import {candidateFile} from './browser-actions.js';
import {collectOfflinePage,type OfflineObservationIsolation} from './verification-tools.js';

export type CandidateObservationSpec={kind:'file';path:string}|{kind:'offline-page';path:string;selectors?:string[]};
const pathField={type:'string',minLength:1,maxLength:512,description:'One candidate-relative file from the frozen snapshot.'};
const selectorPattern='^(?:[.#][A-Za-z_][A-Za-z0-9_-]*|[A-Za-z][A-Za-z0-9-]*)$';
export const candidateObservationSpecSchema={anyOf:[
 {type:'object',additionalProperties:false,required:['kind','path'],properties:{kind:{type:'string',enum:['file']},path:pathField}},
 {type:'object',additionalProperties:false,required:['kind','path','selectors'],properties:{kind:{type:'string',enum:['offline-page']},path:pathField,
  selectors:{type:'array',maxItems:8,items:{type:'string',maxLength:80,pattern:selectorPattern},description:'Use an empty list to observe the page title and headings. Otherwise use simple tag, #id or .class selectors.'}}},
]};

export function validateCandidateObservationSpec(value:unknown):CandidateObservationSpec{
 if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Expected a structured candidate observation');
 const {kind,path:relative,selectors}=value as Record<string,unknown>;
 if((kind!=='file'&&kind!=='offline-page')||typeof relative!=='string'||!relative||relative.length>512||
    /[\\:\x00-\x1f\x7f]/u.test(relative)||relative.split('/').some(part=>!part||part.startsWith('.')))
  throw Error('Candidate observation requires a canonical relative file path');
 const allowed=kind==='file'?['kind','path']:['kind','path','selectors'];
 if(Object.keys(value).some(key=>!allowed.includes(key)))throw Error('Unknown candidate observation parameter');
 if(kind==='file')return {kind,path:relative};
 if(!/\.html?$/i.test(relative))throw Error('Offline observation requires a candidate HTML file');
 const items=selectors===undefined?[]:selectors;
 if(!Array.isArray(items)||items.length>8||new Set(items).size!==items.length||
    !items.every(s=>typeof s==='string'&&s.length<=80&&new RegExp(selectorPattern).test(s)))
  throw Error('Use up to eight unique simple tag, #id or .class selectors');
 return {kind,path:relative,selectors:[...items]};
}

export function validateObservationRequirementIds(value:unknown,registered:readonly string[]):string[]{
 if(!Array.isArray(value)||!value.length||new Set(value).size!==value.length||
    !value.every(id=>typeof id==='string'&&registered.includes(id)))throw Error('Observation requires unique registered requirement IDs');
 return registered.filter(id=>value.includes(id));
}

type ObservationFacts={kind:'file';path:string;bytes:number;sha256:string;text?:string;truncated:boolean}|
 {kind:'offline-page';path:string;url?:string;title?:string;selectors:{selector:string;count:number;text:string[]}[];pageErrors:string[];screenshot?:string;network?:'none';isolation?:OfflineObservationIsolation;error?:string};
export type CandidateObservationReport={
 purpose:'OBSERVATION';observationId:string;candidateId:string;contractDigest:string;environment:string;
 requirementIds:string[];spec:CandidateObservationSpec;state:'OBSERVED'|'UNAVAILABLE';facts:ObservationFacts;rawRef:string;
};

export async function executeCandidateObservation(input:{
 root:string;work:string;candidateId:string;contract:AcceptanceContract;original:string;requirementIds:unknown;spec:unknown;
 environment:string;deadline:()=>number;signal:AbortSignal;onStop:(confirmed:boolean)=>void;
}):Promise<CandidateObservationReport>{
 const {candidateId,contract,original,signal,environment}=input;
 const ensureActive=()=>{signal.throwIfAborted();if(Date.now()>=input.deadline())throw Error('Observation deadline reached');};
 ensureActive();
 validateContract(contract,original);
 const requirementIds=validateObservationRequirementIds(input.requirementIds,contract.requirements.map(r=>r.id));
 const spec=validateCandidateObservationSpec(input.spec);
 if(!/^[a-f0-9]{64}$/.test(candidateId)||!environment)throw Error('Observation needs a sealed candidate and bound environment');
 const root=await fs.realpath(input.root);
 const project=path.join(root,'candidates',candidateId,'source');
 if(await fs.realpath(project)!==project)throw Error('Escaped candidate snapshot');
 const files=await fileManifest(project);
 if(digest(JSON.stringify(files))!==candidateId)throw Error('Observed candidate no longer matches its sealed identity');
 if(!Object.hasOwn(files,spec.path))throw Error('Observation file is outside the sealed candidate manifest');
 const full=await candidateFile(project,spec.path);
 if(full!==path.join(project,spec.path))throw Error('Escaped candidate file');
 const base=path.join(root,'observations');await fs.mkdir(base,{recursive:true});
 if(await fs.realpath(base)!==base)throw Error('Escaped observation evidence directory');
 const key=digest(JSON.stringify([1,candidateId,contract.digest,environment,requirementIds,spec]));
 const prefix='observation-'+key+'-';
 for(const entry of await fs.readdir(base,{withFileTypes:true})){
  if(!entry.isDirectory()||!entry.name.startsWith(prefix))continue;
  const rawRef=path.join(base,entry.name,'report.json');
  let raw:string;
  try{
   const report=await fs.open(rawRef,constants.O_RDONLY|constants.O_NOFOLLOW);
   try{const stat=await report.stat();if(!stat.isFile()||stat.size>128*1024)throw Error('Invalid cached observation');raw=await report.readFile('utf8');}
   finally{await report.close();}
  }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
  const prior=JSON.parse(raw);
  if(prior.state==='OBSERVED'&&prior.purpose==='OBSERVATION'&&prior.observationId===entry.name&&prior.rawRef===rawRef&&prior.candidateId===candidateId&&
     prior.contractDigest===contract.digest&&prior.environment===environment&&JSON.stringify(prior.requirementIds)===JSON.stringify(requirementIds)&&
     JSON.stringify(prior.spec)===JSON.stringify(spec)){ensureActive();return prior;}
 }
 const observationId=prefix+randomUUID(),dir=path.join(base,observationId),rawRef=path.join(dir,'report.json');
 await fs.mkdir(dir);
 let facts:ObservationFacts,state:CandidateObservationReport['state']='OBSERVED';
 ensureActive();
 if(spec.kind==='file'){
  const fd=await fs.open(full,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
   const stat=await fd.stat();if(!stat.isFile()||stat.size>20*1024*1024)throw Error('Candidate file changed during observation');
   const data=await fd.readFile();
   if(fileIdentity(data,stat.mode)!==files[spec.path])throw Error('Candidate file changed during observation');
   const sample=data.subarray(0,4096);
   const text=sample.includes(0)?undefined:sample.toString('utf8').slice(0,1024);
   facts={kind:'file',path:spec.path,bytes:data.length,sha256:digest(data),...(text===undefined?{}:{text}),truncated:text===undefined?data.length>0:Buffer.byteLength(text)<data.length};
  }finally{await fd.close();}
 }else{
  const work=await fs.mkdtemp(path.join(input.work,'observe-'));
  let stopped=true;
  const onStop=(confirmed:boolean)=>{stopped=confirmed;input.onStop(confirmed);};
  facts={kind:'offline-page',path:spec.path,selectors:[],pageErrors:[]};
  try{
   const capture=await collectOfflinePage({work,signal,deadline:input.deadline,onStop},project,spec.path,spec.selectors??[],dir);
   if(!stopped||capture.error?.includes('STOP_UNCONFIRMED'))throw Error('STOP_UNCONFIRMED: observation browser');
   if(capture.page)Object.assign(facts,capture.page);
   facts.pageErrors=capture.pageErrors;
   if(capture.isolation){facts.network=capture.isolation.network;facts.isolation=capture.isolation;}
   if(capture.screenshot)facts.screenshot='browser-0/page.png';
   if(!capture.complete||!capture.isolation){state='UNAVAILABLE';facts.error='Offline browser could not finish the requested observation';}
  }catch(error){
   if(!stopped||String(error).includes('STOP_UNCONFIRMED'))throw error;
   ensureActive();
   state='UNAVAILABLE';facts.error='Offline browser could not open or observe the candidate in its isolated environment';
  }
  if(digest(JSON.stringify(await fileManifest(project)))!==candidateId)throw Error('Observed candidate changed during capture');
 }
 ensureActive();
 const report:CandidateObservationReport={purpose:'OBSERVATION',observationId,candidateId,contractDigest:contract.digest,
  environment,requirementIds,spec,state,facts,rawRef};
 await atomic(rawRef,report);
 return report;
}

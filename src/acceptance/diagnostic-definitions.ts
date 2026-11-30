import {promises as fs} from 'node:fs';
import path from 'node:path';
import {type AcceptanceContract,diagnosticScope,validateAssignedPlan} from './acceptance.js';
import {readBoundedArtifact} from './plan-artifact.js';
import {planReuseBlockers,readablePlanSources} from './plan-reuse.js';
import {digest,fileManifest} from '../workspace/project.js';

type Context={root:string;work:string;snapshot:string;candidateId:string;contract:AcceptanceContract;
 original:string;environment:string;assigned:string[];history:any[]};
const sameIds=(left:unknown,right:string[])=>Array.isArray(left)&&left.length===right.length&&new Set(left).size===right.length&&new Set(right).size===right.length&&right.every(id=>left.includes(id));
const diagnosticId=/^diagnostic-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const clip=(s:unknown,max:number)=>typeof s==='string'?s.slice(0,max):'';
const maxBytes=2*1024*1024;

function canonicalDefinition(value:any):any {
 if(Array.isArray(value))return value.map(canonicalDefinition);
 if(!value||typeof value!=='object')return value;
 return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonicalDefinition(value[k])]));
}

async function readExecutedGroup(ctx:Context,entry:any,realRoot:string,files:Record<string,string>) {
 const r=entry.result,id=r.diagnosticId,dir=path.join(realRoot,'diagnostics',id);
 if(await fs.realpath(dir)!==dir)return;
 const planRef=path.join(ctx.root,'diagnostics',id,'plan.json'),reportRef=path.join(ctx.root,'diagnostics',id,'report.json');
 if(r.reportRef!==reportRef)return;
 const report=JSON.parse(await readBoundedArtifact(dir,'report.json',4*maxBytes));
 const plan=JSON.parse(await readBoundedArtifact(dir,'plan.json',maxBytes));
 for(const record of [report,plan]){
  if(record.purpose!=='DIAGNOSTIC'||record.diagnosticId!==id||record.candidateId!==ctx.candidateId||
    record.contractDigest!==ctx.contract.digest||record.environment!==ctx.environment||record.planDigest!==r.planDigest||
    !sameIds(record.requirementIds,r.requirementIds))return;
 }
 if(!diagnosticScope(ctx.contract,ctx.original,r.requirementIds)||plan.intentDigest!==report.intentDigest)return;
 if(report.submittedPlan&&!report.intentDigest)return;
 if(report.intentDigest&&(!report.intent||report.intent.request!==entry.decision.request||
    report.intent.expectedObservation!==entry.decision.expectedObservation||
    digest(JSON.stringify(['verification-intent/v1',report.intent.request,report.intent.expectedObservation]))!==report.intentDigest))return;
 if(!sameIds(entry.decision.verificationRequirementIds,r.requirementIds))return;
 if(report.reportRef!==reportRef||report.planRef!==planRef||report.unchanged!==true||
    r.status!=='DIAGNOSTIC_'+report.status||r.intentDigest!==report.intentDigest||
    validateAssignedPlan(plan,ctx.contract,ctx.original,r.requirementIds)!==r.planDigest||
    !readablePlanSources(plan,files)||planReuseBlockers(plan.checks,[ctx.root,ctx.work]).length)return;
 const checks=[];
 for(const c of plan.checks){
  const o=report.observations.find((v:any)=>v.check===c.id);
  const recorded=r.observations?.find((v:any)=>v.check===c.id);
  if(!recorded||!o||recorded.status!==o.status||recorded.method!==c.method||recorded.candidateId!==ctx.candidateId||
     recorded.contractDigest!==ctx.contract.digest||!sameIds(recorded.requirementIds,c.requirementIds)||!['PASS','FAIL'].includes(o.status)||o.purpose!=='DIAGNOSTIC'||o.diagnosticId!==id||o.candidateId!==ctx.candidateId||
     o.contractDigest!==ctx.contract.digest||o.planDigest!==r.planDigest||!sameIds(o.requirementIds,c.requirementIds))return;
  const bytes=JSON.stringify(c),checkFile='prior-check-'+digest(bytes)+'.json';
  const identity=digest(JSON.stringify(canonicalDefinition({...c,requirementIds:[...c.requirementIds].sort()})));
  checks.push({id:c.id,checkFile,dependsOn:c.dependsOn??[],previousStatus:o.status,bytes,identity});
 }
 // Historical reuse may have executed an older definition. Keep the requested objective separate from what the bytes actually did.
 return {planRef,reportRef,priorRequest:clip(entry.decision.request,360),priorExpectedObservation:clip(entry.decision.expectedObservation,240),
  previouslyResubmitted:Boolean(report.submittedPlan),requirementIds:r.requirementIds,unassessedRequirementIds:ctx.contract.requirements.map(r=>r.id).filter(id=>!entry.result.requirementIds.includes(id)),coverage:clip(plan.coverage,320),reuseGuards:plan.reuseGuards,checks};
}

/** Offer immutable definitions as optional inputs. Only the Verifier's next manifest selects them. */
export async function eligibleDiagnosticDefinitions(ctx:Context) {
 const entries=ctx.history.filter(h=>h.decision?.kind==='verify'&&h.result?.purpose==='DIAGNOSTIC'&&
  ['DIAGNOSTIC_PASS','DIAGNOSTIC_FAIL'].includes(h.result.status)&&diagnosticId.test(h.result.diagnosticId)&&
  h.result.candidateId===ctx.candidateId&&h.result.contractDigest===ctx.contract.digest&&
  Array.isArray(h.result.requirementIds)&&h.result.requirementIds.length&&h.result.requirementIds.every((id:string)=>ctx.assigned.includes(id))).reverse();
 if(!entries.length||!/^[a-f0-9]{64}$/.test(ctx.candidateId)||!ctx.environment)return [];
 const files=await fileManifest(ctx.snapshot),realRoot=await fs.realpath(ctx.root);
 if(digest(JSON.stringify(files))!==ctx.candidateId)return [];
 const offers=[],placed=new Set<string>(),seenPlans=new Set<string>();
 let scanned=0;
 let remaining=maxBytes;
 for(const entry of entries){
  if(seenPlans.has(entry.result.planDigest))continue;
  if(++scanned>32)break;
  const group=await readExecutedGroup(ctx,entry,realRoot,files).catch(()=>undefined);
  if(!group)continue;
  seenPlans.add(entry.result.planDigest);
  const fresh=group.checks.filter(c=>!placed.has(c.identity));
  if(!fresh.length||fresh.length+placed.size>32)continue;
  const size=fresh.reduce((sum,c)=>sum+Buffer.byteLength(c.bytes),0);
  if(size>remaining)continue;
  if(Buffer.byteLength(JSON.stringify([...offers,group].map(metadata)))>12000)continue;
  fresh.forEach(c=>placed.add(c.identity));remaining-=size;offers.push(group);
 }
 return offers;
}

type Group=NonNullable<Awaited<ReturnType<typeof readExecutedGroup>>>;
function metadata(group:Group){return {...group,checks:group.checks.map(({bytes,identity,...info})=>info)};}
export function diagnosticDefinitionIds(groups:Group[]){return [...new Set(groups.flatMap(g=>g.checks.map(c=>c.identity)))].sort();}

export async function seedDiagnosticChecks(scratch:string,groups:Group[]) {
 if(!groups.length||!(await fs.lstat(scratch)).isDirectory())return [];
 const offers=[];
 for(const group of groups){
  let ready=true;
  for(const c of group.checks){
   try{await fs.writeFile(path.join(scratch,c.checkFile),c.bytes,{flag:'wx',mode:0o600});}
   catch(error){
    if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;
    if(await readBoundedArtifact(scratch,c.checkFile,maxBytes).catch(()=>undefined)!==c.bytes){ready=false;break;}
   }
  }
  if(ready)offers.push(metadata(group));
 }
 return offers;
}

/** Promote definitions from the latest executed diagnostic. Verdicts always come from a fresh formal execution. */
export async function passingDiagnosticSeed(ctx:Context){
 const entry=ctx.history.slice().reverse().find(h=>h.decision?.kind==='verify'&&h.result?.candidateId===ctx.candidateId&&
  h.result.contractDigest===ctx.contract.digest&&(h.result.verificationId||h.result.diagnosticId));
 if(entry?.result.status!=='DIAGNOSTIC_PASS'||entry.result.environment!==ctx.environment)return;
 const [group]=await eligibleDiagnosticDefinitions({...ctx,history:[entry]});
 if(!group||group.checks.some(c=>c.previousStatus!=='PASS'))return;
 return {digest:entry.result.planDigest,requirementIds:group.requirementIds as string[],
  plan:{contractDigest:ctx.contract.digest,coverage:group.coverage,reuseGuards:group.reuseGuards,checks:group.checks.map(c=>JSON.parse(c.bytes))}};
}

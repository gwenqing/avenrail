import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {validatePlan,type AcceptanceContract} from './acceptance.js';
import {observedSuccessMarker} from './success-marker.js';
import {isDeepStrictEqual} from 'node:util';
const sha = (value:string|Buffer) => createHash('sha256').update(value).digest('hex');
export type ReusablePlan = {
  verificationId:string;candidateId:string;contractDigest:string;planDigest:string;fileDigest:string;
  environment:string;reusable:boolean;reuseBlockers:string[];guardFiles:Record<string,string>;explicitGuards:string[];sourcePaths:string[];
};
const guarded = (file:string) => /(^|\/)(package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|pyproject\.toml|poetry\.lock|uv\.lock|requirements[^/]*\.txt|Cargo\.(toml|lock)|go\.(mod|sum)|Makefile|tsconfig[^/]*\.json|[^/]*\.(test|spec)\.[^/]+)$/.test(file) || /(^|\/)(tests?|__tests__)\//.test(file);
function relativeFile(value:unknown):string {
  if (typeof value !== 'string' || !value || value.includes('\\') || path.posix.isAbsolute(value) ||
      value.split('/').some(p=>!p || p==='.' || p==='..')) throw Error('Reuse guard must be a candidate-relative file');
  return value;
}
function guards(files:Record<string,string>, explicit:string[]) {
  for (const file of explicit) if (!Object.hasOwn(files,file)) throw Error('Missing plan reuse guard: '+file);
  return Object.fromEntries(Object.keys(files).filter(f=>guarded(f)||explicit.includes(f)).sort().map(f=>[f,files[f]]));
}
export function reusePlanSchema(base:any) {
  const schema=structuredClone(base);
  schema.required.push('reuseGuards');schema.properties.reuseGuards={type:'array',items:{type:'string'}};
  return schema;
}
export function planEnvironment(productVersion:string, isolation:string, backend:string):string {
  return sha(JSON.stringify({protocol:1,productVersion,isolation,backend,node:process.version,executable:process.execPath}));
}
/** Prior run-owned paths do not identify stable inputs in a fresh execution or verifier scratch. */
export function planReuseBlockers(checks:unknown,ephemeralRoots:readonly string[]) {
  const definition=JSON.stringify(checks);
  return ephemeralRoots.filter(root=>definition.includes(root)).map(()=> 'Plan references a run-owned absolute path; regenerate candidate-relative checks');
}
/** Same-candidate drafts may only cite files readable in that snapshot. */
export function readablePlanSources(plan:any,files:Record<string,string>) {
  const refs=[...new Set<string>(plan.checks.flatMap((c:any)=>c.sourceRefs.map((s:string)=>s.replace(/^project\//,'').replace(/:\d+(?:-\d+)?$/,''))))];
  if(!Array.isArray(plan.reuseGuards)||[...refs,...plan.reuseGuards].some(f=>typeof f!=='string'||!Object.hasOwn(files,f)))return;
  return refs;
}
export function validatePlanReuseGuards(value:unknown,files:Record<string,string>) {
  if(value!==undefined&&!Array.isArray(value))throw Error('Invalid reuse guards');
  const explicit=[...new Set<string>((value??[] as unknown[]).map(relativeFile))].sort();
  for(const file of explicit)if(!Object.hasOwn(files,file))
    throw Error('Missing plan reuse guard: '+file+'. Use existing candidate-relative file paths or an empty array.');
  return explicit;
}
export function recordReusablePlan(input:{plan:any;sealedBytes:string;files:Record<string,string>;contract:AcceptanceContract;original:string;candidateId:string;verificationId:string;environment:string;ephemeralRoots?:string[]}):ReusablePlan {
  const {plan,files}=input;
  const explicitGuards=validatePlanReuseGuards(plan.reuseGuards,files);
  const sourcePaths=[...new Set<string>(plan.checks.flatMap((c:any)=>(c.sourceRefs??[])
    .filter((s:any)=>typeof s==='string').map((s:string)=>s.replace(/^project\//,'').replace(/:\d+(?:-\d+)?$/,''))))]
    .filter(f=>Object.hasOwn(files,f)).sort();
  // A plan that names an old candidate/workspace must never be rebound to new code.
  const reuseBlockers=planReuseBlockers(plan.checks,input.ephemeralRoots??[]);
  return {verificationId:input.verificationId,candidateId:input.candidateId,contractDigest:input.contract.digest,
    planDigest:validatePlan(plan,input.contract,input.original),fileDigest:sha(input.sealedBytes),environment:input.environment,
    reusable:reuseBlockers.length===0,reuseBlockers,guardFiles:guards(files,explicitGuards),explicitGuards,sourcePaths};
}
/** Reuse is an explicit Controller choice. The complete plan is executed anew, including semantic checks.
 * Guards detect known config/test changes, not arbitrary semantic interface changes.
 */
export async function loadReusablePlan(input:{root:string;id:string;records:ReusablePlan[];contract:AcceptanceContract;original:string;files:Record<string,string>;environment:string}) {
  if (!input.id || !/^[A-Za-z0-9_-]+$/.test(input.id)) throw Error('Invalid reusable verification ID');
  const record=input.records.find(r=>r.verificationId===input.id);
  if (!record || record.reusable!==true || record.contractDigest!==input.contract.digest || record.environment!==input.environment) {
    throw Error('Plan reuse rejected: missing record, changed contract or runtime; request a fresh plan');
  }
  const base=await fs.realpath(path.join(input.root,'verifications'));
  const file=path.join(base,input.id,'plan.json');
  const actual=await fs.realpath(file);
  if (actual!==file || !actual.startsWith(base+path.sep)) throw Error('Reusable plan escaped control directory');
  const stat=await fs.stat(file);
  if (!stat.isFile() || stat.size>4*1024*1024) throw Error('Invalid reusable plan file');
  const bytes=await fs.readFile(file,'utf8');
  if (sha(bytes)!==record.fileDigest) throw Error('Reusable plan changed after sealing');
  const plan=JSON.parse(bytes);
  if (plan.candidateId!==record.candidateId || validatePlan(plan,input.contract,input.original)!==record.planDigest || plan.planDigest!==record.planDigest) {
    throw Error('Reusable plan binding mismatch');
  }
  if (JSON.stringify(guards(input.files,record.explicitGuards))!==JSON.stringify(record.guardFiles) ||
      record.sourcePaths.some(f=>!Object.hasOwn(input.files,f))) {
    throw Error('Plan reuse rejected: configuration, test harness, guard or source entry point changed');
  }
  // Discard old candidate identity. Caller seals a NEW plan and creates all new observations.
  const {candidateId,planDigest,...definition}=plan;
  return {plan:definition,from:{verificationId:record.verificationId,candidateId:record.candidateId,planDigest:record.planDigest}};
}

/** Explicit same-run retry after interrupted checking or finalization. It reuses definitions only. */
export async function loadSealedPlanRetry(input:{root:string;id:string;candidateId:string;contract:AcceptanceContract;original:string;records?:ReusablePlan[];repairSuccessMarkers?:boolean}) {
  if (!/^\d+-\d+$/.test(input.id)) throw Error('Invalid sealed verification ID');
  const base=await fs.realpath(path.join(input.root,'verifications'));
  const dir=path.join(base,input.id);
  const file=path.join(dir,'plan.json');
  if (await fs.realpath(file)!==file) throw Error('Sealed plan escaped its control directory');
  const report=await fs.readFile(path.join(dir,'report.json'),'utf8').then(JSON.parse,error=>{
    if(error.code!=='ENOENT')throw error;
    return null;
  });
  const bytes=await fs.readFile(file,'utf8'),plan=JSON.parse(bytes);
  if(plan.candidateId!==input.candidateId || validatePlan(plan,input.contract,input.original)!==plan.planDigest)
    throw Error('Sealed plan binding mismatch');
  const observations=JSON.parse(await fs.readFile(path.join(dir,'observations.json'),'utf8'));
  if(!Array.isArray(observations)||!observations.length||observations.some(o=>o.verificationId!==input.id||
    o.candidateId!==input.candidateId||o.contractDigest!==input.contract.digest||o.planDigest!==plan.planDigest))
    throw Error('Recorded observations do not match the sealed plan');
  if(!input.repairSuccessMarkers&&observations.some(o=>o.status==='FAIL'||o.status==='BLOCKED'))
    throw Error('Sealed plan has a failed or blocked assertion; review its definitions before retrying');
  const markerCorrections:{checkId:string;previousExpected:string;newExpected:string}[]=[];
  if(input.repairSuccessMarkers){
    const failed=observations.filter(o=>o.status!=='PASS');
    if(!report||!failed.length)throw Error('Success-marker correction requires a completed failed verification');
    for(const observation of failed){
      const check=plan.checks.find((c:any)=>c.id===observation.check);
      const marker=observedSuccessMarker(observation);
      if(!check||!marker||check.method!=='command'||check.expectedExit!==0||
        check.expectedStdout!==observation.expected.stdoutIncludes||!isDeepStrictEqual(check.argv,observation.argv))
        throw Error('Could not prove a success-marker mismatch for '+observation.check);
      markerCorrections.push({checkId:check.id,previousExpected:check.expectedStdout,newExpected:marker});
      check.expectedStdout=marker;
    }
  }
  if(report){
    const record=input.records?.find(r=>r.verificationId===input.id);
    const corrected=new Set(markerCorrections.map(change=>change.checkId));
    const exercised=new Set(observations.filter(o=>o.status==='PASS'||corrected.has(o.check)).map(o=>o.check));
    if(report.status!==(corrected.size?'FAIL':'PASS')||report.unchanged!==true||report.verificationId!==input.id||
      report.candidateId!==input.candidateId||report.contractDigest!==input.contract.digest||
      report.planDigest!==plan.planDigest||record?.fileDigest!==sha(bytes)||
      plan.checks.some((check:any)=>check.required&&!exercised.has(check.id)))
      throw Error('Completed verification must be a recorded passing attempt or verified success-marker repair');
    if(corrected.size&&(!Array.isArray(report.observations)||
      report.observations.some((o:any)=>!corrected.has(o.check)&&o.status!=='PASS')))
      throw Error('The prior report contains another unresolved result');
  }
  const {candidateId,planDigest,...definition}=plan;
  return {plan:definition,from:{verificationId:input.id,candidateId,planDigest,
    mode:markerCorrections.length?'success-marker-retry':report?'completed-plan-retry':'interrupted-plan-retry',markerCorrections}};
}

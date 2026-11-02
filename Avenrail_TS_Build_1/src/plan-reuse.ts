import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {validatePlan,type AcceptanceContract} from './acceptance.js';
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
export function recordReusablePlan(input:{plan:any;sealedBytes:string;files:Record<string,string>;contract:AcceptanceContract;original:string;candidateId:string;verificationId:string;environment:string;ephemeralRoots?:string[]}):ReusablePlan {
  const {plan,files}=input;
  if (plan.reuseGuards!==undefined && !Array.isArray(plan.reuseGuards)) throw Error('Invalid reuse guards');
  const explicitGuards=[...new Set<string>((plan.reuseGuards??[]).map(relativeFile))].sort();
  const sourcePaths=[...new Set<string>(plan.checks.flatMap((c:any)=>(c.sourceRefs??[])
    .filter((s:any)=>typeof s==='string').map((s:string)=>s.replace(/^project\//,'').replace(/:\d+(?:-\d+)?$/,''))))]
    .filter(f=>Object.hasOwn(files,f)).sort();
  // A plan that names an old candidate/workspace must never be rebound to new code.
  const definition=JSON.stringify(plan.checks);
  const reuseBlockers=(input.ephemeralRoots??[]).filter(root=>definition.includes(root)).map(()=> 'Plan references a run-owned absolute path; regenerate candidate-relative checks');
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

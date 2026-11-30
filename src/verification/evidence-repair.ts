import {createHash} from 'node:crypto';
import path from 'node:path';
import {promises as fs} from 'node:fs';
import {readBoundedArtifact} from '../acceptance/plan-artifact.js';
import {browserEvidenceId,browserTextInput} from './browser-evidence.js';

type Capture={name:string;selector:string;textCount:number};
type Producer={id:string;captures:Capture[];requirementIds:string[]};
export type EvidenceRepair={verificationId:string;consumer:string;consumerRequirements:string[];producers:Producer[];requirementIds:string[];
    definitionDigest:string;exception:string;reportedName?:string;reportRef:string};

function definitionDigest(cmd:any,sources:any[]){
    return createHash('sha256').update(JSON.stringify([cmd.argv,cmd.expectedExit,cmd.expectedStdout,cmd.timeoutMs,
        sources.map(c=>[c.service,c.steps,c.timeoutMs])])).digest('hex');
}

/** Join the failed consumer to its actual producers through the sealed plan, never by requirement overlap alone. */
export async function evidenceRepairs(root:string,state:any):Promise<EvidenceRepair[]>{
    const contract=state.acceptanceContract?.digest;
    const report=state.verification??state.history?.findLast((h:any)=>h.result?.verificationId&&
        h.result.candidateId===state.candidateId&&h.result.contractDigest===contract)?.result;
    const id=report?.verificationId;
    if(!id||!/^\d+-\d+$/.test(id)||report.status!=='FAIL'||report.unchanged!==true||
        report.candidateId!==state.candidateId||report.contractDigest!==contract)return [];
    if(!report.observations?.some((o:any)=>o.required&&o.method==='command'&&o.status==='FAIL'))return [];
    const record=state.planRecords?.find((r:any)=>r.verificationId===id&&r.candidateId===state.candidateId&&
        r.contractDigest===contract&&r.environment===state.planEnvironment&&r.planDigest===report.planDigest);
    if(!record)return [];
    const dir=path.join(root,'verifications',id);
    if(await fs.realpath(dir)!==path.join(await fs.realpath(root),'verifications',id))throw Error('Invalid verification plan directory: '+id);
    const bytes=await readBoundedArtifact(dir,'plan.json',2*1024*1024);
    if(createHash('sha256').update(bytes).digest('hex')!==record.fileDigest)throw Error('Recorded evidence producer plan changed: '+id);
    const plan=JSON.parse(bytes);
    if(plan.candidateId!==state.candidateId||plan.planDigest!==record.planDigest||plan.contractDigest!==contract)return [];
    const rows=report.observations.filter((o:any)=>o.verificationId===id&&o.candidateId===state.candidateId&&
        o.contractDigest===contract&&o.planDigest===record.planDigest);
    const repairs:EvidenceRepair[]=[];
    for(const cmd of plan.checks){
        if(cmd.method!=='command'||!cmd.required)continue;
        const failure=rows.find((o:any)=>o.check===cmd.id&&o.method==='command'&&o.status==='FAIL');
        if(!failure)continue;
        const producers:Producer[]=[];
        for(const name of new Set<string>(cmd.argv.map(browserEvidenceId).filter(Boolean))){
            const source=plan.checks.find((c:any)=>c.id===name&&c.method==='browser'&&cmd.dependsOn?.includes(name));
            const row=rows.find((o:any)=>o.check===name&&o.status==='PASS'&&o.method==='browser');
            if(!source||!row)continue;
            const captures:Capture[]=(row.observations??[]).filter((s:any)=>s.action==='captureText'&&Array.isArray(s.actual))
                .map((s:any)=>({name:s.value,selector:s.selector,textCount:s.actual.length}));
            producers.push({id:name,requirementIds:source.requirementIds,captures});
        }
        if(!producers.length)continue;
        const exception=String(failure.stderr??'').split('\n').find(line=>/^(?:[\w.]*Error|AssertionError)\b[^\n]*:/.test(line))?.slice(0,400)??String(failure.error??'Inspect the failed command assertion in the report.').slice(0,400);
        // The exception is an untrusted diagnostic hint. Existence and cardinality come only from executed steps.
        const reportedName=failure.missingBrowserText?.name??/\b(?:missing|unknown)\b.*?\b(?:capture|observation)\s*:?\s+['"]?([\w-]+)['"]?$/i.exec(exception)?.[1];
        if(!reportedName||producers.some(p=>p.captures.some(c=>c.name===reportedName&&c.textCount>0)))continue;
        const requirementIds=[...new Set<string>([...cmd.requirementIds,...producers.flatMap(p=>p.requirementIds)])];
        repairs.push({verificationId:id,consumer:cmd.id,consumerRequirements:cmd.requirementIds,producers,requirementIds,definitionDigest:definitionDigest(cmd,producers.map(p=>plan.checks.find((c:any)=>c.id===p.id))),exception,reportedName,reportRef:path.join(dir,'report.json')});
    }
    return repairs;
}

export function explainEvidenceRepair(repair:EvidenceRepair){
    return {consumer:repair.consumer,requirementIds:repair.requirementIds,reportRef:repair.reportRef,planRef:path.join(path.dirname(repair.reportRef),'plan.json'),exception:repair.exception,reportedName:repair.reportedName,
        producers:repair.producers.map(p=>({id:p.id,reportedCapture:repair.reportedName?
            p.captures.find(c=>c.name===repair.reportedName)??{name:repair.reportedName,status:'NOT_EXPORTED'}:undefined,captures:p.captures.slice(0,32)})),
        instruction:'Repair the browser producer and dependent command together. Compare the reported lookup with the captured names, selectors and text counts. Empty arrays mean the selector matched no nodes. Use real page observations and preserve each original behavior assertion.'};
}

/** During this repair the Verifier keeps the original public check IDs and fresh evidence argument. */
export function checkEvidenceRepairPlan(plan:any,repair:EvidenceRepair){
    const cmd=plan.checks.find((c:any)=>c.id===repair.consumer&&c.method==='command'&&c.required);
    if(!cmd||!repair.consumerRequirements.every(id=>cmd.requirementIds?.includes(id))||!repair.producers.every(p=>
        cmd.dependsOn?.includes(p.id)&&cmd.argv?.some((arg:string)=>browserEvidenceId(arg)===p.id)&&
        plan.checks.some((c:any)=>c.id===p.id&&c.method==='browser'&&p.requirementIds.every(id=>c.requirementIds?.includes(id)))))
        throw Error('CHECKER_PLAN_INVALID: Restore the failed producer/consumer dependency and exercise it in this repair. '+JSON.stringify(explainEvidenceRepair(repair)));
    if(definitionDigest(cmd,repair.producers.map(p=>plan.checks.find((c:any)=>c.id===p.id)))===repair.definitionDigest)
        throw Error('CHECKER_PLAN_INVALID: The failed evidence producer and consumer are unchanged. '+JSON.stringify(explainEvidenceRepair(repair)));
    const namedSources=repair.producers.filter(p=>p.captures.some(c=>c.name===repair.reportedName));
    for(const producer of namedSources.length?namedSources:repair.producers.length===1?repair.producers:[]){
        const source=plan.checks.find((c:any)=>c.id===producer.id);
        if(repair.reportedName&&source.steps?.some((s:any)=>s.action==='captureText')&&
           !cmd.argv.some((arg:string)=>browserTextInput(arg)?.producer===producer.id))
            throw Error('CHECKER_PLAN_INVALID: Bind the repaired text lookup as a {browserText:CHECK_ID:CAPTURE_NAME} argv input from '+producer.id+
                '. Use its JSON array in the original assertion. Available captureText names: '+JSON.stringify(source.steps.filter((s:any)=>s.action==='captureText').map((s:any)=>s.value)));
    }
}

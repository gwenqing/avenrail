/** Node can print an entire generated source line before the exception and stack. */
export function diagnosticExcerpt(stderr:unknown){
 if(typeof stderr!=='string'||stderr.length<=1600)return typeof stderr==='string'?stderr:undefined;
 return stderr.slice(0,320)+'\n[excerpt; see raw evidence]\n'+stderr.slice(-1200);
}

/** Diagnostic routing is advisory. It never changes status, waives a failure, or proves a product defect. */
export function failureDiagnosis(o:any){
 if(o.status==='PASS')return null;
 const result=(category:string,nextAction:string,reason:string)=>({category,nextAction,reason,acceptanceEffect:'NONE'});
 if(o.status==='BLOCKED')return result('DEPENDENCY_BLOCKED','resolve-prerequisite','This check did not execute');
 if(o.failureKind==='INTERRUPTED')return result('INTERRUPTED','recover-execution','Execution was interrupted; correctness is unknown');
 if(o.failureKind==='CHECKER_SYNTAX'||o.failureKind==='CHECKER_PLAN_INVALID')return result('CHECKER_INVALID','repair-checker','Generated checker failed preflight');
 const error=String(o.error??'');
 const invalidSelector=o.method==='browser'&&Array.isArray(o.observations)&&o.observations.some((step:any)=>
  step.status==='FAIL'&&/SyntaxError/.test(step.error??'')&&/not a valid selector|invalid selector/i.test(step.error??''));
 if(invalidSelector)return result('CHECKER_INVALID','repair-checker','The browser rejected the checker selector before its assertion ran');
 if(error.includes('IMPLEMENTATION_INCOMPLETE:'))return result('IMPLEMENTATION_INCOMPLETE','implement-requested-deliverables','Produced artifacts do not meet original requested output types; no acceptance verdict was made');
 if(error.includes('ORIGINAL_SCOPE_INCOMPLETE:'))return result('SCOPE_INCOMPLETE','complete-requirement-registry','Original scope is missing or uncertain; no product verdict was made');
 if(o.status==='ERROR'&&/CHECKER_PLAN_INVALID:|Unknown capture:|strict mode violation|Invalid HTTP action|Invalid browser action|Unknown engine/i.test(error))
  return result('CHECKER_INVALID','repair-checker','Runner could not interpret or uniquely locate the requested interaction');
 if(o.failureKind==='PREPARATION_FAILED')return result('PREPARATION_FAILED','diagnose-preparation','Fixture/setup failed; inspect evidence before attributing to product or environment');
 if(o.failureKind==='SERVICE_STARTUP_FAILED')return result('SERVICE_STARTUP_FAILED','diagnose-startup','Service did not become ready; product and environment causes remain possible');
 if(o.status==='INCONCLUSIVE')return result('EVIDENCE_INSUFFICIENT','collect-evidence','Evidence cannot establish the requirement');
 if(o.status==='ERROR')return result('EXECUTION_ERROR','diagnose-execution','Execution error does not establish a product defect');
 return result('ASSERTION_MISMATCH','compare-checker-and-product','Compare expected and actual evidence against the original requirement before changing product or checker');
}

export const diagnosisPolicy='Failure diagnosis is routing advice, never acceptance evidence. CHECKER_INVALID: repair the checker preserving the business assertion. DEPENDENCY_BLOCKED: did not execute. EVIDENCE_INSUFFICIENT: collect missing evidence. ASSERTION_MISMATCH: inspect both expected and actual against the original requirement; do not automatically edit the product or weaken the assertion. Preserve all historical failures and rerun corrected checks.';

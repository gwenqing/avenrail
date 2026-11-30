export function classifyFailure(text:string):{category:string;necessaryCondition:string;code?:string;schemaPath?:string}{
 if(/invalid_json_schema|invalid schema for response_format/i.test(text)){
  const schemaPath=text.match(/\bschema path (\/[\w./~%-]{1,512})/i)?.[1];
  return {category:'CONFIGURATION',code:'invalid_json_schema',schemaPath,
   necessaryCondition:'The provider rejected the output schema'+(schemaPath?' at '+schemaPath:'')+'. Correct the request schema before retrying.'};
 }
 if(/model_not_found|model is not supported/i.test(text))return {category:'CONFIGURATION',necessaryCondition:'Select an available model before retrying.'};
 if(/input_too_large|input exceeds the maximum length/i.test(text))return {category:'INPUT_TOO_LARGE',necessaryCondition:'Use a bounded evidence index and read the full records by reference before retrying.'};
 if(/not logged in|missing.*(api.key|authentication)|unauthorized|\b401\b|authentication|token.*expired|refresh.token/i.test(text))return {category:'AUTH',necessaryCondition:'Restore a valid native Codex login; existing credentials are not modified automatically.'};
 if(/quota|usage limit|rate.limit|\b429\b|credits.*exhaust|insufficient_quota/i.test(text))return {category:'QUOTA',necessaryCondition:'Available model quota or rate limit reset.'};
 if(/operation not permitted|permission denied|eacces|eperm|read.only/i.test(text))return {category:'PERMISSION',necessaryCondition:'An authorized runtime with the required native filesystem/process permissions; do not disable the sandbox.'};
 if(/enoent|executable doesn.t exist|browser.*not found|command not found|cannot find module/i.test(text))return {category:'TOOL_MISSING',necessaryCondition:'Install or restore the named trusted executable/dependency.'};
 if(/tls|network|connection|timed out|timeout|stream disconnected|dns|enotfound|econn/i.test(text))return {category:'NETWORK',necessaryCondition:'Restore access to the configured native model service.'};
 return {category:'EXECUTOR_ERROR',necessaryCondition:'Inspect the saved native CLI error and arguments; no successful generation was established.'};
}

export type RoleConfigurationBlock = {
 role:string; backend:string; model:string|null; requestKey:string; schemaDigest:string|null;
 code?:string; schemaPath?:string; alternateOf?:string; reason:string; rawRef:string;
};

export class RoleConfigurationError extends Error {
 readonly block:RoleConfigurationBlock;
 constructor(block:RoleConfigurationBlock){
  super(block.role+' ('+block.backend+'): '+block.reason+' Evidence: '+block.rawRef);
  this.block=block;
 }
}

export class CheckerReviewBindingError extends Error {}

export class SupervisorReplan extends Error {}
export class SupervisorReviewUnavailable extends Error {}

/** A stopped Verifier exhausted its own allowance without returning a readable plan. */
export class VerifierDraftTimeout extends Error {
 readonly evidence:string;
 readonly requirementIds:string[];
 constructor(evidence:string,requirementIds:string[]=[]){
  super('Verifier planning timed out without a plan draft. Evidence: '+evidence+
   (requirementIds.length?' Pending requirements: '+requirementIds.join(', ')+'. Resume with new evidence or a changed Verifier budget.':''));
  this.evidence=evidence;
  this.requirementIds=requirementIds;
 }
}

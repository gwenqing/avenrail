/** Agent protocol and tool isolation are separate boundaries. A GENERATED call is not task SUCCESS. */
export type BackendId = 'codex'|'claude';
export type NativeRequest = {
  work:string;dir:string;prompt:string;threadId?:string;deadline:number;signal:AbortSignal;
  authStore?:'ephemeral';sandbox?:'read-only'|'workspace-write';schema?:string;
  scoped?:boolean;loopback?:boolean;readRoots?:string[];scratch?:string;
};
export type NativeResult = {
  status:string;stopConfirmed:boolean;work:string;threadId?:string;outputMessage?:string;
  backend?:BackendId;usage?:unknown;failure?:unknown;[key:string]:any;
};
export interface AgentBackend {id:BackendId;execute(request:NativeRequest):Promise<NativeResult>}
export function backendId(value:unknown):BackendId {
  if (value !== 'codex' && value !== 'claude') throw Error('Unsupported executor: '+String(value));
  return value;
}
export function sessionFor(state:any, backend:BackendId):string|undefined {
  if (state.executorSession) return state.executorSession.backend===backend ? state.executorSession.id : undefined;
  // Old checkpoints only used Codex. A legacy opaque ID must never be sent to another backend.
  return backend==='codex' && (state.executorBackend??'codex')==='codex' ? state.executorThread : undefined;
}
/** Namespace native sessions on resume; never reset budgets, artifacts or failure history. */
export function selectBackendState(state:any,backend:BackendId,resuming:boolean,invalidateVerification:()=>void) {
  if(resuming && (state.executorBackend??'codex')!==backend){
    if(state.stopConfirmed!==true)throw Error('Cannot switch backend before writer stop is confirmed');
    state.backendChanges??=[];
    state.backendChanges.push({at:Date.now(),from:state.executorBackend??'codex',to:backend,
      invalidatedVerificationId:state.verificationId??'',reason:'Backend switch requires fresh verification and backend-scoped sessions'});
    delete state.executorThread;delete state.executorSession;
    invalidateVerification();
  }
  state.executorBackend=backend;
}

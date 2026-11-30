import type {FragmentReceipt} from '../acceptance/plan-artifact.js';
/** Agent protocol and tool isolation are separate boundaries. A GENERATED call is not task SUCCESS. */
export type BackendId = 'codex'|'claude'|'opencode'|'codebuddy';
export type NativeRequest = {
  work:string;dir:string;prompt:string;threadId?:string;deadline:number;signal:AbortSignal;model?:string;
  connection?:import('./model-connection.js').ModelConnection;
  maxBudgetUsd?:number;authStore?:'ephemeral';sandbox?:'read-only'|'workspace-write';schema?:string;
  taskEnvironment?:Record<string,string>;
  dependencyNetwork?:boolean;
  writeRoots?:string[];readOnlyRoots?:string[];denyRoots?:string[];
  scoped?:boolean;loopback?:boolean;readRoots?:string[];scratch?:string;
};
export type NativeResult = {
  planCandidateId?:string; planDraft?:FragmentReceipt; planFragments?:FragmentReceipt;
  browserHandoff?:{reason:string;origin:string;nativeStatus:string;rawRef:string};

  status:string;stopConfirmed:boolean;work:string;threadId?:string;outputMessage?:string;
  backend?:BackendId;usage?:unknown;failure?:unknown;[key:string]:any;
};
export interface AgentBackend {id:BackendId;execute(request:NativeRequest):Promise<NativeResult>}
export function backendId(value:unknown):BackendId {
  if (value !== 'codex' && value !== 'claude' && value !== 'opencode' && value !== 'codebuddy') throw Error('Unsupported executor: '+String(value));
  return value;
}
export function modelId(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/\[\]-]{0,127}$/.test(value))
    throw Error('Invalid model ID');
  return value;
}

export function selectModelState(state: any, backend: BackendId, selection: string | null | undefined,
                                 resuming: boolean, invalidateVerification: () => void) {
  const previous = state.executorModel ?? null;
  const sameBackend = (state.executorBackend ?? 'codex') === backend;
  const next = selection === undefined ? (sameBackend ? previous : null) : selection;
  if (next !== null) modelId(next);
  if (resuming && previous !== next) {
    if (!state.stopConfirmed) throw Error('Cannot switch model before writer stop is confirmed');
    state.modelChanges ??= [];
    state.modelChanges.push({at:Date.now(), from:previous, to:next, backend,
      invalidatedVerificationId:state.verificationId ?? ''});
    delete state.executorThread;
    delete state.executorSession;
    if (sameBackend) invalidateVerification();
  }
  state.executorModel = next;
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

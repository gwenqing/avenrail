import path from 'node:path';
import type {AcceptanceContract} from '../acceptance/acceptance.js';

export type VerificationRecord = {
  candidateId:string;verificationId:string;contractDigest:string;planDigest:string;status:string;
  [key:string]:unknown;
};
// Existing on-disk runs retain their extra fields. Only publication transitions are centralized here.
export type RunState = {
  candidateId:string;verificationId:string;verification:VerificationRecord|null;
  acceptanceContract?:AcceptanceContract;stopConfirmed:boolean;status:string;
  calls:any[];[key:string]:any;
};
export type StateWriter = (file:string,value:unknown)=>Promise<void>;

/** Single serialized publication path. A failed write poisons subsequent writes;
 * it cannot be followed by a later successful SUCCESS snapshot in this process.
 * This is NOT a write-ahead log or automatic recovery from an ambiguous side effect.
 */
export function createRunStore(root:string,state:RunState,write:StateWriter) {
  let queue:Promise<void> = Promise.resolve();
  function save() {
    // Capture now, not when the previous I/O finishes (no late mutation of queued snapshots).
    const snapshot = structuredClone(state);
    queue = queue.then(()=>write(path.join(root,'run.json'),snapshot));
    return queue;
  }
  function invalidateVerification(clearCoverage=false) {
    state.verification=null;state.verificationId='';
    if (clearCoverage) state.lastCoverageReview=null;
  }
  function publishContract(contract:AcceptanceContract) {
    state.acceptanceContract=contract;invalidateVerification(true);
  }
  function publishCandidate(candidateId:string) {
    if (!state.stopConfirmed || !candidateId) throw Error('Cannot publish a candidate without confirmed stop and identity');
    state.candidateId=candidateId;invalidateVerification();
  }
  function recordCall(role:string,call:any) {
    state.calls.push(call);
    if (role==='executor' && call.threadId) state.executorThread=call.threadId;
    state.stopConfirmed=call.stopConfirmed===true;
  }
  function publishVerification(report:VerificationRecord) {
    if (!state.stopConfirmed || report.candidateId!==state.candidateId ||
        !report.verificationId || !report.planDigest || !state.acceptanceContract ||
        report.contractDigest!==state.acceptanceContract.digest) {
      throw Error('Cannot publish stale or unconfirmed verification');
    }
    state.verificationId=report.verificationId;state.verification=report;
  }
  function publishDelivery(delivery:string,coverage:unknown) {
    const v=state.verification;
    if (!state.stopConfirmed || !v || v.status!=='PASS' || v.candidateId!==state.candidateId ||
        v.verificationId!==state.verificationId || !state.acceptanceContract ||
        v.contractDigest!==state.acceptanceContract.digest) throw Error('Cannot publish unbound delivery');
    // The caller must have passed finalizationBinding and coverageGate and persisted the report.
    state.delivery=delivery;state.coverage=coverage;state.status='SUCCESS';
  }
  return {save,invalidateVerification,publishContract,publishCandidate,recordCall,publishVerification,publishDelivery};
}

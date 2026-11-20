export function codexOutput(raw:string):string {
  const messages=raw.trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))
    .filter(e=>e?.type==='item.completed' && e.item?.type==='agent_message');
  const text=messages.at(-1)?.item.text ?? '';
  if (typeof text!=='string') throw Error('Invalid Codex final output');
  return text;
}
/** Strict terminal parsing. Recovered intermediate assistant messages never substitute for result.success. */
export function claudeOutput(raw:string, structured=false, expectedSession?:string) {
  let malformed=!!raw && !raw.endsWith('\n'), session:string|undefined, result:any;
  const errors:string[]=[];
  for (const line of raw.split('\n').filter(Boolean)) {
    try {
      const e=JSON.parse(line);
      if (!e || typeof e!=='object' || typeof e.type!=='string') { malformed=true;continue; }
      if (e.session_id) {
        if (typeof e.session_id!=='string' || session && session!==e.session_id) {malformed=true;errors.push('SESSION_MISMATCH');}
        else session=e.session_id;
      }
      if (e.type==='result') {
        if (result) malformed=true;
        result=e;
        if (e.subtype!=='success' || e.is_error!==false) errors.push(e.is_error===true&&typeof e.result==='string'&&/not logged in/i.test(e.result)?'Not logged in':String(e.subtype??'failed-result'));
      } else if (result && ['assistant','user','stream_event'].includes(e.type)) malformed=true;
      if (e.type==='error') errors.push(JSON.stringify(e));
    } catch { malformed=true; }
  }
  if (expectedSession && session!==expectedSession) errors.push('SESSION_MISMATCH');
  const value=structured ? result?.structured_output : result?.result;
  const outputMessage=structured && value!==undefined ? JSON.stringify(value) : typeof value==='string' ? value : undefined;
  return {complete:!malformed && !errors.length && !!session && result?.subtype==='success' &&
    result?.is_error===false && outputMessage!==undefined,
    malformed,errors,threadId:session,outputMessage,usage:result?.usage??null,
    reportedCostUsd:typeof result?.total_cost_usd==='number' ? result.total_cost_usd : null};
}

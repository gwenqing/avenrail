import {performance} from 'node:perf_hooks';

export type MetricSpan = {
  id: number;
  category: string;
  name: string;
  startedAt: number;
  durationMs: number | null;
  status: string;
  inputBytes?: number;
  outputBytes?: number;
  invoked?: boolean;
  cleanupMs?: number | null;
  stopConfirmed?: boolean | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cachedInputTokens?: number | null;
  rawRef?: string;
};
export type RuntimeMetrics = {
  version: 1;
  firstRecordedAt: number;
  uninstrumentedPriorCalls: number;
  spans: MetricSpan[];
  contexts: {revision:number; bytes:number; fullFactsBytes:number; historyCount:number}[];
};
const numberOrUnknown = (value:unknown):number|null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/** Timings are inclusive: nested spans must NOT be added to obtain wall time. */
export function createRuntimeMetrics(
  previous: RuntimeMetrics | undefined,
  priorCallCount = 0,
  clock: {wall:()=>number; monotonic:()=>number} = {wall:Date.now, monotonic:()=>performance.now()},
) {
  const data:RuntimeMetrics = previous?.version === 1 ? structuredClone(previous) : {
    version:1, firstRecordedAt:clock.wall(), uninstrumentedPriorCalls:priorCallCount,
    spans:[], contexts:[],
  };
  // A saved in-flight measurement is not a zero-duration successful call on resume.
  for (const span of data.spans) if (span.durationMs === null && span.status === 'RUNNING') span.status = 'INTERRUPTED';
  let nextId = data.spans.reduce((id, span)=>Math.max(id, span.id),0)+1;
  async function measure<T>(category:string, name:string, work:(span:MetricSpan)=>Promise<T>):Promise<T> {
    const span:MetricSpan = {id:nextId++, category, name, startedAt:clock.wall(), durationMs:null, status:'RUNNING'};
    data.spans.push(span);
    const start = clock.monotonic();
    try {
      const result = await work(span);
      if (span.status === 'RUNNING') span.status = 'OK';
      return result;
    } catch (error) {
      if (span.status === 'RUNNING' || span.status === 'OK' || span.status === 'GENERATED') span.status = 'ERROR';
      throw error;
    } finally {
      span.durationMs = Math.max(0, clock.monotonic()-start);
    }
  }
  function summary() {
    const groups = new Map<string,{category:string;name:string;count:number;knownDurationMs:number;unknownDurationCount:number;statuses:Record<string,number>}>();
    for (const span of data.spans) {
      const key = JSON.stringify([span.category,span.name]);
      const group = groups.get(key) ?? {category:span.category,name:span.name,count:0,knownDurationMs:0,unknownDurationCount:0,statuses:{}};
      group.count++;
      if (span.durationMs === null) group.unknownDurationCount++; else group.knownDurationMs += span.durationMs;
      group.statuses[span.status] = (group.statuses[span.status] ?? 0)+1;
      groups.set(key,group);
    }
    const roles = data.spans.filter(s=>s.category === 'role' && s.invoked);
    const tokens = (field:'inputTokens'|'outputTokens'|'cachedInputTokens') => ({
      known:roles.reduce((sum,span)=>sum+(numberOrUnknown(span[field]) ?? 0),0),
      unknownCalls:roles.filter(span=>numberOrUnknown(span[field]) === null).length,
    });
    return {
      version:1, firstRecordedAt:data.firstRecordedAt, uninstrumentedPriorCalls:data.uninstrumentedPriorCalls,
      timing:'Inclusive spans may overlap. Group totals are diagnostic, not total wall time.',
      usageScope:'Observed native usage only. The current adapter may report the last turn rather than whole-session usage.',
      cost:'UNKNOWN', attemptedNativeCalls:roles.length,
      tokens:{input:tokens('inputTokens'),output:tokens('outputTokens'),cachedInput:tokens('cachedInputTokens')},
      groups:[...groups.values()], contexts:data.contexts,
    };
  }
  return {data,measure,summary};
}

export function recordNativeUsage(span:MetricSpan, result:{status?:string;usage?:unknown;dir?:string;cleanupMs?:unknown;stopConfirmed?:unknown}) {
  const usage = result.usage as Record<string,unknown> | null | undefined;
  span.status = result.status ?? 'UNKNOWN';
  span.cleanupMs = numberOrUnknown(result.cleanupMs);
  span.stopConfirmed = typeof result.stopConfirmed === 'boolean' ? result.stopConfirmed : null;
  span.inputTokens = numberOrUnknown(usage?.input_tokens);
  span.outputTokens = numberOrUnknown(usage?.output_tokens);
  span.cachedInputTokens = numberOrUnknown(usage?.cached_input_tokens);
  if (result.dir) span.rawRef = result.dir;
}
export type Metrics = ReturnType<typeof createRuntimeMetrics>;

import type {ActionState} from '../state/run-state.js';
import type {newRouter} from '../agents/role-router.js';
import type {loadTaskEnvironment} from '../runtime/task-environment.js';
import type {createRuntimeMetrics} from '../state/runtime-metrics.js';
import type {createRunStore} from '../state/run-store.js';
import type {createRoleDispatcher} from './role-dispatch.js';

export type ActionContext = {
    state:ActionState;
    root:string;
    work:string;
    project:string;
    prompt:string;
    deadline:number;
    signal:AbortSignal;
    routing:ReturnType<typeof newRouter>|undefined;
    model:ReturnType<typeof createRoleDispatcher>;
    metrics:ReturnType<typeof createRuntimeMetrics>;
    store:ReturnType<typeof createRunStore>;
    taskEnvironment:Awaited<ReturnType<typeof loadTaskEnvironment>>;
    save:()=>Promise<void>;
    verificationContext:()=>Record<string,unknown>;
    knownRawRefs:()=>string[];
};

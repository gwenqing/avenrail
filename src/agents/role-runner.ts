import type {AgentBackend,NativeRequest} from '../backends/types.js';
import {copySnapshot} from '../workspace/project.js';
import {roleLimitSeconds} from './role-limits.js';
import {codexOutput} from '../backends/output.js';
import {unwrapDecisionOutput} from '../orchestration/decision-schema.js';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { atomic } from '../orchestration/run.js';
import { readPlanArtifact } from '../acceptance/plan-artifact.js';
import type { Metrics } from '../state/runtime-metrics.js';
export type RolePreparation = {
    root: string;
    work: string;
    project: string;
    index: number;
    role: string;
    prompt: string;
    sandbox: 'read-only' | 'workspace-write';
    outputSchema?: object;
    threadId?: string;
    planSchema: object;
    deadline: number;
    model?: string;
    roleSeconds: {
        controller: number;
        executor: number;
        verifier: number;
    };
    signal: AbortSignal;
    metrics: Metrics;
    taskEnvironment?: Record<string,string>;
    connection?:NativeRequest['connection'];
    maxBudgetUsd?:number;
    dependencyNetwork?:boolean;
    readRoots?:string[];
};
// Parse the data argument before publishing the plan. It is never executable code.
export const planWriteProgram='JSON.parse(process.argv[2]);require("fs").writeFileSync(process.argv[1],process.argv[2])';
/** Transport and scratch files only: this module never publishes run status or verification. */
type SupervisorPreparation = Pick<RolePreparation,
    'work'|'prompt'|'sandbox'|'outputSchema'|'deadline'|'model'|'signal'|'maxBudgetUsd'|'connection'> & {
    role: 'supervisor';
    directory: string;
    readRoots: string[];
};
export async function prepareRoleCall(input: RolePreparation | SupervisorPreparation) {
    const { work, role, prompt, sandbox, deadline, signal } = input;
    const task = 'root' in input ? input : undefined;
    const supervisor = 'directory' in input ? input : undefined;
    let { outputSchema } = input;
    const dir = 'directory' in input ? input.directory : path.join(input.root, 'calls', input.index + '-' + role);
    await fs.mkdir(dir, { recursive: true });
    let schemaFile: string | undefined;
    if (role === 'verifier')
        outputSchema = { type: 'object', additionalProperties: false, required: ['planFile'], properties: { planFile: { type: 'string', enum: ['plan.json'] } } };
    if (outputSchema) {
        schemaFile = path.join(dir, 'schema.json');
        await atomic(schemaFile, outputSchema);
    }
    const snapshot = task && sandbox === 'read-only';
    const modelWork = snapshot ? path.join(task.root, 'inputs', String(task.index)) : work;
    await fs.mkdir(modelWork, { recursive: true });
    if (snapshot) {
        await task.metrics.measure('snapshot', 'role-input', () => copySnapshot(task.project, path.join(modelWork, 'project')));
    }
    // Supervisor tools keep HOME/TMPDIR under the manifest-excluded runtime directory.
    const scratch = task ? path.join(task.readRoots?task.root:work, 'model-scratch', String(task.index)) : path.join(work,'.local','supervisor-scratch');
    await fs.mkdir(scratch, { recursive: true });
    const limitSeconds = task && deadline !== Infinity ? roleLimitSeconds(role,task.roleSeconds) : null;
    const request = { connection:input.connection,maxBudgetUsd:input.maxBudgetUsd, model:input.model, dependencyNetwork:task?.dependencyNetwork,taskEnvironment:task?.taskEnvironment, work: modelWork, dir, prompt: role === 'verifier' ? prompt + `\nVERIFICATION RUNTIME: Command and service processes have an isolated HOME. PLAYWRIGHT_BROWSERS_PATH is provided by the trusted runtime and its browser cache is read-only; preserve that variable when spawning children. Never derive a browser cache from HOME or download browsers inside a check. Use runtime-managed structured browser steps for browser interactions. Do not launch Playwright/Chromium from command or service processes: macOS can deny nested browser Mach ports even when the executable is present. Service argv should start the product promptly; do not hide a whole acceptance suite or browser launch inside service readiness. Put independent preparation/assertions in separate bounded checks, and return a corrected existing draft rather than regenerating it without diagnosing recorded errors.\nPLAN TRANSPORT: Write the FULL plan JSON matching this schema ${JSON.stringify(task?.planSchema)} to the fixed writable scratch file ${path.join(scratch, 'plan.json')}. This scratch is already authorized; candidate source remains read-only. With argv-only tools, write the serialized plan JSON as DATA: use argv [${JSON.stringify(process.execPath)}, "-e", ${JSON.stringify(planWriteProgram)}, ${JSON.stringify(path.join(scratch, 'plan.json'))}, <the complete serialized plan JSON string>]. The writer first parses the JSON data, so invalid JSON fails immediately while you can correct it. A single quote needs no JSON escaping: never use a backslash before a single quote in the serialized JSON. Prefer constructing a plan object and JSON.stringify rather than manually escaping JSON. You may parse the plan JSON to validate its format, but MUST NOT execute any planned product checks. Do not embed the plan or its check program strings inside another JavaScript string literal or a shell command; that adds escaping layers and can corrupt regexes and quotes. Do not execute checks. You may use scripts solely to construct/edit JSON here and may copy/edit prior plans or UNACCEPTED_DRAFT artifacts from recorded read-only paths. Review a same-candidate draft before confirming it; draft existence is never acceptance evidence. All checks including semantic checks MUST have positive timeoutMs, nonempty id and sourceRefs, full schema fields and exact required sourceQuote. Group related semantic requirements instead of redundant model calls. Preserve every original requirement. You need not read unrelated prior runs or generate a fresh harness when a matching draft can be reviewed and corrected. Do not repeat the plan in messages. Your final response MUST be only {"planFile":"plan.json"}. The runtime seals the actual file before running checks.` : prompt, sandbox, threadId:task?.threadId, readRoots: supervisor?.readRoots ?? task?.readRoots ?? (snapshot ? [task.root] : []), scratch: supervisor || snapshot ? scratch : undefined, scoped: true, loopback: role === 'executor', schema: schemaFile, deadline: limitSeconds === null ? deadline : Math.min(deadline, Date.now() + 1000 * limitSeconds), signal: signal };
    function execute(backend:AgentBackend, timing:Pick<NativeRequest,'signal'|'deadline'> = request) {
        return backend.execute({...request, signal:timing.signal, deadline:Math.min(request.deadline,timing.deadline)});
    }
    return { dir, modelWork, scratch, role, request, limitSeconds, execute };
}
export type PreparedRole = Awaited<ReturnType<typeof prepareRoleCall>>;
export async function collectRoleDraft(prepared: PreparedRole, r: any, candidateId: string) {
    const { role, scratch, dir } = prepared;
    if (role === 'verifier') {
        r.planCandidateId = candidateId;
        try {
            const draft = await readPlanArtifact(scratch, { planFile: 'plan.json' });
            const draftRef = path.join(dir, 'unaccepted-plan-draft.json');
            await fs.writeFile(draftRef, draft, { flag: 'wx' });
            r.planDraft = { candidateId: candidateId, path: draftRef, status: 'UNACCEPTED_DRAFT', meaning: 'Planning only, never executed or counted as verification; next verifier must review and confirm a new sealed plan.' };
        }
        catch { }
    }
}
export async function readRoleOutput(prepared: PreparedRole, normalizedMessage?: string) {
    const { role, scratch, dir } = prepared;
    // Optional fallback preserves the existing internal helper API; new backends supply normalized output.
    const finalMessage = normalizedMessage ?? codexOutput(await fs.readFile(path.join(dir, 'stdout.jsonl'), 'utf8'));
    if (role === 'verifier') {
        const plan = await readPlanArtifact(scratch, JSON.parse(finalMessage));
        await fs.writeFile(path.join(dir, 'plan-artifact.json'), plan, { flag: 'wx' });
        return plan;
    }
    return role.startsWith('controller')?unwrapDecisionOutput(finalMessage):finalMessage;
}

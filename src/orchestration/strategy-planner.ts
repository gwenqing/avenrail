import type { AcceptanceContract } from '../acceptance/acceptance.js';

/**
 * Strategy Planner: Generate and evaluate delivery options under constraints.
 *
 * Instead of linear retry, plan all feasible delivery points upfront.
 * Then Controller selects the best option rather than reacting to failures.
 */

export type DeliveryOption = {
  id: string;
  requirementIds: string[]; // subset of full requirements
  stage: 'full' | 'partial' | 'minimal';
  estimatedTimeMs: number;
  confidence: 'high' | 'medium' | 'low';
  rationale: string;
  gaps: string[]; // unfulfilled requirements and why
};

export type StrategyPlan = {
  contract: AcceptanceContract;
  deadline: number | null;
  timeRemaining: number;
  budget: number;

  options: DeliveryOption[];
  recommended: string; // ID of best option

  decision: 'full-attempt' | 'proceed-partial' | 'stop-now';
  reasoning: string;
};

/**
 * Analyze a task's scope and constraints to generate delivery strategies.
 */
export async function planDeliveryStrategy(input: {
  contract: AcceptanceContract;
  deadline: number | null;
  timeRemaining: number;
  budget: number; // remaining decision budget

  currentState?: {
    candidateId?: string;
    verification?: { status: string; observations: any[] };
    failures?: { requirementId: string; reason: string }[];
  };

  analyst: (prompt: string) => Promise<string>;
}): Promise<StrategyPlan> {
  const { contract, deadline, timeRemaining, budget, currentState, analyst } = input;

  // Ask the planner to analyze which requirements are feasible
  const analysisPrompt = `You are a delivery strategy analyst. Given a task with multiple requirements and constrained time/budget, identify all feasible delivery options.

REQUIREMENTS (must deliver at least one requirement to be viable):
${contract.requirements.map(r => `- [${r.id}] ${r.text} (evidence: ${r.evidenceKind})`).join('\n')}

CONSTRAINTS:
- Time remaining: ${timeRemaining}ms (deadline: ${deadline ? new Date(deadline).toISOString() : 'unlimited'})
- Decision budget: ${budget} remaining calls
- Current state: ${currentState?.candidateId ? 'Has candidate; ' + Object.keys(currentState.verification?.observations ?? []).length + ' checks' : 'No candidate yet'}

TASK:
Identify 2-4 realistic delivery options, from most complete to most minimal:

1. FULL DELIVERY: Try to complete all requirements within time/budget constraints
2. PARTIAL DELIVERY (if full seems unlikely): Identify which requirement subsets are individually complete and valuable
3. MINIMAL DELIVERY: Just the core requirements, if any are independent

For each option, explain:
- Which requirements it covers
- Time estimate
- Success confidence (high/medium/low)
- What gaps remain and why (permission, environment, time, etc.)

Format as JSON with array of options. Each option must have:
- id (string): "full", "partial-X", "minimal"
- requirementIds (string[]): which requirements are in scope
- stage ("full" | "partial" | "minimal")
- estimatedTimeMs (number)
- confidence ("high" | "medium" | "low")
- rationale (string): why this is feasible/unfeasible
- gaps (string[]): unfulfilled requirements with reasons

Also recommend which option to pursue and why.`;

  const analysis = JSON.parse(await analyst(analysisPrompt));

  // Validate and transform analyst output
  const options: DeliveryOption[] = (analysis.options ?? [])
    .filter((opt: any) => Array.isArray(opt.requirementIds) && opt.requirementIds.length > 0)
    .map((opt: any) => ({
      id: opt.id ?? 'option-' + Math.random().toString(36).slice(2, 8),
      requirementIds: opt.requirementIds,
      stage: opt.stage ?? 'partial',
      estimatedTimeMs: Math.max(0, opt.estimatedTimeMs ?? timeRemaining),
      confidence: opt.confidence ?? 'medium',
      rationale: opt.rationale ?? '',
      gaps: opt.gaps ?? [],
    }));

  if (!options.length) {
    return {
      contract,
      deadline,
      timeRemaining,
      budget,
      options: [],
      recommended: '',
      decision: 'stop-now',
      reasoning: 'No feasible delivery options identified',
    };
  }

  // Recommend the best option based on constraints
  const fullOption = options.find(o => o.stage === 'full' && o.confidence === 'high');
  const partialOption = options.find(o => o.stage === 'partial' && o.confidence !== 'low');
  const minimalOption = options[options.length - 1]; // last resort

  const recommended = fullOption?.id || partialOption?.id || minimalOption.id;
  const recommendedOpt = options.find(o => o.id === recommended)!;

  // Decide whether to proceed or stop
  const decision =
    recommendedOpt.confidence === 'high' ? 'full-attempt' :
    recommendedOpt.confidence === 'medium' && timeRemaining > recommendedOpt.estimatedTimeMs * 2 ? 'proceed-partial' :
    recommendedOpt.requirementIds.length > 0 ? 'proceed-partial' :
    'stop-now';

  return {
    contract,
    deadline,
    timeRemaining,
    budget,
    options,
    recommended,
    decision,
    reasoning: `Recommended: ${recommendedOpt.stage} delivery (${recommendedOpt.requirementIds.length}/${contract.requirements.length} requirements). Confidence: ${recommendedOpt.confidence}. Time estimate: ${(recommendedOpt.estimatedTimeMs / 1000).toFixed(1)}s. Decision: ${decision}.`,
  };
}

/**
 * Given current progress and remaining constraints, decide whether to continue or finalize.
 */
export function shouldContinueOrFinalize(input: {
  strategy: StrategyPlan;
  currentProgress: {
    verifiedRequirements: string[]; // IDs that passed verification
    failedRequirements: string[];
    pendingRequirements: string[];
  };
  remainingTimeMs: number;
  remainingBudget: number;
}): { action: 'continue' | 'finalize-now' | 'stop'; reason: string } {
  const { strategy, currentProgress, remainingTimeMs, remainingBudget } = input;
  const recommendedPlan = strategy.options.find(o => o.id === strategy.recommended);

  if (!recommendedPlan) {
    return { action: 'stop', reason: 'No viable plan' };
  }

  // Check if current progress matches or exceeds the plan
  const targetRequirements = new Set(recommendedPlan.requirementIds);
  const verifiedCount = currentProgress.verifiedRequirements.filter(id => targetRequirements.has(id)).length;
  const completedTarget = verifiedCount === recommendedPlan.requirementIds.length;

  if (completedTarget) {
    return { action: 'finalize-now', reason: `Reached target delivery: ${verifiedCount}/${recommendedPlan.requirementIds.length} requirements verified` };
  }

  // If not completed, check if we have time/budget to continue
  if (remainingBudget <= 1) {
    return { action: 'finalize-now', reason: 'Budget exhausted; finalize current deliverables' };
  }

  if (remainingTimeMs < recommendedPlan.estimatedTimeMs * 1.5) {
    return { action: 'finalize-now', reason: 'Insufficient time remaining; finalize current deliverables' };
  }

  // Keep trying if we have time and budget
  return { action: 'continue', reason: `On track for ${recommendedPlan.stage} delivery; ${remainingBudget} decisions remaining` };
}

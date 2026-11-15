/**
 * Integration layer: Connect strategy planner to next.ts main loop
 *
 * This replaces the passive deadline-based loop with active delivery decision-making.
 * Key insight: Don't loop until deadline; loop until target is achieved or impossible.
 */

import type { AcceptanceContract } from '../acceptance/acceptance.js';
import type { StrategyPlan } from './strategy-planner.js';
import { planDeliveryStrategy } from './strategy-planner.js';
import { generateGapDocumentation } from './autonomous-loop.js';

export type DeliveryCheckpoint = {
  // What we're targeting
  targetOption: string;
  targetRequirements: string[];

  // Progress so far
  verifiedRequirements: string[];
  failedRequirements: string[];

  // Decision
  shouldFinalize: boolean;
  finalizationReason?: string;
};

/**
 * Inject strategy planning into the next.ts main loop.
 *
 * Call this at the START of the main loop (before the for loop at line 379).
 * It will:
 * 1. Compute initial strategy if not present
 * 2. Return the target delivery option to guide Controller
 */
export async function initializeDeliveryStrategy(input: {
  state: any;
  contract: AcceptanceContract;
  deadline: number | null;
  remainingBudget: number;
  remainingTimeMs: number;
  strategist: (prompt: string) => Promise<string>;
}): Promise<{
  strategy: StrategyPlan;
  targetOption: string;
  shouldProceed: boolean;
  reasoning: string;
}> {
  const { state, contract, deadline, remainingBudget, remainingTimeMs, strategist } = input;

  if (state.strategy) {
    // Strategy already exists from prior run
    const strategy = state.strategy as StrategyPlan;
    const targetOption = strategy.options.find(o => o.id === state.targetDeliveryOption);

    if (!targetOption) {
      return {
        strategy,
        targetOption: strategy.recommended,
        shouldProceed: false,
        reasoning: 'Previous strategy is stale; target option not found',
      };
    }

    return {
      strategy,
      targetOption: state.targetDeliveryOption,
      shouldProceed: remainingBudget > 1,
      reasoning: 'Resuming previous strategy execution',
    };
  }

  // First run: compute strategy
  const strategy = await planDeliveryStrategy({
    contract,
    deadline,
    timeRemaining: remainingTimeMs,
    budget: remainingBudget,
    currentState: {
      candidateId: state.candidateId,
      verification: state.verification,
      failures: (state.failedRequirements ?? []).map((id: string) => ({
        requirementId: id,
        reason: 'failed verification',
      })),
    },
    analyst: strategist,
  });

  const targetOption = strategy.options.find(o => o.id === strategy.recommended);

  return {
    strategy,
    targetOption: strategy.recommended,
    shouldProceed: strategy.decision !== 'stop-now' && remainingBudget > 1,
    reasoning: strategy.reasoning,
  };
}

/**
 * Check after each decision cycle whether we should continue or finalize.
 *
 * Call this at the END of each iteration of the main loop (after state.history.push).
 * It will decide: continue working, finalize now, or stop.
 */
export async function evaluateDeliveryProgress(input: {
  state: any;
  strategy: StrategyPlan;
  targetOption: string;
  remainingBudget: number;
  remainingTimeMs: number;
  deadline: number | null;
}): Promise<DeliveryCheckpoint> {
  const { state, strategy, targetOption, remainingBudget, remainingTimeMs } = input;

  const targetPlan = strategy.options.find(o => o.id === targetOption);
  if (!targetPlan) {
    return {
      targetOption,
      targetRequirements: [],
      verifiedRequirements: [],
      failedRequirements: [],
      shouldFinalize: true,
      finalizationReason: 'Target option missing; cannot continue',
    };
  }

  // Extract verified/failed requirements from verification history
  const verified = new Set<string>();
  const failed = new Set<string>();

  if (state.verification?.observations) {
    for (const obs of state.verification.observations) {
      if (!Array.isArray(obs.requirementIds)) continue;
      if (obs.status === 'PASS' && obs.required === true) {
        for (const id of obs.requirementIds) verified.add(id);
      } else if (['FAIL', 'ERROR'].includes(obs.status)) {
        for (const id of obs.requirementIds) failed.add(id);
      }
    }
  }

  // Check if target is met
  const targetSet = new Set(targetPlan.requirementIds);
  const verifiedInTarget = Array.from(verified).filter(id => targetSet.has(id));
  const targetMet = verifiedInTarget.length === targetPlan.requirementIds.length;

  // Conditions for finalization
  const budgetCritical = remainingBudget <= 2;  // More aggressive: finalize with only 2 decisions left
  const timeCritical = remainingTimeMs < 30000;  // Less than 30 seconds remaining
  const noProgress = (state.repeatObservationCount ?? 0) >= 2;
  const hasAttemptedWork = state.decisions >= 2;  // After trying delegate + verify/inspect

  let shouldFinalize = false;
  let finalizationReason = '';

  if (targetMet) {
    shouldFinalize = true;
    finalizationReason = `Target delivery achieved: ${verifiedInTarget.length}/${targetPlan.requirementIds.length} requirements verified`;
  } else if (budgetCritical && hasAttemptedWork) {
    shouldFinalize = true;
    finalizationReason = `Budget critical (${remainingBudget} decisions left); finalize current deliverables`;
  } else if (timeCritical && hasAttemptedWork) {
    shouldFinalize = true;
    finalizationReason = `Time critical (${(remainingTimeMs / 1000).toFixed(0)}s remaining); finalize current deliverables`;
  } else if (noProgress && remainingBudget <= 3) {
    shouldFinalize = true;
    finalizationReason = 'Repeated failures with limited budget remaining; finalize current deliverables';
  }

  return {
    targetOption,
    targetRequirements: targetPlan.requirementIds,
    verifiedRequirements: Array.from(verified),
    failedRequirements: Array.from(failed),
    shouldFinalize,
    finalizationReason,
  };
}

/**
 * Prepare delivery documentation when finalizing.
 *
 * Call this when shouldFinalize is true.
 */
export function preparePartialDeliveryReport(input: {
  contract: AcceptanceContract;
  checkpoint: DeliveryCheckpoint;
}): {
  delivered: string[];
  gaps: Array<{ id: string; requirement: string; reason: string }>;
  summary: string;
  isPartial: boolean;
} {
  const { contract, checkpoint } = input;
  const reqMap = new Map(contract.requirements.map(r => [r.id, r]));

  const delivered = checkpoint.targetRequirements.filter(id => checkpoint.verifiedRequirements.includes(id));
  const gaps = checkpoint.targetRequirements
    .filter(id => !checkpoint.verifiedRequirements.includes(id))
    .map(id => ({
      id,
      requirement: reqMap.get(id)?.text || 'Unknown requirement',
      reason: checkpoint.failedRequirements.includes(id)
        ? 'Verification failed; see detailed evidence in verification logs'
        : 'Not reached within time/budget constraints',
    }));

  const isPartial = delivered.length > 0 && gaps.length > 0;
  const summary = isPartial
    ? `Partial delivery: ${delivered.length}/${checkpoint.targetRequirements.length} target requirements verified. ${gaps.length} requirements unmet: ${gaps.map(g => g.id).join(', ')}.`
    : gaps.length > 0
      ? `Incomplete delivery: ${delivered.length}/${checkpoint.targetRequirements.length} verified; ${gaps.length} unmet: ${gaps.map(g => g.id).join(', ')}.`
      : delivered.length > 0
        ? `Delivery complete: ${delivered.length}/${checkpoint.targetRequirements.length} target requirements verified.`
        : `No target requirements met; see gaps for details.`;

  return { delivered, gaps, summary, isPartial };
}

/**
 * Inject guidance into controller prompt to respect the strategy.
 *
 * Call before calling model('controller', ...) to inject strategy awareness.
 */
export function injectStrategyGuidance(
  basePrompt: string,
  strategy: StrategyPlan | undefined,
  checkpoint: DeliveryCheckpoint | undefined
): string {
  if (!strategy || !checkpoint) return basePrompt;

  const targetPlan = strategy.options.find(o => o.id === checkpoint.targetOption);
  if (!targetPlan) return basePrompt;

  const remaining = checkpoint.targetRequirements.filter(id => !checkpoint.verifiedRequirements.includes(id));
  const nextBackupPlan = strategy.options.find(o => o.id !== checkpoint.targetOption && o.stage !== 'full');

  const guidance = `
=== AUTONOMOUS DELIVERY STRATEGY ===
PRIMARY GOAL: Complete ${checkpoint.targetOption} (${targetPlan.stage} delivery)
- Target: ${checkpoint.targetRequirements.length} requirements (${targetPlan.requirementIds.join(', ')})
- Verified: ${checkpoint.verifiedRequirements.length}/${checkpoint.targetRequirements.length}
- Remaining: ${remaining.join(', ') || 'None'}
- Confidence: ${targetPlan.confidence}
- Est. time: ${(targetPlan.estimatedTimeMs / 1000).toFixed(0)}s

ACTION PRIORITY:
1. Focus exclusively on the remaining requirements above. Work only on these.
2. If ANY of the remaining requirements becomes infeasible:
   - Return 'ask' with concrete blocking evidence (permission denied, environment limitation, etc.)
   - OR return 'finalize' immediately to deliver current progress
3. Never retry the same failed approach twice. If a delegate/verify fails, ask for clarification or finalize.

PARTIAL DELIVERY FALLBACK:
If primary goal becomes impossible before deadline, these requirements can be independently delivered:
${nextBackupPlan ? `- ${nextBackupPlan.id}: ${nextBackupPlan.requirementIds.join(', ')} (${nextBackupPlan.stage})` : '- None available'}

${checkpoint.shouldFinalize ? '🚨 CRITICAL: Budget/time nearly exhausted. Strongly prefer finalizing verified work over further retries.' : ''}

Your decision directly controls whether the task delivers partial value or nothing. Prioritize shipping verified work.
`;

  return basePrompt + '\n' + guidance;
}

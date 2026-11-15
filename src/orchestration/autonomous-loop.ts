/**
 * Autonomous Delivery Loop: Global planning + active finalization
 *
 * Replaces the current linear retry model with a strategy-aware loop:
 * 1. Analyze what's feasible given time/budget/constraints
 * 2. Controller works toward a specific delivery target (not blind trial)
 * 3. Actively finalize when target is reached or impossible (not wait for deadline)
 * 4. Deliver partial results with clear gap documentation
 */

import type { AcceptanceContract } from '../acceptance/acceptance.js';
import type { DeliveryOption, StrategyPlan } from './strategy-planner.js';
import { planDeliveryStrategy, shouldContinueOrFinalize } from './strategy-planner.js';

export type AutonomousLoopState = {
  // Original task state
  revision: number;
  status: string;
  originalRequest: string;
  acceptanceContract?: AcceptanceContract;

  // Strategy layer (new)
  strategy?: StrategyPlan;
  strategyDecisionAt?: number; // when strategy was computed
  strategyCalls?: number; // how many analyst calls used for planning

  // Progress tracking
  verifiedRequirements: string[];
  failedRequirements: string[];
  pendingRequirements: string[];

  // Delivery decision
  targetDeliveryOption?: string; // which option are we pursuing
  activelyFinalized?: boolean; // did we hit the target, or was it forced?
  finalizationReason?: string;

  // Metadata
  timeline: Array<{
    at: number;
    event: string;
    detail?: string;
  }>;
};

/**
 * Main loop: Initialize strategy, then iterate with active finalization.
 */
export async function autonomousDeliveryLoop(input: {
  state: any; // Current run state from next.ts
  contract: AcceptanceContract;
  deadline: number | null;
  remainingBudget: number;
  remainingTimeMs: number;

  // Model access
  strategist: (prompt: string) => Promise<string>;
  controller: (prompt: string, schema?: object) => Promise<string>;
  executor: (prompt: string) => Promise<string>;
  verifier: (prompt: string) => Promise<string>;

  // Callbacks
  onStateChange: (state: AutonomousLoopState) => Promise<void>;
}): Promise<{
  action: 'continue' | 'finalize-now' | 'stop';
  reason: string;
  targetDelivery?: DeliveryOption;
}> {
  const { state, contract, deadline, remainingBudget, remainingTimeMs, strategist, onStateChange } = input;

  // Initialize loop state
  const loopState: AutonomousLoopState = {
    revision: state.revision || 0,
    status: state.status || 'PLANNING',
    originalRequest: state.originalRequest || '',
    acceptanceContract: contract,
    verifiedRequirements: state.verifiedRequirements || [],
    failedRequirements: state.failedRequirements || [],
    pendingRequirements: contract.requirements.map(r => r.id).filter(
      id => !state.verifiedRequirements?.includes(id) && !state.failedRequirements?.includes(id)
    ),
    timeline: state.timeline || [],
  };

  // Phase 1: Compute delivery strategy (first time only)
  if (!state.strategy) {
    loopState.timeline.push({
      at: Date.now(),
      event: 'strategy-planning-start',
      detail: `Budget: ${remainingBudget}, Time: ${(remainingTimeMs / 1000).toFixed(0)}s`,
    });

    const strategy = await planDeliveryStrategy({
      contract,
      deadline,
      timeRemaining: remainingTimeMs,
      budget: remainingBudget,
      currentState: {
        candidateId: state.candidateId,
        verification: state.verification,
        failures: loopState.failedRequirements.map(id => ({ requirementId: id, reason: 'verification failed' })),
      },
      analyst: strategist,
    });

    loopState.strategy = strategy;
    loopState.strategyDecisionAt = Date.now();
    loopState.strategyCalls = 1;
    loopState.targetDeliveryOption = strategy.recommended;

    loopState.timeline.push({
      at: Date.now(),
      event: 'strategy-computed',
      detail: `Options: ${strategy.options.length}, Recommended: ${strategy.recommended} (${strategy.decision})`,
    });

    await onStateChange(loopState);

    // If strategy says stop immediately, respect that
    if (strategy.decision === 'stop-now') {
      return {
        action: 'stop',
        reason: strategy.reasoning,
      };
    }
  }

  const strategy = state.strategy as StrategyPlan;
  const targetOption = strategy.options.find(o => o.id === loopState.targetDeliveryOption);

  if (!targetOption) {
    return {
      action: 'stop',
      reason: 'Target delivery option lost; strategy is stale',
    };
  }

  // Phase 2: Check current progress against target
  const decision = shouldContinueOrFinalize({
    strategy,
    currentProgress: {
      verifiedRequirements: loopState.verifiedRequirements,
      failedRequirements: loopState.failedRequirements,
      pendingRequirements: loopState.pendingRequirements,
    },
    remainingTimeMs,
    remainingBudget,
  });

  loopState.timeline.push({
    at: Date.now(),
    event: 'progress-check',
    detail: `Verified: ${loopState.verifiedRequirements.length}/${targetOption.requirementIds.length}, Decision: ${decision.action}`,
  });

  if (decision.action === 'finalize-now') {
    loopState.activelyFinalized = true;
    loopState.finalizationReason = decision.reason;
    loopState.timeline.push({
      at: Date.now(),
      event: 'auto-finalize-triggered',
      detail: decision.reason,
    });
  }

  await onStateChange(loopState);

  return {
    action: decision.action,
    reason: decision.reason,
    targetDelivery: targetOption,
  };
}

/**
 * When finalizing, generate gap documentation for unmet requirements.
 */
export function generateGapDocumentation(input: {
  contract: AcceptanceContract;
  verified: string[];
  failed: string[];
  targetRequirements: string[];
}): {
  delivered: string[];
  gaps: Array<{ id: string; requirement: string; reason: string }>;
  summary: string;
} {
  const { contract, verified, failed, targetRequirements } = input;
  const reqMap = new Map(contract.requirements.map(r => [r.id, r]));

  const delivered = targetRequirements.filter(id => verified.includes(id));
  const gaps = targetRequirements
    .filter(id => !verified.includes(id))
    .map(id => ({
      id,
      requirement: reqMap.get(id)?.text || 'Unknown',
      reason: failed.includes(id)
        ? 'Verification failed; see detailed evidence in verification logs'
        : 'Not reached within time/budget constraints',
    }));

  const summary =
    gaps.length === 0
      ? `Complete delivery: ${delivered.length}/${targetRequirements.length} requirements verified.`
      : `Partial delivery: ${delivered.length}/${targetRequirements.length} requirements verified. ${gaps.length} requirements unmet (see gaps).`;

  return { delivered, gaps, summary };
}

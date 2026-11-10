/** A prompt index, never a substitute for the recorded evidence used at the gate. */
export function reviewObservationIndex(observations: any[]) {
    return observations.map(o => ({
        check: o.check, method: o.method, status: o.status, requirementIds: o.requirementIds,
        failureKind: o.failureKind, blockedBy: o.blockedBy,
        rawRef: o.rawRef ?? o.stderrFile ?? o.stdoutFile,
    }));
}

export const readReviewEvidence = 'The indexes are navigation metadata. Before making a finding, read the relevant entries from the referenced JSON files by exact check ID. Inspect the actual argv, steps and observations for the requirements you judge. Read bounded slices or selected fields rather than dumping entire files. Use INCONCLUSIVE when the necessary evidence is unavailable.';

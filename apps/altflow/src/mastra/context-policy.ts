/** Operating capacities from the local DSH ModelHub integration; physical limits may be smaller. */
export const CONTEXT_POLICY = Object.freeze({
  contextWindow: 262_144,
  // Per-step output cap when the gateway declares no limit; also the output space reserved in the message budget.
  maxOutputTokens: 32_768,
  outputCeiling: 65_536,
  thresholdRatio: 0.8,
  headroomTokens: 65_536,
  retainRatio: 0.16,
});
export function contextPolicy(physicalInput?: number) {
  const window = Math.min(physicalInput ?? CONTEXT_POLICY.contextWindow, CONTEXT_POLICY.contextWindow);
  // Small windows reserve less (never below the old 8192) so they keep the compaction headroom they had before.
  const output = Math.min(CONTEXT_POLICY.maxOutputTokens, Math.max(8_192, Math.floor(window / 8)));
  const messageBudget = window - output;
  const headroom = CONTEXT_POLICY.headroomTokens;
  if (messageBudget <= headroom) throw new Error('Model context capacity leaves no DSH compaction headroom');
  return {
    window,
    output,
    threshold: Math.floor(Math.min(window * CONTEXT_POLICY.thresholdRatio, messageBudget - headroom)),
    retain: Math.floor(messageBudget * CONTEXT_POLICY.retainRatio),
  };
}

/** Gateway-declared output limit, bounded by the product ceiling; the old operating value applies only when the gateway declares none. */
export function chatOutputLimit(physicalOutput?: number) {
  return Math.min(physicalOutput ?? CONTEXT_POLICY.maxOutputTokens, CONTEXT_POLICY.outputCeiling);
}

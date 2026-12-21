import { applicationLogger } from '../application-log';
import { continueOutputRecovery } from './output-recovery';
// DSH sources (MIT; THIRD_PARTY_NOTICES.md):
// subagent/subagent/src/index.ts: maxActiveSubagents=8, maxDepth=1.
// core/agent-loop/src/constants.ts: DEFAULT_MAX_PARALLEL_TOOL_CALLS=10.
// core/agent-loop/src/agent.ts runs until completion/cancellation, without a turn-step cap.
//
// Design intent: a turn still runs until it finishes naturally or the user cancels it. The step cap below is
// not a product budget. It is a very high safety net (default 500 model steps) that only a runaway tool loop
// reaches. When it is reached, @mastra/core ends the turn normally (the last step's tool results are kept, no
// error is thrown, the conversation is not left "running"), so the user can send the next message right away.
// Likewise the model-call timeouts are no-progress timeouts only: they fire when the upstream sends no data at
// all for a long time, never on total duration, so a long but steady output is never cut off.
// The no-progress timeouts default to 300s, the same limit Node fetch (undici headers/body timeout) already
// enforces, so the defaults add a clear error message without failing any request that succeeds today.
export const DEFAULT_MAX_STEPS = 500;
export const DEFAULT_MODEL_FIRST_BYTE_TIMEOUT_MS = 300_000;
export const DEFAULT_MODEL_IDLE_TIMEOUT_MS = 300_000;
export const DEFAULT_MODEL_MAX_RETRIES = 2;
// The deploy script stops the container with `docker stop --time 30`; keep 10s for core teardown (about 6.5s) and closing stores after the drain.
export const DEFAULT_DRAIN_TIMEOUT_MS = 20_000;

type Env = Record<string, string | undefined>;

export function executionPolicy(env: Env = process.env) {
  const positiveInteger = (name: string, fallback: number) => {
    const value = env[name] === undefined ? fallback : Number(env[name]);
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive safe integer.`);
    return value;
  };
  // New protections must not block startup: an unusable value falls back to the default with a warning.
  const lenientInteger = (name: string, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER) => {
    const raw = env[name];
    if (raw === undefined || raw.trim() === '') return fallback;
    const value = Number(raw);
    if (Number.isSafeInteger(value) && value >= min && value <= max) return value;
    applicationLogger.warn('policy.fallback', {
      event: 'policy.fallback',
      operation: name,
      outcome: 'fallback',
      error_code: 'INVALID_EXECUTION_SETTING',
    });
    return fallback;
  };
  const maxActiveSubagents = positiveInteger('ALTFLOW_MAX_ACTIVE_SUBAGENTS', 8);
  const maxParallelToolCalls = positiveInteger('ALTFLOW_MAX_PARALLEL_TOOL_CALLS', 10);
  // Mastra requires a numeric maxSteps. Set ALTFLOW_MAX_STEPS to a very large number to lift the cap in practice.
  const maxSteps = lenientInteger('ALTFLOW_MAX_STEPS', DEFAULT_MAX_STEPS, 1);
  // @mastra/core retries a failed model request (429/5xx, network errors, our no-progress timeout) before any
  // response is returned; it applies `modelSettings.maxRetries` only when the agent itself sets no maxRetries.
  const maxRetries = lenientInteger('ALTFLOW_MODEL_MAX_RETRIES', DEFAULT_MODEL_MAX_RETRIES, 0, 10);
  const loop = {
    onIterationComplete: continueOutputRecovery,
    maxSteps,
    maxProcessorRetries: 2,
    modelSettings: { maxRetries },
    toolCallConcurrency: {
      limit: maxParallelToolCalls,
      strategy: 'called' as const,
    },
  };
  // 0 turns a no-progress timeout off.
  const modelProgressTimeouts = {
    firstByteMs: lenientInteger(
      'ALTFLOW_MODEL_FIRST_BYTE_TIMEOUT_MS',
      DEFAULT_MODEL_FIRST_BYTE_TIMEOUT_MS,
      0,
      3_600_000,
    ),
    idleMs: lenientInteger('ALTFLOW_MODEL_IDLE_TIMEOUT_MS', DEFAULT_MODEL_IDLE_TIMEOUT_MS, 0, 3_600_000),
  };
  const drainTimeoutMs = lenientInteger('ALTFLOW_DRAIN_TIMEOUT_MS', DEFAULT_DRAIN_TIMEOUT_MS, 0, 600_000);
  return { loop, maxActiveSubagents, maxParallelToolCalls, modelProgressTimeouts, drainTimeoutMs };
}

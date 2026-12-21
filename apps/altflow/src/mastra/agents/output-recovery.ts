import type { IterationCompleteContext, MastraDBMessage } from '@mastra/core/agent';
import { classifyProviderError } from '@mastra/core/error';
import type {
  Processor,
  ProcessInputStepArgs,
  ProcessOutputStepArgs,
  ProcessAPIErrorArgs,
} from '@mastra/core/processors';
import { StreamErrorRetryProcessor } from '@mastra/core/processors';
import { z } from 'zod';
import { applicationLogger } from '../application-log';

const tag = 'altflow-output-recovery';
const eventType = 'data-creator-output-recovery';
const maxRecoveryRetries = 2;
const terminalProviderFailures = new Set([
  'auth',
  'quota',
  'invalid_request',
  'model_rejected',
  'context_overflow',
  'tool_history_rejected',
]);
const recoverySchema = z.object({
  runId: z.string(),
  attempt: z.number().int().nonnegative(),
  status: z.enum(['retrying', 'summarizing', 'recovered', 'exhausted']),
  reason: z.enum(['output-limit', 'rate-limit', 'transport']).optional(),
});
type Recovery = z.infer<typeof recoverySchema>;

function logRecovery(next: Recovery, step: number, finish_reason?: string) {
  const event = 'model.recovery';
  const failed = next.status === 'exhausted';
  const success = next.status === 'recovered';
  applicationLogger[failed ? 'error' : success ? 'info' : 'warn'](event, {
    event,
    generation_id: next.runId,
    step,
    attempt: next.attempt,
    stage: next.status,
    operation: next.reason,
    finish_reason,
    outcome: failed ? 'failure' : success ? 'success' : 'retry',
    ...(failed && { error_code: 'MODEL_RECOVERY_EXHAUSTED', error_type: 'ModelRecoveryError' }),
  });
}

function latestRecovery(messages: MastraDBMessage[], runId: string | undefined) {
  for (const message of [...messages].reverse()) {
    for (const part of [...(message.content.parts ?? [])].reverse()) {
      if (part.type !== eventType) continue;
      const parsed = recoverySchema.safeParse('data' in part ? part.data : undefined);
      if (parsed.success && parsed.data.runId === runId) return parsed.data;
    }
  }
}

export function continueOutputRecovery(context: IterationCompleteContext) {
  const recovery = latestRecovery(context.messages, context.runId);
  if (recovery?.status === 'exhausted') return { continue: false };
  if (
    context.finishReason === 'length' &&
    recovery &&
    (recovery.status === 'retrying' || recovery.status === 'summarizing')
  ) {
    return { continue: true };
  }
}

type LowerReasoning = (modelId: string, level: string | undefined, notches: number) => Promise<string | undefined>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function isTransportFailure(error: unknown) {
  if (!isRecord(error)) return false;
  return (
    ['UPSTREAM_IDLE_TIMEOUT', 'UPSTREAM_STREAM_ERROR', 'INCOMPLETE_STREAM'].includes(String(error.code)) ||
    (typeof error.message === 'string' &&
      /upstream stream idle deadline exceeded|upstream closed without terminal event/.test(error.message))
  );
}

export class OutputRecovery implements Processor {
  readonly id = tag;
  #lowerReasoning?: LowerReasoning;
  #streamRetry = new StreamErrorRetryProcessor({
    maxRetries: maxRecoveryRetries,
    delayMs: 1000,
    matchers: [error => classifyProviderError(error) === 'rate_limited', isTransportFailure],
  });

  /** `lowerReasoning` lets repair attempts think less, since a truncated step often spent its whole output budget on hidden reasoning. */
  constructor(options: { lowerReasoning?: LowerReasoning } = {}) {
    this.#lowerReasoning = options.lowerReasoning;
  }

  async #lowered(args: ProcessInputStepArgs, attempt: number) {
    try {
      const model = args.model;
      const modelId =
        typeof model === 'object' && model !== null && 'modelId' in model ? String(model.modelId) : undefined;
      const altflow = isRecord(args.providerOptions?.altflow) ? args.providerOptions.altflow : {};
      const current = typeof altflow.reasoningLevel === 'string' ? altflow.reasoningLevel : undefined;
      const level = modelId ? await this.#lowerReasoning?.(modelId, current, attempt) : undefined;
      if (!level) return undefined;
      return { providerOptions: { ...args.providerOptions, altflow: { ...altflow, reasoningLevel: level } } };
    } catch {
      return undefined; // keep the same level rather than failing the repair
    }
  }

  async processInputStep(args: ProcessInputStepArgs) {
    args.state.runId = args.runId;
    args.state.abortSignal = args.abortSignal;
    args.messageList.clearSystemMessages(tag);
    const stored = recoverySchema.safeParse(args.state.recovery);
    const recovery =
      stored.success && stored.data.runId === args.runId
        ? stored.data
        : latestRecovery(args.messageList.get.all.db(), args.runId);
    args.state.recovery = recovery;
    if (!recovery || recovery.status === 'recovered' || recovery.status === 'exhausted') return;
    if (recovery.reason === 'transport' || recovery.reason === 'rate-limit') {
      args.messageList.addSystem(
        recovery.reason === 'rate-limit'
          ? 'The previous model request was rejected because the model service was temporarily rate limited, before its pending tool calls were executed. Retry only this unfinished model step. Earlier successful tool actions remain committed: do not replay them. Prioritize any newer user instruction.'
          : 'The previous model stream was interrupted before its pending tool calls were executed. Retry only this unfinished model step. Earlier successful tool actions remain committed: do not replay them. Read existing files before editing, and write long documents in small sections rather than one large tool call. Prioritize any newer user instruction.',
        tag,
      );
      return this.#lowerReasoning ? this.#lowered(args, recovery.attempt) : undefined;
    }
    if (recovery.status === 'summarizing') {
      args.messageList.addSystem(
        'Automatic recovery could not finish the requested operation. Do not retry it. Give a brief, honest answer in the current output language: describe what is actually saved, what remains unfinished, and that the user can ask a new question or change the request. Never claim an unsaved document was saved. Prioritize any new user instruction. Keep this final answer under 200 words.',
        tag,
      );
      return { activeTools: [], tools: {}, toolChoice: 'none' as const };
    }
    args.messageList.addSystem(
      `An earlier model output in this turn was truncated by the provider's output limit. Only tool calls in that truncated step were NOT executed; successful actions in other steps remain committed. This is automatic repair ${recovery.attempt} of 2 in the same user turn. Prioritize new user instructions and do not repeat already delivered text or successful actions.
If a document was too long: write a small section to a draft file under drafts/ using the workspace file tools, then read and edit that draft in small sections. Keep each section under 2000 characters. Never overwrite an existing final document with a partial draft. Inspect the draft before retrying an edit; a previous successful write must not be duplicated. When the draft is complete, call save_project_document with path, the explicit document purpose, and sourcePath (the draft path), NOT the full content. For interactive scripts, call deliver_interactive_script with path and sourcePath, so the server validates and saves the draft. Do not emit the entire document again in a single tool call.
If a presentation or question was too long, make a concise preview or reference the saved file. If only reply text was truncated, finish it briefly from where it stopped.`,
      tag,
    );
    return this.#lowerReasoning ? this.#lowered(args, recovery.attempt) : undefined;
  }

  async processAPIError(args: ProcessAPIErrorArgs) {
    if (args.abortSignal?.aborted || typeof args.state.runId !== 'string') return;
    const retry = await this.#streamRetry.processAPIError(args);
    const knownReason =
      classifyProviderError(args.error) === 'rate_limited'
        ? 'rate-limit'
        : isTransportFailure(args.error)
          ? 'transport'
          : undefined;
    const previous = recoverySchema.safeParse(args.state.recovery);
    const previousReason = previous.success && previous.data.status === 'retrying' ? previous.data.reason : undefined;
    if (
      !retry?.retry &&
      (args.retryCount < maxRecoveryRetries ||
        (!knownReason && (!previousReason || terminalProviderFailures.has(classifyProviderError(args.error)))))
    )
      return;
    const next: Recovery = {
      runId: args.state.runId,
      attempt: Math.min(args.retryCount + 1, maxRecoveryRetries),
      status: retry?.retry ? 'retrying' : 'exhausted',
      reason: knownReason ?? previousReason ?? 'transport',
    };
    args.state.recovery = next;
    await args.writer?.custom({ type: eventType, data: next });
    logRecovery(next, args.stepNumber);
    return retry;
  }

  async processOutputStep(args: ProcessOutputStepArgs) {
    const runId = args.state.runId;
    if (typeof runId !== 'string' || (args.state.abortSignal as AbortSignal | undefined)?.aborted)
      return args.messageList;
    const previous = recoverySchema.safeParse(args.state.recovery);
    const recovery = previous.success ? previous.data : undefined;
    let next: Recovery | undefined;
    if (recovery?.status === 'summarizing') {
      next = { ...recovery, status: 'exhausted' };
    } else if (args.finishReason === 'length') {
      const attempt = recovery?.attempt ?? 0;
      next = {
        runId,
        attempt: Math.min(attempt + 1, maxRecoveryRetries),
        status: attempt < maxRecoveryRetries ? 'retrying' : 'summarizing',
        reason: 'output-limit',
      };
    } else if (
      recovery?.status === 'retrying' &&
      ((args.finishReason === 'stop' && !args.toolCalls?.length) || args.finishReason === 'tool-calls')
    ) {
      next = { ...recovery, status: 'recovered' };
    }
    if (next) {
      args.state.recovery = next;
      await args.writer?.custom({ type: eventType, data: next });
      logRecovery(next, args.stepNumber, args.finishReason);
    }
    return args.messageList;
  }
}

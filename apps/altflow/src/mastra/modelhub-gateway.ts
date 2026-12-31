import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { classifyProviderError } from '@mastra/core/error';
import { MastraModelGateway } from '@mastra/core/llm';
import type { ProviderConfig } from '@mastra/core/llm';
import { resolveCurrentSpan, SpanType } from '@mastra/core/observability';
import { wrapLanguageModel } from 'ai';
import { z } from 'zod';
import { isTransportFailure } from './agents/output-recovery';
import { markReferencePrompt, referenceOutputGuard } from './agents/reference-output';
import type { GuardEvent } from './agents/reference-output';
import { checkedToolCallInput } from './agents/tool-input-boundary';
import { applicationLogger, logIds } from './application-log';
import { chatOutputLimit, contextPolicy } from './context-policy.ts';
import { creatorMeterContext, fetchMeteredCreatorModel } from './creator-meter';
import { fetchWithProgressTimeout } from './model-progress-timeout';
import type { ModelProgressTimeouts } from './model-progress-timeout';
import { fillToolCallReasoning } from './modelhub-reasoning';
import { modelHubBaseURL } from './modelhub-url';
import { boundConversationForTitle, titleNaming } from './services/conversation-title';
import { taggedReasoning } from './tagged-reasoning';

type ChatModel = ReturnType<ReturnType<typeof createOpenAICompatible>['chatModel']>;
type ChatPrompt = Parameters<ChatModel['doGenerate']>[0]['prompt'];
type Generation = Awaited<ReturnType<ChatModel['doGenerate']>>;
type StreamPart =
  Awaited<ReturnType<ChatModel['doStream']>>['stream'] extends ReadableStream<infer Part> ? Part : never;

// The OpenAI-compatible adapter stringifies content tool results. Move image
// parts to a native user attachment after the tool results so their bytes never
// become text tokens. Keep tool-call IDs and textual results in their own role.
function nativeToolImages(prompt: ChatPrompt): ChatPrompt {
  return prompt.flatMap((message): ChatPrompt => {
    if (message.role !== 'tool') return [message];
    const images: Extract<ChatPrompt[number], { role: 'user' }>['content'] = [];
    const content = message.content.map(part => {
      if (part.type !== 'tool-result' || part.output.type !== 'content') return part;
      const value = part.output.value.filter(item => {
        if (item.type === 'image-data') {
          images.push({ type: 'file', data: item.data, mediaType: item.mediaType });
          return false;
        }
        if (item.type === 'image-url') {
          images.push({ type: 'file', data: new URL(item.url), mediaType: 'image/*' });
          return false;
        }
        return true;
      });
      if (value.length === part.output.value.length) return part;
      return {
        ...part,
        output: {
          type: 'text' as const,
          value: value.map(item => (item.type === 'text' ? item.text : JSON.stringify(item))).join('\n'),
        },
      };
    });
    return images.length
      ? [
          { ...message, content },
          { role: 'user' as const, content: images },
        ]
      : [message];
  });
}

const CATALOG_TTL_MS = 30_000;
const CATALOG_STALE_MAX_MS = 5 * 60_000;
const CATALOG_TIMEOUT_MS = 5_000;
const thinkingLevelSchema = z.enum(['off', 'auto', 'low', 'medium', 'high', 'max']);
const billingTierSchema = z.enum(['S', 'A', 'B', 'FAST', 'CLAUDE']);
const optionSchema = z
  .object({
    level: thinkingLevelSchema,
    target: z.string().min(1),
    supports_thinking_level: z.boolean(),
    supports_thinking_budget: z.boolean(),
    agent_budget_tokens: z.number().int().positive().optional(),
    billing_tier: billingTierSchema,
  })
  .refine(option => !option.supports_thinking_budget || option.agent_budget_tokens !== undefined);
const catalogModelSchema = z
  .object({
    id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
    display_name: z.string().min(1),
    sort_order: z.number().catch(0),
    default_thinking_level: thinkingLevelSchema,
    thinking_options: z.array(optionSchema).min(1),
  })
  .refine(
    model =>
      new Set(model.thinking_options.map(option => option.level)).size === model.thinking_options.length &&
      model.thinking_options.some(option => option.level === model.default_thinking_level),
  );
const catalogSchema = z
  .object({
    config_version: z.number().int().positive(),
    billing_tiers: z.record(z.string().min(1), billingTierSchema),
    // One malformed model (for example an id this deployment cannot route) is left out instead of
    // rejecting the whole catalog; the catalog still fails closed when no valid model remains.
    free_chat_models: z
      .array(z.unknown())
      .transform(models =>
        models.flatMap(model => {
          const parsed = catalogModelSchema.safeParse(model);
          if (parsed.success) return [parsed.data];
          applicationLogger.warn('model.catalog.invalid', {
            event: 'model.catalog.invalid',
            error_code: 'INVALID_CATALOG_MODEL',
            outcome: 'skipped',
          });
          return [];
        }),
      )
      .pipe(z.array(catalogModelSchema).min(1)),
  })
  .refine(catalog => new Set(catalog.free_chat_models.map(model => model.id)).size === catalog.free_chat_models.length);
type Catalog = z.infer<typeof catalogSchema>;
const infoSchema = z.object({
  data: z.array(
    z.object({
      model_name: z.string(),
      model_info: z
        .object({
          context_window: z.unknown().optional(),
          max_input_tokens: z.unknown().optional(),
          max_output_tokens: z.unknown().optional(),
        })
        .optional(),
    }),
  ),
});
const capacitySchema = z.number().int().positive().safe();

/** Product catalog and call routing share one validated ModelHub snapshot. */
export class ModelHubGateway extends MastraModelGateway {
  readonly id = 'altflow';
  readonly name = 'AltFlow ModelHub';
  #apiKey: string;
  #allowedModels?: readonly string[];
  #defaultReasoningLevel?: string;
  #defaultReasoningLevels: Record<string, string>;
  #baseURL: string;
  #progressTimeouts?: ModelProgressTimeouts;
  #snapshot?: Catalog;
  #expires = 0;
  #fetchedAt = 0;
  #pending?: Promise<Catalog>;
  #info: Record<string, number> = {};
  #outputs: Record<string, number> = {};
  #infoExpires = 0;
  #infoPending?: Promise<Record<string, number>>;
  constructor(options: {
    apiKey: string;
    baseURL?: string;
    allowedModels?: readonly string[];
    defaultReasoningLevel?: string;
    defaultReasoningLevels?: Record<string, string>;
    /** No-progress timeouts for upstream model requests; omitted means none. */
    progressTimeouts?: ModelProgressTimeouts;
  }) {
    super();
    if (!options.apiKey) throw new Error('ModelHub credential is not configured');
    this.#apiKey = options.apiKey;
    this.#allowedModels = options.allowedModels;
    this.#defaultReasoningLevel = options.defaultReasoningLevel;
    this.#defaultReasoningLevels = options.defaultReasoningLevels ?? {};
    this.#baseURL = modelHubBaseURL(options.baseURL);
    this.#progressTimeouts = options.progressTimeouts;
  }
  handlesModel(id: string) {
    return id.startsWith('altflow/');
  }
  async catalog(): Promise<Catalog> {
    const now = Date.now();
    if (this.#snapshot && now < this.#expires && now - this.#fetchedAt < CATALOG_STALE_MAX_MS) return this.#snapshot;
    if (this.#pending) return this.#pending;
    this.#pending = (async () => {
      try {
        const response = await fetch(`${this.#baseURL}/model-catalog`, {
          headers: { Authorization: `Bearer ${this.#apiKey}` },
          signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
          redirect: 'error',
        });
        if (!response.ok) throw new Error('ModelHub catalog is unavailable');
        const catalog = catalogSchema.parse(await response.json());
        // Apply the deployment policy before exposing or resolving models, including direct API overrides.
        this.#snapshot = catalogSchema.parse({
          ...catalog,
          free_chat_models: catalog.free_chat_models
            .filter(model => !this.#allowedModels || this.#allowedModels.includes(model.id))
            .map(model => ({
              ...model,
              default_thinking_level: model.thinking_options.some(
                option => option.level === (this.#defaultReasoningLevels[model.id] ?? this.#defaultReasoningLevel),
              )
                ? (this.#defaultReasoningLevels[model.id] ?? this.#defaultReasoningLevel!)
                : model.default_thinking_level,
            })),
        });
        this.#fetchedAt = Date.now();
      } catch {
        // Keep the last validated catalog for a short outage; never substitute the public registry.
        if (!this.#snapshot || Date.now() - this.#fetchedAt >= CATALOG_STALE_MAX_MS)
          throw new Error('ModelHub catalog is unavailable or invalid');
      }
      this.#expires = Date.now() + CATALOG_TTL_MS;
      return this.#snapshot;
    })();
    try {
      return await this.#pending;
    } finally {
      this.#pending = undefined;
    }
  }
  async modelInfo(): Promise<Record<string, number>> {
    if (Date.now() < this.#infoExpires) return this.#info;
    if (this.#infoPending) return this.#infoPending;
    this.#infoPending = (async () => {
      const capacities: Record<string, number> = {};
      const outputs: Record<string, number> = {};
      try {
        const response = await fetch(new URL('/model/info', this.#baseURL), {
          headers: { Authorization: `Bearer ${this.#apiKey}` },
          signal: AbortSignal.timeout(8000),
          redirect: 'error',
        });
        if (response.ok) {
          const info = infoSchema.parse(await response.json());
          for (const row of info.data) {
            const capacity = capacitySchema.safeParse(
              row.model_info?.max_input_tokens ?? row.model_info?.context_window,
            );
            if (!capacity.success) continue;
            // Routing pools can publish multiple deployments. Use the smallest declared input limit.
            capacities[row.model_name] = Math.min(capacities[row.model_name] ?? capacity.data, capacity.data);
            const output = capacitySchema.safeParse(row.model_info?.max_output_tokens);
            if (output.success) outputs[row.model_name] = Math.min(outputs[row.model_name] ?? output.data, output.data);
          }
        }
      } catch {
        // Info is optional metadata. Unknown capacity must not break model routing or become a guessed limit.
      }
      this.#info = capacities;
      this.#outputs = outputs;
      this.#infoExpires = Date.now() + 60000;
      return capacities;
    })();
    try {
      return await this.#infoPending;
    } finally {
      this.#infoPending = undefined;
    }
  }
  /**
   * The catalog level `notches` steps below `level` (the model's default when unset), or undefined when the model
   * has no lower level or the level is not on the off < low < medium < high < max scale.
   */
  async lowerReasoningLevel(modelId: string, level: string | undefined, notches = 1): Promise<string | undefined> {
    const scale = ['off', 'low', 'medium', 'high', 'max'];
    const product = (await this.catalog()).free_chat_models.find(model => model.id === modelId);
    const current = scale.indexOf(level ?? product?.default_thinking_level ?? '');
    if (!product || current < 0) return undefined;
    const lower = product.thinking_options
      .map(option => option.level)
      .filter(candidate => scale.indexOf(candidate) >= 0 && scale.indexOf(candidate) < current)
      .sort((a, b) => scale.indexOf(b) - scale.indexOf(a));
    return lower[Math.min(Math.max(notches, 1), lower.length) - 1];
  }
  async modelOutputLimit(target: string): Promise<number | undefined> {
    await this.modelInfo();
    return this.#outputs[target];
  }
  async fetchProviders(): Promise<Record<string, ProviderConfig>> {
    const [catalog, info] = await Promise.all([this.catalog(), this.modelInfo()]);
    const contextWindows = (model: Catalog['free_chat_models'][number]) =>
      Object.fromEntries(
        model.thinking_options.flatMap(option => {
          const capacity = info[option.target];
          return capacity === undefined ? [] : [[option.level, contextPolicy(capacity).window]];
        }),
      );
    return {
      altflow: {
        name: this.name,
        gateway: this.id,
        apiKeyEnvVar: 'ALTFLOW_MODELHUB_API_KEY',
        url: this.#baseURL,
        modelContextWindows: Object.fromEntries(
          catalog.free_chat_models.flatMap(model => {
            const capacity = contextWindows(model)[model.default_thinking_level];
            return capacity === undefined ? [] : [[model.id, capacity]];
          }),
        ),
        modelNames: Object.fromEntries(catalog.free_chat_models.map(model => [model.id, model.display_name])),
        modelReasoning: Object.fromEntries(
          catalog.free_chat_models.map(model => [
            model.id,
            {
              defaultLevel: model.default_thinking_level,
              levels: model.thinking_options.map(option => option.level),
              contextWindows: contextWindows(model),
            },
          ]),
        ),
        models: [...catalog.free_chat_models]
          .sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id))
          .map(model => model.id),
      },
    };
  }
  async buildUrl() {
    return this.#baseURL;
  }
  async getApiKey() {
    return this.#apiKey;
  }
  async resolveLanguageModel({ modelId }: { modelId: string }) {
    return this.#languageModel(modelId, 'chat');
  }
  /** Only the server's checkpoint processor uses the auxiliary completion reservation. */
  async resolveSummaryModel(modelId: string) {
    return this.#languageModel(modelId, 'summary');
  }
  async resolveTitleModel(modelId: string) {
    return this.#languageModel(modelId, 'title');
  }
  async #languageModel(modelId: string, purpose: 'chat' | 'summary' | 'title') {
    const summary = purpose === 'summary';
    if (!(await this.catalog()).free_chat_models.some(model => model.id === modelId))
      throw new Error('Model is not in the ModelHub product catalog');
    const provider = createOpenAICompatible({
      name: this.id,
      apiKey: this.#apiKey,
      baseURL: this.#baseURL,
      includeUsage: true,
      supportsStructuredOutputs: true,
      fetch: async (url, init) => {
        if (String(url) !== `${this.#baseURL}/chat/completions` || typeof init?.body !== 'string') {
          throw new Error('Unsupported ModelHub request');
        }
        // Mastra caches model instances. Refresh here, then freeze one snapshot
        // per HTTP call so catalog changes apply to later generations too.
        const catalog = await this.catalog();
        const product = catalog.free_chat_models.find(model => model.id === modelId);
        const body = JSON.parse(init.body);
        if (!product) throw new Error('Model is not in the ModelHub product catalog');
        const titleLevel =
          purpose === 'title'
            ? ((await this.lowerReasoningLevel(modelId, product.default_thinking_level, 5)) ??
              product.default_thinking_level)
            : undefined;
        const level = titleLevel ?? body.reasoningLevel ?? product.default_thinking_level;
        const option = product.thinking_options.find(option => option.level === level);
        if (!option) throw new Error('Unsupported ModelHub reasoning level; select a level from the current catalog');
        for (const key of [
          'reasoningLevel',
          'reasoning_effort',
          'thinking',
          'thinking_budget',
          'thinking_budget_tokens',
          'enable_thinking',
          'modelhub_reasoning_effort',
          'modelhub_thinking_budget',
        ])
          delete body[key];
        const capacity = (await this.modelInfo())[option.target];
        const outputLimit =
          purpose === 'title'
            ? Math.min(
                Math.max(4096, (option.agent_budget_tokens ?? 0) + 1024),
                (await this.modelOutputLimit(option.target)) ?? 65536,
              )
            : summary
              ? 65536
              : chatOutputLimit(await this.modelOutputLimit(option.target));
        if (purpose === 'title') {
          body.messages = body.messages.map((message: { content?: unknown }) =>
            typeof message.content === 'string'
              ? { ...message, content: boundConversationForTitle(message.content) }
              : message,
          );
        }
        body.max_tokens = Math.min(
          typeof body.max_tokens === 'number' && body.max_tokens > 0 ? body.max_tokens : outputLimit,
          outputLimit,
        );
        body.model = option.target;
        if (option.supports_thinking_level) body.modelhub_reasoning_effort = option.level;
        if (option.supports_thinking_budget) body.modelhub_thinking_budget = option.agent_budget_tokens;
        body.messages = fillToolCallReasoning(body.messages);
        body.metadata = {
          ...body.metadata,
          source_host: 'mastra-studio',
          modelhub_product_model: product.id,
          ...(purpose === 'chat' &&
          /^deepseek-/i.test(product.id) &&
          Array.isArray(body.tools) &&
          body.tools.length &&
          process.env.ALTFLOW_DEEPSEEK_STRICT_TOOLS !== 'false'
            ? { modelhub_tool_schema: 'deepseek-strict-v1' }
            : {}),
          modelhub_catalog_version: String(catalog.config_version),
          modelhub_thinking_level: option.level,
        };
        const meter = creatorMeterContext.getStore();
        if (meter) {
          const traceId = resolveCurrentSpan()?.traceId ?? meter.traceId;
          body.user = meter.userId;
          body.metadata = {
            ...body.metadata,
            project_id: meter.projectId,
            session_id: meter.projectId,
            conversation_id: meter.conversationId,
            trace_user_id: meter.userId,
            job_id: meter.operationId,
            ...(traceId ? { trace_id: traceId } : {}),
          };
          body.metadata.spend_logs_metadata = {
            requested_model: product.id,
            project_id: meter.projectId,
            conversation_id: meter.conversationId,
            job_id: meter.operationId,
            ...(traceId ? { trace_id: traceId } : {}),
          };
        }
        if (body.creatorMeterRequired && !meter) throw new Error('Creator model request has no metering context');
        delete body.creatorMeterRequired;
        const serialized = JSON.stringify(body);
        const span = resolveCurrentSpan();
        const inference = span?.type === SpanType.MODEL_INFERENCE ? span : span?.findParent(SpanType.MODEL_INFERENCE);
        if (purpose === 'chat') {
          inference?.update({
            metadata: {
              modelHubRequest: {
                productModel: product.id,
                targetModel: option.target,
                reasoningLevel: option.level,
                reasoningBudget: body.modelhub_thinking_budget,
                maxOutputTokens: body.max_tokens,
                catalogVersion: catalog.config_version,
              },
            },
          });
        }
        if (meter) {
          const hasImage = body.messages?.some(
            (message: { content?: unknown }) =>
              Array.isArray(message.content) && message.content.some(part => part?.type === 'image_url'),
          );
          if (hasImage && !capacity) throw new Error('ModelHub context capacity is unavailable for image input');
          const inputBound = hasImage ? capacity : Buffer.byteLength(serialized) + 1024;
          const upperBound = Math.min(inputBound, capacity ?? inputBound) + body.max_tokens;
          return fetchMeteredCreatorModel(
            url,
            { ...init, body: serialized, redirect: 'error' },
            product.id,
            summary,
            upperBound,
            this.#progressTimeouts,
          );
        }
        return fetchWithProgressTimeout(
          url,
          { ...init, body: serialized, redirect: 'error' },
          this.#progressTimeouts ?? { firstByteMs: 0, idleMs: 0 },
        );
      },
    });
    const rawModel = provider.chatModel(modelId);
    const model =
      purpose === 'chat'
        ? wrapLanguageModel({ model: rawModel, middleware: taggedReasoning })
        : purpose === 'title'
          ? wrapLanguageModel({ model: rawModel, middleware: titleNaming })
          : rawModel;
    const callLog = () => {
      const meter = creatorMeterContext.getStore();
      const ids = logIds();
      const nativeTrace = resolveCurrentSpan()?.traceId;
      const trace_id = meter?.traceId ?? ids.trace_id ?? nativeTrace;
      const common = {
        ...ids,
        trace_id,
        ...(nativeTrace && nativeTrace !== trace_id && { model_trace_id: nativeTrace }),
        job_id: meter?.operationId ?? ids.job_id,
        generation_id: ids.generation_id ?? meter?.generationId,
        model_id: modelId,
        operation: purpose,
      };
      const start = performance.now();
      let logged = false;
      function finish(
        result?: Pick<Generation, 'finishReason' | 'usage'>,
        discarded: string[] = [],
        stage = 'compatible',
        error?: unknown,
      ) {
        if (logged) return;
        logged = true;
        const reason = result?.finishReason.unified ?? 'error';
        const data = {
          ...common,
          stage,
          finish_reason: reason,
          discarded_tools: discarded.length,
          duration_ms: Math.round(performance.now() - start),
          input_tokens: result?.usage.inputTokens.total,
          output_tokens: result?.usage.outputTokens.total,
        };
        for (const tool of discarded)
          applicationLogger.warn('tool.input.checked', {
            ...common,
            event: 'tool.input.checked',
            stage,
            tool,
            outcome: 'truncated',
            error_code: 'TOOL_INPUT_TRUNCATED',
            error_type: 'ToolInputError',
          });
        if (reason !== 'error') {
          applicationLogger.info('model.call.completed', {
            ...data,
            event: 'model.call.completed',
            outcome: 'success',
          });
          return;
        }
        if (error instanceof Error && error.name === 'AbortError') {
          applicationLogger.info('model.call.cancelled', {
            ...data,
            event: 'model.call.cancelled',
            outcome: 'cancelled',
          });
          return;
        }
        const failure = error && typeof error === 'object' ? error : {};
        const status =
          'statusCode' in failure && typeof failure.statusCode === 'number' ? failure.statusCode : undefined;
        const retryable =
          isTransportFailure(failure) ||
          classifyProviderError(failure) === 'rate_limited' ||
          ('isRetryable' in failure && failure.isRetryable === true) ||
          status === 429 ||
          (status !== undefined && status >= 500);
        const rejected = status !== undefined && status >= 400 && status < 500;
        applicationLogger[retryable || rejected ? 'warn' : 'error']('model.call.failed', {
          ...data,
          event: 'model.call.failed',
          http_status: status,
          error,
          error_type: 'ModelError',
          error_code: retryable
            ? 'MODEL_UPSTREAM_RETRYABLE'
            : rejected
              ? 'MODEL_REQUEST_REJECTED'
              : 'MODEL_CALL_FAILED',
          outcome: 'failure',
        });
      }
      function fail(error: unknown) {
        finish(undefined, [], undefined, error);
      }
      const guard = ({ reason, source, action, tool }: GuardEvent) =>
        applicationLogger.warn('model.reference.recovered', {
          ...common,
          event: 'model.reference.recovered',
          operation: action,
          stage: source,
          tool,
          error_code: 'REFERENCE_GUARD_' + reason.toUpperCase(),
          outcome: 'retry',
        });
      return { finish, fail, guard };
    };
    return {
      specificationVersion: model.specificationVersion,
      provider: model.provider,
      modelId: model.modelId,
      supportedUrls: model.supportedUrls,
      doGenerate: async (options: Parameters<ChatModel['doGenerate']>[0]) => {
        const log = callLog();
        try {
          const prompt = purpose === 'chat' ? markReferencePrompt(options.prompt) : options.prompt;
          const result = await model.doGenerate({ ...options, prompt: nativeToolImages(prompt) });
          const settled =
            purpose === 'chat' && result.finishReason.unified === 'length'
              ? { ...result, content: result.content.filter(part => part.type !== 'tool-call') }
              : purpose === 'chat'
                ? {
                    ...result,
                    content: await Promise.all(
                      result.content.map(async part =>
                        part.type === 'tool-call'
                          ? {
                              ...part,
                              input: await checkedToolCallInput(
                                part.input,
                                part.toolName,
                                options.tools?.find(
                                  (tool): tool is Extract<typeof tool, { type: 'function' }> =>
                                    tool.type === 'function' && tool.name === part.toolName,
                                )?.inputSchema,
                                part.toolCallId,
                                modelId,
                                result.response?.headers?.['x-modelhub-tool-mode'],
                              ),
                            }
                          : part,
                      ),
                    ),
                  }
                : result;
          const response =
            (purpose === 'chat' && referenceOutputGuard(prompt, log.guard)?.generate(settled)) || settled;
          log.finish(
            result,
            purpose === 'chat' && result.finishReason.unified === 'length'
              ? result.content.flatMap(part => (part.type === 'tool-call' ? [part.toolName] : []))
              : [],
            result.response?.headers?.['x-modelhub-tool-mode'],
          );
          return response;
        } catch (error) {
          log.fail(error);
          throw error;
        }
      },
      doStream: async (options: Parameters<ChatModel['doStream']>[0]) => {
        const log = callLog();
        try {
          const prompt = purpose === 'chat' ? markReferencePrompt(options.prompt) : options.prompt;
          const result = await model.doStream({ ...options, prompt: nativeToolImages(prompt) });
          const pending: StreamPart[] = [];
          const inputs = new Map<string, string>();
          const transform = new TransformStream<StreamPart, StreamPart>({
            async transform(part, controller) {
              if (part.type === 'error') log.fail(part.error);
              if (part.type === 'tool-input-start') inputs.set(part.id, part.toolName);
              if (part.type === 'tool-call') inputs.set(part.toolCallId, part.toolName);
              if (purpose === 'chat' && (part.type === 'tool-call' || part.type === 'tool-input-end')) {
                pending.push(part);
                return;
              }
              if (part.type === 'finish') {
                if (part.finishReason.unified === 'stop' || part.finishReason.unified === 'tool-calls') {
                  for (const call of pending)
                    controller.enqueue(
                      call.type === 'tool-call'
                        ? {
                            ...call,
                            input: await checkedToolCallInput(
                              call.input,
                              call.toolName,
                              options.tools?.find(
                                (tool): tool is Extract<typeof tool, { type: 'function' }> =>
                                  tool.type === 'function' && tool.name === call.toolName,
                              )?.inputSchema,
                              call.toolCallId,
                              modelId,
                              result.response?.headers?.['x-modelhub-tool-mode'],
                            ),
                          }
                        : call,
                    );
                }
                log.finish(
                  part,
                  purpose === 'chat' && part.finishReason.unified === 'length' ? [...inputs.values()] : [],
                  result.response?.headers?.['x-modelhub-tool-mode'],
                );
                inputs.clear();
                pending.length = 0;
              }
              controller.enqueue(part);
            },
            flush() {
              log.fail({ code: 'INCOMPLETE_STREAM' });
            },
          });
          void result.stream.pipeTo(transform.writable).catch(log.fail);
          const settled = { ...result, stream: transform.readable };
          return (purpose === 'chat' && referenceOutputGuard(prompt, log.guard)?.stream(settled)) || settled;
        } catch (error) {
          log.fail(error);
          throw error;
        }
      },
    };
  }
}

import { createHash, randomUUID } from 'node:crypto';
import type { InArgs } from '@libsql/client';
import { ALTFLOW_ACCOUNT_RESOURCE_KEY } from '@mastra/altflow-tools';
import { createSignal } from '@mastra/core/agent';
import type { Agent } from '@mastra/core/agent';
import {
  MASTRA_NORMALIZED_USER_KEY,
  MASTRA_RESOURCE_ID_KEY,
  MASTRA_SCOPES_KEY,
  RequestContext,
} from '@mastra/core/request-context';
import { registerApiRoute } from '@mastra/core/server';
import type { Middleware } from '@mastra/core/server';
import type { MastraStorage } from '@mastra/core/storage';
import { Memory } from '@mastra/memory';
import { z } from 'zod';
import { creatorLocaleKey, creatorLocaleSchema } from '../agents/creator-output-language';
import { projectConversation } from '../agents/reference-visibility';
import type { createAltFlowAuth } from '../altflow-auth';
import { applicationLogger, bindOperation, logIds, markRequestFailure, requestLogging } from '../application-log';
import { createCreatorBilling } from '../creator-billing';
import type { CreatorBilling } from '../creator-billing';
import { creatorFileId as fileId } from '../creator-file-id';
import { creatorGatewayContextKey, creatorResourceId, creatorThreadId } from '../creator-gateway-auth';
import type { CreatorGatewayClaims } from '../creator-gateway-auth';
import {
  createCreatorMeter,
  creatorMeterContext,
  creatorUsage,
  creatorAllowance,
  grantCreatorAllowance,
  trackCreatorBackground,
  creatorFinishReason,
} from '../creator-meter';
import type { CreatorMeter } from '../creator-meter';
import { defaultConversationModel } from '../model-policy';
import type { ModelHubGateway } from '../modelhub-gateway';
import type { ConversationFiles } from '../services/conversation-files';
import { generateConversationTitle, isGreetingOnly } from '../services/conversation-title';
import { fileStructure, fileStructureLimit } from '../services/file-structure';
import { OfficeReader } from '../services/office';
import { decodePlainText } from '../services/plain-text';
import type { SqlClient } from '../sql-client';
import { SubagentError } from '../subagents/runtime';
import type { SubagentRuntime } from '../subagents/runtime';
import { FileStorageError } from '../user-storage';
import type { UserFile } from '../user-storage';
import { creatorRouteFailure } from './creator-route-failure';
import { closeOpenQuestionParts } from './question-close';

const attachmentId = z.string().regex(/^[a-f0-9]{64}$/);
const uploadIdSchema = z.uuid();

const editableFileLimit = 10 * 1024 * 1024;
const editableFile = /\.(md|markdown|mdx|txt|csv|json|log|ya?ml)$/i;

function creatorFileEntry(file: UserFile) {
  const uploadId = /^\/uploads\/([^/]+)\/[^/]+$/.exec(file.path)?.[1];
  return {
    id: file.id ?? fileId(file.path, String(file.updatedAt)),
    editId: file.editId ?? fileId(file.path, String(file.updatedAt)),
    name: file.name,
    size: file.size,
    updatedAt: new Date(file.updatedAt).getTime(),
    path: file.path,
    ...('category' in file ? { category: file.category } : {}),
    ...('purpose' in file ? { purpose: file.purpose } : {}),
    ...(uploadIdSchema.safeParse(uploadId).success ? { uploadId } : {}),
    editable: file.source === 'generated' && file.size <= editableFileLimit && editableFile.test(file.name),
  };
}
const nativeImageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const imageByteLimit = 10 * 1024 * 1024;
const askAnswerWithAttachments = z
  .strictObject({
    answer: z.string().max(4000),
    attachments: z.array(attachmentId).min(1).max(8),
  })
  .refine(value => new Set(value.attachments).size === value.attachments.length);
const messageSchema = z
  .strictObject({
    resourceId: z.string(),
    threadId: z.string(),
    message: z.strictObject({
      contents: z.string().trim().max(20_000),
      metadata: z.record(z.string(), z.unknown()).optional(),
    }),
    ifIdle: z.strictObject({
      streamOptions: z.strictObject({
        model: z.string(),
        providerOptions: z.strictObject({
          altflow: z.strictObject({ reasoningLevel: z.string(), catalogVersion: z.string() }),
        }),
      }),
    }),
    expectedRunId: z.string().min(1).max(256).optional(),
    steerId: z.uuid().optional(),
    attachment: attachmentId.optional(),
    attachments: z.array(attachmentId).max(8).optional(),
  })
  .refine(({ message, attachment, attachments, expectedRunId, steerId }) => {
    const ids = [...(attachment ? [attachment] : []), ...(attachments ?? [])];
    return (
      Boolean(expectedRunId) === Boolean(steerId) &&
      ids.length <= 8 &&
      new Set(ids).size === ids.length &&
      Boolean(message.contents || ids.length)
    );
  });

function operationReceipt(value: unknown) {
  const { clockStart, logTraceId, ...receipt } = JSON.parse(String(value ?? '{}'));
  return {
    receipt,
    start: Number(clockStart),
    traceId: typeof logTraceId === 'string' && /^[a-f0-9]{32}$/.test(logTraceId) ? logTraceId : undefined,
  };
}

function bindReceipt(row: Record<string, unknown>) {
  return bindOperation(
    String(row.id),
    typeof row.run_id === 'string' ? row.run_id : undefined,
    operationReceipt(row.receipt).traceId,
  );
}

const HEARTBEAT_MS = 3000;
const LEASE_MS = 15000;
const ORPHAN_RECHECK_MS = [300, 700, 1500];

export function creatorOperationCancellation(
  accounts: ReturnType<typeof createAltFlowAuth>,
  db: SqlClient,
): Middleware {
  return async (c, next) => {
    if (c.req.method !== 'POST' || !c.req.path.endsWith('/agents/creator-agent/threads/abort')) return next();
    const claims = await accounts.verifyCreatorGateway(c.req.raw);
    if (!claims) return next();
    const input = z
      .object({ threadId: z.string(), resourceId: z.string(), expectedRunId: z.string() })
      .safeParse(await c.req.raw.clone().json());
    if (
      !input.success ||
      input.data.threadId !== creatorThreadId(claims.conversationId) ||
      input.data.resourceId !== creatorResourceId(claims.userId)
    )
      return next();
    await next();
    if (!c.res.ok) return;
    const cancelled = await db.execute({
      sql: "UPDATE creator_gateway_receipts SET state='cancelling',updated_ms=? WHERE thread=? AND resource=? AND run_id=? AND state IN ('accepted','suspended') RETURNING id,run_id,receipt",
      args: [Date.now(), input.data.threadId, input.data.resourceId, input.data.expectedRunId],
    });
    if (cancelled.rows[0]) bindReceipt(cancelled.rows[0]);
    if (cancelled.rows.length) c.res = Response.json({ aborted: true });
  };
}

export async function creatorGatewayRoutes({
  accounts,
  agent,
  db,
  storage,
  catalog,
  files,
  documents = new OfficeReader(files),
  subagents,
  billing = createCreatorBilling({
    backendUrl: process.env.ALTFLOW_BACKEND_URL,
    secret: process.env.ALTFLOW_CREATOR_SHARED_SECRET,
  }),
}: {
  accounts: ReturnType<typeof createAltFlowAuth>;
  agent: Agent;
  db: SqlClient;
  storage: MastraStorage;
  catalog: ModelHubGateway;
  files: ConversationFiles;
  documents?: OfficeReader;
  subagents?: SubagentRuntime;
  billing?: CreatorBilling;
}) {
  await db.execute(`CREATE TABLE IF NOT EXISTS creator_gateway_receipts (
    id TEXT PRIMARY KEY, thread TEXT NOT NULL, resource TEXT NOT NULL,
    state TEXT NOT NULL, run_id TEXT, receipt TEXT, boot_id TEXT NOT NULL, model TEXT NOT NULL, reasoning TEXT NOT NULL, request_hash TEXT NOT NULL, updated_ms INTEGER NOT NULL
  )`);

  await createCreatorMeter(db);
  await db.execute(`CREATE TABLE IF NOT EXISTS creator_gateway_branches (
    destination TEXT PRIMARY KEY, source TEXT NOT NULL, resource TEXT NOT NULL, boundary TEXT NOT NULL
  )`);

  /** Resolves uploaded-file ids for one conversation; shared by user messages and ask_user answers. */
  const resolveAttachments = (owner: string, thread: string, ids: string[]) =>
    files.run({ owner, root: thread }, async () => {
      const entries = new Map(
        (await files.list(owner))
          .filter(file => file.path.startsWith('/uploads/'))
          .flatMap(
            file =>
              [
                [file.id ?? fileId(file.path, String(file.updatedAt)), file],
                [fileId(file.path, String(file.updatedAt)), file],
              ] as const,
          ),
      );
      const attached: UserFile[] = [];
      for (const id of ids) {
        const file = entries.get(id);
        if (!file) return { ok: false, status: 404, error: 'Attachment unavailable' } as const;
        attached.push(file);
      }
      const imageBytes = attached.reduce((sum, file) => sum + (nativeImageTypes.has(file.mimeType) ? file.size : 0), 0);
      if (imageBytes > imageByteLimit) return { ok: false, status: 400, error: 'Images exceed size limit' } as const;
      return { ok: true, files: attached } as const;
    });
  await db.execute(`CREATE TABLE IF NOT EXISTS creator_gateway_approvals (
    operation_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, answer_hash TEXT NOT NULL,
    receipt TEXT, PRIMARY KEY(operation_id, tool_call_id)
  )`);
  await db.execute(`CREATE TABLE IF NOT EXISTS creator_gateway_steers (
    operation_id TEXT NOT NULL, id TEXT NOT NULL, request_hash TEXT NOT NULL,
    receipt TEXT, PRIMARY KEY(operation_id, id)
  )`);
  const bootId = randomUUID();
  const outputWatchers = new Map<string, symbol>();
  const scopedContext = (
    claims: NonNullable<Awaited<ReturnType<typeof accounts.verifyCreatorGateway>>>,
    resource: string,
  ) => {
    const context = new RequestContext();
    context.setRaw(creatorGatewayContextKey, claims);
    context.setRaw(MASTRA_NORMALIZED_USER_KEY, { id: claims.userId, username: claims.username, role: claims.role });
    context.setRaw(ALTFLOW_ACCOUNT_RESOURCE_KEY, resource);
    context.set(MASTRA_RESOURCE_ID_KEY, resource);
    context.set(MASTRA_SCOPES_KEY, [`resource:${resource}`]);
    context.set('mastra__userPermissions', ['agents:execute', 'memory:read', 'memory:write']);
    return context;
  };
  const conversationTitle = async (
    memory: NonNullable<Awaited<ReturnType<Agent['getMemory']>>>,
    threadId: string,
    resourceId: string,
    title?: string,
  ) => {
    if (title && title !== '新会话') return title;
    const { messages } = await memory.recall({
      threadId,
      resourceId,
      perPage: 40,
      orderBy: { field: 'createdAt', direction: 'ASC' },
      hideSignals: [],
    });
    for (const message of messages) {
      const signal = z.object({ type: z.string() }).safeParse(message.content.metadata?.signal).data?.type;
      if (message.role !== 'user' && !(message.role === 'signal' && (signal === 'user' || signal === 'user-message')))
        continue;
      const topic = message.content.parts
        .flatMap(part => (part.type === 'text' ? [part.text] : []))
        .join('\n')
        .replace(/<attachment>[\s\S]*?<\/attachment>/g, '')
        .replace(/[\u0000-\u001f]+/g, ' ')
        .trim();
      if (topic && !isGreetingOnly(topic) && !/^(?:我是|我叫)/.test(topic)) return [...topic].slice(0, 20).join('');
    }
    return undefined;
  };
  const lookup = async (id: string, thread: string, resource: string) => {
    const row = (
      await db.execute({
        sql: 'SELECT * FROM creator_gateway_receipts WHERE id=? AND thread=? AND resource=?',
        args: [id, thread, resource],
      })
    ).rows[0];
    if (row) bindReceipt(row);
    return row;
  };
  const persistedRunStatus = async (runId: unknown) => {
    if (typeof runId !== 'string') return null;
    const workflows = await storage.getStore('workflows');
    if (!workflows) return null;
    for (const workflowName of ['durable-agentic-loop', 'agentic-loop']) {
      const status =
        typeof workflows.loadWorkflowRunStatus === 'function'
          ? await workflows.loadWorkflowRunStatus({ workflowName, runId })
          : (await workflows.loadWorkflowSnapshot({ workflowName, runId }))?.status;
      if (status) return status;
    }
    return null;
  };
  const finishOperations = async (statement: { sql: string; args: InArgs }, error?: unknown) => {
    const result = await db.execute({
      ...statement,
      sql: statement.sql + ' RETURNING id,state,run_id,receipt,updated_ms',
    });
    for (const row of result.rows) {
      const state = String(row.state);
      if (state === 'rejected') continue;
      const { start, traceId } = operationReceipt(row.receipt);
      const event = 'creator.operation.' + state;
      const data = {
        event,
        job_id: row.id,
        ...(traceId && { trace_id: traceId }),
        ...(row.run_id && { generation_id: row.run_id }),
        duration_ms: start > 0 ? Math.max(0, Number(row.updated_ms) - start) : undefined,
        outcome: state === 'completed' ? 'success' : state === 'cancelled' ? 'cancelled' : 'failure',
      };
      if (state === 'interrupted')
        applicationLogger.error(event, {
          ...data,
          error_code: 'CREATOR_RUN_INTERRUPTED',
          error_type: 'RunInterrupted',
          error,
        });
      else applicationLogger.info(event, data);
    }
    return result;
  };
  const setState = (id: string, state: string, error?: unknown) =>
    finishOperations(
      {
        sql: "UPDATE creator_gateway_receipts SET state=?,updated_ms=? WHERE id=? AND state IN ('dispatching','accepted','cancelling','suspended')",
        args: [state, Date.now(), id],
      },
      error,
    );

  const awaitingUser = async (thread: string, resource: string, runId: unknown) => {
    const { runs } = await agent.listSuspendedRuns({ threadId: thread, resourceId: resource });
    return (
      runs
        .find(run => run.runId === runId)
        ?.toolCalls.some(call => ['ask_user', 'submit_plan'].includes(call.toolName ?? '')) ?? false
    );
  };

  const expiredAnswer = '（该提问已失效，用户没有通过卡片作答，请以用户接下来的消息为准。）';
  const settledStates = new Set(['cancelled', 'interrupted', 'completed', 'rejected']);
  const questionTools = new Set(['ask_user', 'submit_plan']);
  // A question whose run can no longer resume must not stay pending in the thread: the composer would keep
  // routing every reply to an answer that is refused. Closing the call lets the next message go out as a turn.
  const closeQuestions = async (
    memory: NonNullable<Awaited<ReturnType<Agent['getMemory']>>>,
    thread: string,
    resource: string,
    matches: (call: { toolCallId: string; toolName: string }) => boolean,
    pageLimit = 3,
  ) => {
    let closed = 0;
    for (let page = 0; page < pageLimit; page++) {
      const { messages, hasMore } = await memory.recall({
        threadId: thread,
        resourceId: resource,
        page,
        perPage: 50,
        hideSignals: [],
        orderBy: { field: 'createdAt', direction: 'DESC' },
      });
      for (const message of messages) {
        const next = closeOpenQuestionParts(message.content.parts, matches, expiredAnswer);
        if (!next.closed) continue;
        if (!(memory instanceof Memory)) throw new Error('Question recovery requires message update support');
        closed += next.closed;
        await memory.updateMessages({
          messages: [{ id: message.id, content: { ...message.content, parts: next.parts } }],
        });
      }
      if (!hasMore) break;
    }
    return closed;
  };
  const expireQuestion = (
    memory: NonNullable<Awaited<ReturnType<Agent['getMemory']>>>,
    thread: string,
    resource: string,
    toolCallId: string,
  ) => closeQuestions(memory, thread, resource, call => call.toolCallId === toolCallId);
  // Runs when a thread is opened or an operation settles: with no live run left to answer, every still-open
  // question in the thread is unanswerable, and any receipt still waiting on one is over.
  const closeOrphanQuestions = async (
    claims: NonNullable<Awaited<ReturnType<typeof accounts.verifyCreatorGateway>>>,
    thread: string,
    resource: string,
  ) => {
    try {
      if (agent.getActiveThreadRunId({ threadId: thread, resourceId: resource })) {
        const { runs } = await agent.listSuspendedRuns({ threadId: thread, resourceId: resource });
        if (!runs.length) return;
      }
      const pendingQuestion = async () => {
        const { runs } = await agent.listSuspendedRuns({ threadId: thread, resourceId: resource });
        return {
          runs,
          open: runs.some(run => run.toolCalls.some(call => questionTools.has(call.toolName ?? ''))),
        };
      };
      let seen = await pendingQuestion();
      for (const delay of ORPHAN_RECHECK_MS) {
        if (seen.open) return;
        await new Promise(resolve => setTimeout(resolve, delay));
        seen = await pendingQuestion();
      }
      if (seen.open) return;
      const receipts = await db.execute({
        sql: "SELECT run_id,state FROM creator_gateway_receipts WHERE thread=? AND resource=? AND state IN ('dispatching','accepted','suspended')",
        args: [thread, resource],
      });
      for (const receipt of receipts.rows) {
        const status = await persistedRunStatus(receipt.run_id);
        if (status && !['success', 'failed', 'canceled'].includes(status)) return;
        if (!status && ['dispatching', 'accepted'].includes(String(receipt.state))) return;
      }
      const memory = await agent.getMemory({ requestContext: scopedContext(claims, resource) });
      if (!memory) return;
      const closed = await closeQuestions(memory, thread, resource, call => questionTools.has(call.toolName));
      const cancelled = await finishOperations({
        sql: "UPDATE creator_gateway_receipts SET state='cancelled',updated_ms=? WHERE thread=? AND resource=? AND state='suspended'",
        args: [Date.now(), thread, resource],
      });
      // This check runs every time a thread is opened; only an actual close is worth a line.
      if (!closed && !cancelled.rows.length) return;
      applicationLogger.warn('creator.questions.closed', { event: 'creator.questions.closed', outcome: 'recovered' });
    } catch {}
  };

  const meters = new Map<string, CreatorMeter>();
  const questionCleanups = new Map<string, Promise<void>>();
  const scheduleQuestionCleanup = (claims: CreatorGatewayClaims, thread: string, resource: string) => {
    const key = JSON.stringify([resource, thread]);
    if (questionCleanups.has(key)) return;
    const work = closeOrphanQuestions(claims, thread, resource).finally(() => questionCleanups.delete(key));
    questionCleanups.set(key, work);
  };
  const pendingTitles = new Map<string, Promise<void>>();
  const operationMeter = (
    operationId: string,
    tokenBudget: number,
    claims: Pick<CreatorGatewayClaims, 'userId' | 'projectId' | 'conversationId'>,
  ) => {
    let meter = meters.get(operationId);
    if (!meter) {
      meter = {
        db,
        operationId,
        tokenBudget,
        billing,
        userId: claims.userId,
        projectId: claims.projectId,
        conversationId: claims.conversationId,
        background: new Set(),
        controller: new AbortController(),
        onRootWake: async runId => {
          const updated = await db.execute({
            sql: `UPDATE creator_gateway_receipts SET run_id=?, receipt=json_set(receipt,'$.runId',?), updated_ms=? WHERE id=? AND state='accepted'`,
            args: [runId, runId, Date.now(), operationId],
          });
          if (updated.rowsAffected && meter) {
            meter.generationId = runId;
            applicationLogger.info('creator.operation.resumed', {
              event: 'creator.operation.resumed',
              job_id: operationId,
              trace_id: meter.traceId,
              generation_id: runId,
              stage: 'wake',
            });
          }
        },
      };
      meters.set(operationId, meter);
    }
    const ids = logIds();
    meter.traceId = ids.trace_id;
    meter.generationId = ids.generation_id;
    meter.rootFinishReason = undefined;
    return meter;
  };
  const watchOutput = (
    id: string,
    output: {
      consumeStream: () => Promise<void>;
      finishReason: PromiseLike<string | undefined>;
      tripwire?: unknown;
    },
    settled?: () => Promise<void>,
  ) => {
    const watcher = Symbol();
    outputWatchers.set(id, watcher);
    const heartbeat = setInterval(() => {
      void db
        .execute({
          sql: "UPDATE creator_gateway_receipts SET updated_ms=? WHERE id=? AND state IN ('accepted','cancelling') RETURNING state",
          args: [Date.now(), id],
        })
        .then(async result => {
          if (result.rows[0]?.state === 'cancelling') meters.get(id)?.controller?.abort();
          if (result.rowsAffected) return;
          const row = (await db.execute({ sql: 'SELECT state FROM creator_gateway_receipts WHERE id=?', args: [id] }))
            .rows[0];
          if (row?.state === 'cancelling' || row?.state === 'cancelled') meters.get(id)?.controller?.abort();
        })
        .catch(() => {});
    }, HEARTBEAT_MS);
    heartbeat.unref();
    void output
      .consumeStream()
      .then(() => creatorFinishReason(output))
      .then(async reason => {
        const meter = meters.get(id);
        if (reason === 'aborted') meter?.controller?.abort();
        while (meter?.background?.size) await Promise.allSettled([...meter.background]);
        if (meter?.controller?.signal.aborted) reason = 'aborted';
        else if (reason !== 'aborted') reason = meter?.rootFinishReason ?? reason;
        if (outputWatchers.get(id) !== watcher) return;
        if (reason === 'suspended') {
          const row = (
            await db.execute({
              sql: 'SELECT thread,resource,run_id FROM creator_gateway_receipts WHERE id=?',
              args: [id],
            })
          ).rows[0];
          if (row && (await awaitingUser(String(row.thread), String(row.resource), row.run_id)))
            await db.execute({
              sql: "UPDATE creator_gateway_receipts SET state='suspended',updated_ms=? WHERE id=? AND state='accepted'",
              args: [Date.now(), id],
            });
          return;
        }
        await setState(
          id,
          reason === 'aborted'
            ? 'cancelled'
            : !reason || reason === 'error' || reason === 'tripwire'
              ? 'interrupted'
              : 'completed',
        );
        meters.delete(id);
        await settled?.();
      })
      .catch(async error => {
        if (outputWatchers.get(id) !== watcher) return;
        const meter = meters.get(id);
        meter?.controller?.abort();
        while (meter?.background?.size) await Promise.allSettled([...meter.background]);
        if (outputWatchers.get(id) !== watcher) return;
        const state = (await db.execute({ sql: 'SELECT state FROM creator_gateway_receipts WHERE id=?', args: [id] }))
          .rows[0]?.state;
        if (state !== 'cancelled') await setState(id, state === 'cancelling' ? 'cancelled' : 'interrupted', error);
        meters.delete(id);
        await settled?.();
      })
      .catch(() => {})
      .finally(() => {
        clearInterval(heartbeat);
        if (outputWatchers.get(id) === watcher) outputWatchers.delete(id);
      });
  };

  const route = (
    path: string,
    method: 'GET' | 'POST',
    handler: (input: {
      request: Request;
      claims: NonNullable<Awaited<ReturnType<typeof accounts.verifyCreatorGateway>>>;
      thread: string;
      resource: string;
    }) => Promise<Response>,
  ) =>
    registerApiRoute('/creator-gateway/' + path, {
      method,
      requiresAuth: false,
      // The server skips global middleware for routes with their own gateway authentication.
      middleware: requestLogging,
      handler: async c => {
        const request = c.req.raw;
        const claims = await accounts.verifyCreatorGateway(request);
        if (!claims) return c.json({ error: 'Creator gateway authentication required' }, 401);
        if (claims.operationId) bindOperation(claims.operationId);
        const resource = creatorResourceId(claims.userId);
        try {
          const response = await handler({ request, claims, thread: creatorThreadId(claims.conversationId), resource });
          response.headers.set('Cache-Control', 'no-store');
          return response;
        } catch (error) {
          const failure = creatorRouteFailure(path, error, request.signal.aborted);
          return c.json(failure.body, failure.status);
        }
      },
    });
  return [
    route('catalog', 'GET', async () => {
      const snapshot = await catalog.catalog();
      const models = snapshot.free_chat_models;
      const defaultModelId =
        models.find(model => 'altflow/' + model.id === defaultConversationModel)?.id ?? models[0]?.id;
      if (!defaultModelId) return Response.json({ error: 'Creator model catalog unavailable' }, { status: 503 });
      return Response.json({
        configVersion: String(snapshot.config_version),
        defaultModelId: 'altflow/' + defaultModelId,
        models: models.map(model => ({
          id: 'altflow/' + model.id,
          displayName: model.display_name,
          defaultThinkingLevel: model.default_thinking_level,
          thinkingOptions: model.thinking_options.map(option => ({ level: option.level, label: option.level })),
        })),
      });
    }),
    route('thread', 'POST', async ({ claims, resource, thread }) => {
      const memory = await agent.getMemory({ requestContext: scopedContext(claims, resource) });
      if (!memory) return Response.json({ error: 'Thread memory unavailable' }, { status: 503 });
      const existing = await memory.getThreadById({ threadId: thread });
      if (
        existing &&
        (existing.resourceId !== resource ||
          (existing.metadata?.creatorProjectId && existing.metadata.creatorProjectId !== claims.projectId))
      )
        return Response.json({ error: 'Thread unavailable' }, { status: 404 });
      if (existing) await closeOrphanQuestions(claims, thread, resource);
      let current = existing;
      if (!current) {
        try {
          current = await memory.createThread({
            threadId: thread,
            resourceId: resource,
            metadata: { creatorProjectId: claims.projectId },
          });
        } catch (error) {
          current = await memory.getThreadById({ threadId: thread });
          if (current?.resourceId !== resource || current.metadata?.creatorProjectId !== claims.projectId) throw error;
        }
      }
      if (current.metadata?.creatorProjectId === claims.projectId && !current.metadata.creatorBranchOf) {
        await files.restoreProjectReferences(memory, claims.userId, resource, claims.projectId, thread);
      }
      return Response.json({
        agentId: 'creator-agent',
        threadId: thread,
        resourceId: resource,
        title:
          existing && !pendingTitles.has(thread)
            ? await conversationTitle(memory, thread, resource, existing.title)
            : undefined,
      });
    }),
    route('branch', 'POST', async ({ request, claims, resource, thread }) => {
      const input = z
        .strictObject({
          destination: z.string().regex(/^fc_[0-9a-f-]{36}$/),
          throughMessageId: z.string().max(256),
        })
        .safeParse(await request.json());
      if (!input.success || input.data.destination === claims.conversationId)
        return new Response(null, { status: 400 });
      const destination = creatorThreadId(input.data.destination);
      const memory = await agent.getMemory({ requestContext: scopedContext(claims, resource) });
      if (!memory) return new Response(null, { status: 503 });
      const source = await memory.getThreadById({ threadId: thread });
      if (source?.resourceId !== resource || source.metadata?.creatorProjectId !== claims.projectId)
        return new Response(null, { status: 404 });
      const branchTransaction = await db.transaction('deferred');
      const keepAlive = setInterval(() => {
        void branchTransaction.execute('SELECT 1').catch(() => {});
      }, 10_000);
      try {
        await branchTransaction.execute({
          sql: 'INSERT OR IGNORE INTO creator_gateway_branches VALUES (?,?,?,?)',
          args: [destination, thread, resource, input.data.throughMessageId],
        });
        const claimed = await branchTransaction.execute({
          sql: 'UPDATE creator_gateway_branches SET boundary=boundary WHERE destination=? AND source=? AND resource=? AND boundary=?',
          args: [destination, thread, resource, input.data.throughMessageId],
        });
        if (!claimed.rowsAffected) return new Response(null, { status: 409 });
        const existing = await memory.getThreadById({ threadId: destination });
        if (existing) {
          if (
            existing.resourceId !== resource ||
            existing.metadata?.creatorBranchOf !== thread ||
            existing.metadata?.creatorProjectId !== claims.projectId
          )
            return new Response(null, { status: 409 });
          if (!existing.metadata?.creatorBranchPending) {
            await branchTransaction.commit();
            return Response.json({ threadId: destination, title: existing.title });
          }
          await memory.deleteThread(destination);
        }
        const activeRunId = agent.getActiveThreadRunId({ threadId: thread, resourceId: resource });
        if (activeRunId && !(await awaitingUser(thread, resource, activeRunId)))
          return new Response(null, { status: 409 });

        const ids: string[] = [];
        const attachmentPaths = new Set<string>();
        const boundary = input.data.throughMessageId;
        let reached = false;
        for (let page = 0; ; page++) {
          const { messages, hasMore } = await memory.recall({
            threadId: thread,
            resourceId: resource,
            page,
            perPage: 100,
            hideSignals: [],
            orderBy: { field: 'createdAt', direction: 'ASC' },
          });
          for (const message of messages) {
            ids.push(message.id);
            for (const part of message.content.parts) {
              // Uploads attached to ask_user answers live in the tool result, not in a user message.
              if (part.type === 'tool-invocation' && part.toolInvocation.toolName === 'ask_user') {
                const answered = part.toolInvocation.state === 'result' ? part.toolInvocation.result : undefined;
                if (!answered || typeof answered !== 'object' || !('attachments' in answered)) continue;
                for (const item of Array.isArray(answered.attachments) ? answered.attachments : []) {
                  if (typeof item?.path === 'string' && /^\/uploads\/[^/\r\n]+\/[^\r\n]+$/.test(item.path))
                    attachmentPaths.add(item.path);
                }
                continue;
              }
              if (part.type !== 'text' || (message.role !== 'user' && message.role !== 'signal')) continue;
              for (const marker of part.text.matchAll(
                /<attachment>\s*(\/uploads\/[^/\r\n]+\/[^\r\n]+)\r?\n<\/attachment>/g,
              ))
                attachmentPaths.add(marker[1]!);
            }
            if (message.id === boundary) {
              reached = true;
              break;
            }
          }
          if (reached || !hasMore || !messages.length) break;
        }
        if (boundary && !reached) return new Response(null, { status: 404 });
        const leftovers = await files.run({ owner: claims.userId, root: destination }, () => files.list(claims.userId));
        await files.discardBranchFiles(
          claims.userId,
          destination,
          leftovers.map(file => file.path),
        );
        const copiedPaths = await files.copyForBranch(claims.userId, thread, destination, attachmentPaths);
        let title: string | undefined;
        try {
          const { thread: cloned } = await memory.copyThread({
            sourceThreadId: thread,
            newThreadId: destination,
            resourceId: resource,
            title: source.title || undefined,
            metadata: { creatorProjectId: claims.projectId, creatorBranchOf: thread, creatorBranchPending: true },
            options: { messageFilter: { messageIds: ids } },
          });
          title = cloned.title;
          try {
            await closeQuestions(
              memory,
              destination,
              resource,
              call => questionTools.has(call.toolName),
              Number.POSITIVE_INFINITY,
            );
          } catch (error) {
            await memory.deleteThread(destination);
            throw error;
          }
          await memory.updateThread({ id: destination, metadata: { ...cloned.metadata, creatorBranchPending: false } });
        } catch (error) {
          await files.discardBranchFiles(claims.userId, destination, copiedPaths);
          throw error;
        }
        await branchTransaction.commit();
        return Response.json({ threadId: destination, title });
      } catch (error) {
        if (error instanceof Error && 'code' in error && ['SQLITE_BUSY', '55P03'].includes(String(error.code)))
          return new Response(null, { status: 409 });
        throw error;
      } finally {
        clearInterval(keepAlive);
        if (!branchTransaction.closed) await branchTransaction.rollback();
        branchTransaction.close();
      }
    }),
    route('subagents', 'GET', async ({ request, claims, thread, resource }) => {
      const taskStore = await storage.getStore('threadState');
      const tasks = (await taskStore?.getState({ threadId: thread, type: 'task' })) ?? [];
      const operation = (
        await db.execute({
          sql: `SELECT id,state,run_id,receipt,updated_ms FROM creator_gateway_receipts
                WHERE thread=? AND resource=? AND (state IN ('dispatching','accepted','suspended','cancelling')
                  OR (state IN ('completed','cancelled','interrupted') AND run_id IS NOT NULL))
                ORDER BY CASE WHEN state IN ('completed','cancelled','interrupted') THEN 1 ELSE 0 END, updated_ms DESC LIMIT 1`,
          args: [thread, resource],
        })
      ).rows[0];
      const usageRows = (
        await db.execute({
          sql: 'SELECT r.id,r.state,c.model_id,c.ended_ms,c.usage FROM (SELECT id,state FROM creator_gateway_receipts WHERE thread=? AND resource=? ORDER BY updated_ms DESC LIMIT 50) r LEFT JOIN creator_gateway_calls c ON c.operation_id=r.id ORDER BY r.id,c.started_ms,c.id',
          args: [thread, resource],
        })
      ).rows;
      const usageRecords = new Map<
        string,
        {
          signalId: string;
          partial: boolean;
          models: { route: string; input: number; output: number; cacheRead: number }[];
        }
      >();
      for (const row of usageRows) {
        const signalId = String(row.id);
        const record = usageRecords.get(signalId) ?? {
          signalId,
          partial: !settledStates.has(String(row.state)),
          models: [],
        };
        usageRecords.set(signalId, record);
        if (!row.model_id) continue;
        const usage = row.ended_ms && row.usage ? JSON.parse(String(row.usage)) : undefined;
        if (!usage) {
          record.partial = true;
          continue;
        }
        const route = String(row.model_id);
        const model = record.models.find(model => model.route === route);
        if (model) {
          model.input += usage.inputTokens;
          model.output += usage.outputTokens;
          model.cacheRead += usage.cacheReadTokens;
        } else
          record.models.push({
            route,
            input: usage.inputTokens,
            output: usage.outputTokens,
            cacheRead: usage.cacheReadTokens,
          });
      }
      const state = operation?.state === 'cancelling' ? 'accepted' : String(operation?.state);
      const { start } = operationReceipt(operation?.receipt);
      const end = state === 'accepted' || state === 'dispatching' ? Date.now() : Number(operation?.updated_ms);
      const timing = operation && {
        state,
        signalId: String(operation.id),
        runId: typeof operation.run_id === 'string' ? operation.run_id : undefined,
        elapsedMs: start > 0 ? Math.max(0, end - start) : undefined,
      };
      const memory = await agent.getMemory({ requestContext: scopedContext(claims, resource) });
      const stored = await memory?.getThreadById({ threadId: thread });
      const title = stored?.resourceId === resource && stored.title !== '新会话' ? stored.title : undefined;
      const progress = {
        usageRecords: [...usageRecords.values()],
        title: title || undefined,
        titlePending: pendingTitles.has(thread),
        tasks,
        execution: settledStates.has(state) ? null : (timing ?? null),
        lastExecution: settledStates.has(state) ? timing : undefined,
      };
      if (!subagents) return Response.json({ children: [], messages: [], hasMore: false, page: 0, ...progress });
      const url = new URL(request.url);
      const address = z
        .object({ child: z.string().min(1).max(500).optional(), page: z.coerce.number().int().min(0).max(10000) })
        .safeParse({
          child: url.searchParams.get('child') ?? undefined,
          page: url.searchParams.get('page') ?? 0,
        });
      if (!address.success) return new Response(null, { status: 400 });
      try {
        const actor = await subagents.actor(scopedContext(claims, resource), thread);
        const snapshot = await subagents.snapshot(actor, address.data.child, address.data.page);
        return Response.json(
          projectConversation({
            ...progress,
            children: snapshot.children.map(
              ({ id, name, description, state, startedAt, finishedAt, elapsedMs, totalTokens }) => ({
                id,
                name,
                description,
                state,
                startedAt,
                finishedAt,
                elapsedMs,
                totalTokens,
              }),
            ),
            messages: snapshot.messages
              .filter(
                message =>
                  message.role === 'assistant' ||
                  (message.role === 'user' && message.content.metadata?.creatorDirectChildPrompt === true),
              )
              .map(({ id, role, text, tools, createdAt }) => ({ id, role, text, tools, createdAt })),
            hasMore: snapshot.hasMore,
            page: snapshot.page,
          }),
        );
      } catch (error) {
        if (error instanceof SubagentError && error.code === 'UNAUTHORIZED') return new Response(null, { status: 404 });
        throw error;
      }
    }),
    route('subagents', 'POST', async ({ request, claims, thread, resource }) => {
      if (!subagents || !claims.operationId) return new Response(null, { status: 409 });
      const input = z
        .object({
          child: z.string().min(1).max(500),
          runId: z.string().min(1).max(256),
          action: z.enum(['prompt', 'interrupt']),
          prompt: z.string().trim().min(1).max(20000).optional(),
        })
        .strict()
        .safeParse(await request.json());
      if (!input.success || (input.data.action === 'prompt' && !input.data.prompt))
        return new Response(null, { status: 400 });
      const row = await lookup(claims.operationId, thread, resource);
      const meter = meters.get(claims.operationId);
      if (
        !meter ||
        row?.state !== 'accepted' ||
        row.run_id !== input.data.runId ||
        agent.getActiveThreadRunId({ threadId: thread, resourceId: resource }) !== input.data.runId
      )
        return new Response(null, { status: 409 });
      return creatorMeterContext.run(meter, () => {
        const action = (async () => {
          try {
            const actor = await subagents.actor(scopedContext(claims, resource), thread);
            const snapshot = await subagents.snapshot(actor, input.data.child);
            if (!snapshot.children.some(child => child.id === input.data.child))
              return new Response(null, { status: 404 });
            if (meter.controller?.signal.aborted) return new Response(null, { status: 409 });
            if (input.data.action === 'prompt')
              await subagents.promptChild(actor, input.data.child, input.data.prompt!);
            else await subagents.interrupt(actor, input.data.child);
            return Response.json({ accepted: true });
          } catch (error) {
            if (error instanceof SubagentError)
              return new Response(null, { status: error.code === 'UNAUTHORIZED' ? 404 : 409 });
            throw error;
          }
        })();
        trackCreatorBackground(action);
        return action;
      });
    }),
    route('files/changes', 'GET', async ({ request, claims, thread }) => {
      const query = z
        .object({
          turn: z.string().min(1).max(200).optional(),
          path: z.string().min(1).max(1024).optional(),
        })
        .refine(value => Boolean(value.turn) === Boolean(value.path))
        .safeParse(Object.fromEntries(new URL(request.url).searchParams));
      if (!query.success) return new Response(null, { status: 400 });
      const { turn, path } = query.data;
      return files.run({ owner: claims.userId, root: thread }, async () =>
        Response.json(
          turn && path ? await files.turnDiff(claims.userId, turn, path) : await files.turnChanges(claims.userId),
        ),
      );
    }),
    route('files', 'GET', async ({ claims, thread }) => {
      const entries = await files.run({ owner: claims.userId, root: thread }, () => files.listed(claims.userId));
      return Response.json(entries.map(creatorFileEntry));
    }),
    route('file', 'GET', async ({ request, claims, thread }) => {
      const id = new URL(request.url).searchParams.get('id');
      if (!id) return new Response(null, { status: 400 });
      return files.run({ owner: claims.userId, root: thread }, async () => {
        const entry = await files.resolveId(claims.userId, id!);
        if (!entry) return new Response(null, { status: 404 });
        const snapshot = await files.snapshot(claims.userId, entry.path, entry.id);
        return new Response(new Uint8Array(snapshot.data), {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      });
    }),
    route('file/preview', 'GET', async ({ request, claims, thread }) => {
      const id = new URL(request.url).searchParams.get('id');
      if (!attachmentId.safeParse(id).success) return new Response(null, { status: 400 });
      return files.run({ owner: claims.userId, root: thread }, async () => {
        const entry = await files.resolveId(claims.userId, id!);
        if (!entry) return new Response(null, { status: 404 });
        const text = await documents.read(claims.userId, entry.path, request.signal);
        return Response.json({ text, format: 'text' }, { headers: { 'Cache-Control': 'private, no-store' } });
      });
    }),
    route('file/structure', 'GET', async ({ request, claims, thread }) => {
      const id = new URL(request.url).searchParams.get('id');
      if (!id) return new Response(null, { status: 400 });
      return files.run({ owner: claims.userId, root: thread }, async () => {
        const entry = await files.resolveId(claims.userId, id!);
        if (!entry) return new Response(null, { status: 404 });
        if (!editableFile.test(entry.name) || entry.size > fileStructureLimit)
          return Response.json({ graph: null, reason: 'not-text' });
        const snapshot = await files.snapshot(claims.userId, entry.path, entry.id);
        return Response.json(
          {
            ...fileStructure(decodePlainText(snapshot.data)),
            utf8: Buffer.from(snapshot.data.toString('utf8')).equals(snapshot.data),
            editId: snapshot.file.editId ?? fileId(snapshot.file.path, snapshot.file.updatedAt),
          },
          { headers: { 'Cache-Control': 'private, no-store' } },
        );
      });
    }),
    route('file/update', 'POST', async ({ request, claims, thread }) => {
      const id = attachmentId.safeParse(new URL(request.url).searchParams.get('id'));
      if (!id.success) return new Response(null, { status: 400 });
      const data = Buffer.from(await request.arrayBuffer());
      if (data.length > editableFileLimit) return new Response(null, { status: 413 });
      if (!Buffer.from(data.toString('utf8')).equals(data)) return new Response(null, { status: 400 });
      return files.run({ owner: claims.userId, root: thread }, async () => {
        const entry = await files.resolveId(claims.userId, id.data);
        if (!entry) return new Response(null, { status: 409 });
        if (!creatorFileEntry(entry).editable) return new Response(null, { status: 415 });
        if (!entry.aliasVersion || entry.aliasVersion !== entry.updatedAt) return new Response(null, { status: 409 });
        const saved = await files.write(claims.userId, entry.path, data, {
          expectedMtime: new Date(entry.updatedAt),
          mimeType: entry.mimeType,
          source: entry.source,
          overwrite: true,
        });
        return Response.json(creatorFileEntry(saved));
      });
    }),
    route('file', 'POST', async ({ request, claims, thread }) => {
      const upload = z
        .strictObject({
          name: z
            .string()
            .min(1)
            .max(240)
            .regex(/^[^/\\\u0000-\u001f]+$/),
          id: uploadIdSchema,
        })
        .safeParse(Object.fromEntries(new URL(request.url).searchParams));
      if (!upload.success) return new Response(null, { status: 400 });
      const { name, id } = upload.data;
      if (name === '.' || name === '..') return new Response(null, { status: 400 });
      const path = '/uploads/' + id + '/' + name;
      const data = Buffer.from(await request.arrayBuffer());
      if (data.length > 20 * 1024 * 1024) return new Response(null, { status: 413 });
      return files.run({ owner: claims.userId, root: thread }, async () => {
        let stored;
        try {
          stored = await files.write(claims.userId, path, data, { source: 'upload', overwrite: false });
        } catch (error) {
          if (!(error instanceof FileStorageError) || error.status !== 409) throw error;
          const previous = await files.read(claims.userId, path);
          if (!previous.equals(data)) return new Response(null, { status: 409 });
          stored = await files.info(claims.userId, path);
        }
        return Response.json({ id: stored.id ?? fileId(stored.path, String(stored.updatedAt)), name });
      });
    }),
    route('allowance', 'POST', async ({ request, claims, thread, resource }) => {
      if (!claims.operationId) return new Response(null, { status: 400 });
      const row = await lookup(claims.operationId, thread, resource);
      if (!row || !['accepted', 'dispatching', 'suspended'].includes(String(row.state)))
        return new Response(null, { status: 409 });
      const body = z
        .strictObject({ allowed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), denied: z.boolean().optional() })
        .safeParse(await request.json());
      if (!body.success) return new Response(null, { status: 400 });
      await grantCreatorAllowance(db, claims.operationId, body.data.allowed, body.data.denied);
      return new Response(null, { status: 204 });
    }),
    route('operation', 'GET', async ({ claims, thread, resource }) => {
      if (!claims.operationId) return new Response(null, { status: 400 });
      const row = await lookup(claims.operationId, thread, resource);
      if (!row) return new Response(null, { status: 404 });
      let state = String(row.state);
      if (
        ['dispatching', 'accepted'].includes(state) &&
        !outputWatchers.has(claims.operationId) &&
        Number(row.updated_ms) < Date.now() - LEASE_MS
      ) {
        const status = await persistedRunStatus(row.run_id);
        const terminal =
          status === 'success'
            ? 'completed'
            : status === 'canceled'
              ? 'cancelled'
              : status === 'failed'
                ? 'interrupted'
                : undefined;
        if (terminal) {
          await finishOperations({
            sql: "UPDATE creator_gateway_receipts SET state=?,updated_ms=? WHERE id=? AND state IN ('dispatching','accepted')",
            args: [terminal, Date.now(), claims.operationId],
          });
        } else if (status === 'suspended' && (await awaitingUser(thread, resource, row.run_id))) {
          await db.execute({
            sql: "UPDATE creator_gateway_receipts SET state='suspended',updated_ms=? WHERE id=? AND state IN ('dispatching','accepted')",
            args: [Date.now(), claims.operationId],
          });
        }
        state = String((await lookup(claims.operationId, thread, resource))?.state ?? state);
      }
      if (state === 'cancelling') {
        if (outputWatchers.has(claims.operationId) || Number(row.updated_ms) > Date.now() - LEASE_MS)
          state = 'accepted';
        else {
          await finishOperations({
            sql: "UPDATE creator_gateway_receipts SET state='cancelled',updated_ms=? WHERE id=? AND state='cancelling' AND updated_ms=?",
            args: [Date.now(), claims.operationId, row.updated_ms],
          });
          const current = await lookup(claims.operationId, thread, resource);
          state = current?.state === 'cancelling' ? 'accepted' : String(current?.state ?? state);
        }
      }
      if (['interrupted', 'cancelled', 'suspended'].includes(state)) scheduleQuestionCleanup(claims, thread, resource);
      const title =
        state === 'completed' && !pendingTitles.has(thread)
          ? await (async () => {
              const memory = await agent.getMemory({ requestContext: scopedContext(claims, resource) });
              const stored = await memory?.getThreadById({ threadId: thread });
              return memory && stored?.resourceId === resource
                ? conversationTitle(memory, thread, resource, stored.title)
                : undefined;
            })().catch(() => undefined)
          : undefined;
      return Response.json({
        state,
        title,
        requiredTokenAllowance: Number((await creatorAllowance(db, claims.operationId))?.requested ?? 0),
        receipt: row.receipt ? operationReceipt(row.receipt).receipt : null,
        usages: ['completed', 'cancelled', 'interrupted'].includes(state)
          ? await creatorUsage(db, claims.operationId, Date.now(), false, Number(row.updated_ms))
          : await creatorUsage(db, claims.operationId, Date.now(), true),
      });
    }),
    route('approval', 'POST', async ({ request, claims, thread, resource }) => {
      const { operationId, tokenBudget } = claims;
      const parsed = z
        .strictObject({
          threadId: z.literal(thread),
          resourceId: z.literal(resource),
          toolCallId: z.string().min(1).max(256),
          approved: z.boolean(),
          resumeData: z.unknown().optional(),
          locale: creatorLocaleSchema.optional(),
        })
        .safeParse(await request.json());
      if (!operationId || !tokenBudget || !parsed.success) return new Response(null, { status: 400 });
      const row = await lookup(operationId, thread, resource);
      const { toolCallId, approved, resumeData } = parsed.data;
      const gone = async () => {
        if (row?.state === 'suspended') {
          const expired = await finishOperations({
            sql: "UPDATE creator_gateway_receipts SET state='cancelled',updated_ms=? WHERE id=? AND state='suspended'",
            args: [Date.now(), operationId],
          });
          if (expired.rows.length === 1) meters.delete(operationId);
        }
        const memory = await agent.getMemory({ requestContext: scopedContext(claims, resource) });
        if (memory) await expireQuestion(memory, thread, resource, toolCallId).catch(() => {});
        return new Response(null, { status: 410 });
      };
      if (!row?.run_id)
        return row && settledStates.has(String(row.state)) ? gone() : new Response(null, { status: 409 });
      const digest = createHash('sha256')
        .update(JSON.stringify([approved, resumeData]))
        .digest('hex');
      const prior = (
        await db.execute({
          sql: 'SELECT answer_hash,receipt FROM creator_gateway_approvals WHERE operation_id=? AND tool_call_id=?',
          args: [operationId, toolCallId],
        })
      ).rows[0];
      if (prior?.receipt && prior.answer_hash === digest) return Response.json(JSON.parse(String(prior.receipt)));
      if (prior) return new Response(null, { status: 409 });
      if (settledStates.has(String(row.state))) return gone();
      if (!['accepted', 'suspended'].includes(String(row.state))) return new Response(null, { status: 409 });
      const runId = String(row.run_id);
      const { runs } = await agent.listSuspendedRuns({ threadId: thread, resourceId: resource });
      const suspended = runs.find(run => run.runId === runId);
      if (!suspended && row.state === 'suspended') return gone();
      const tool = suspended?.toolCalls.find(item => item.toolCallId === toolCallId);
      if (!tool || !['ask_user', 'submit_plan'].includes(tool.toolName ?? ''))
        return new Response(null, { status: 409 });
      let answer = resumeData;
      if (tool.toolName === 'ask_user') {
        const prompt = z
          .object({
            options: z.array(z.object({ label: z.string() })).optional(),
            selectionMode: z.enum(['single_select', 'multi_select']).optional(),
          })
          .safeParse(tool.suspendPayload);
        if (!prompt.success || !approved) return new Response(null, { status: 400 });
        const options = prompt.data.options?.map(item => item.label) ?? [];
        if (answer && typeof answer === 'object' && !Array.isArray(answer)) {
          const reply = askAnswerWithAttachments.safeParse(answer);
          if (!reply.success) return new Response(null, { status: 422 });
          const resolved = await resolveAttachments(claims.userId, thread, reply.data.attachments);
          if (!resolved.ok) return Response.json({ error: resolved.error }, { status: resolved.status });
          answer = {
            answer: reply.data.answer.trim(),
            attachments: resolved.files.map(file => ({
              id: file.id ?? fileId(file.path, String(file.updatedAt)),
              name: file.name,
              path: file.path,
              mediaType: file.mimeType,
            })),
          };
        }
        const valid =
          answer && typeof answer === 'object' && !Array.isArray(answer)
            ? true
            : typeof answer === 'string'
              ? answer.trim().length > 0 && answer.length <= 4000
              : prompt.data.selectionMode === 'multi_select' &&
                Array.isArray(answer) &&
                answer.length > 0 &&
                new Set(answer).size === answer.length &&
                answer.every(item => options.includes(item));
        if (typeof answer === 'string') answer = answer.trim();
        if (!valid) return new Response(null, { status: 422 });
      } else {
        if (resumeData !== undefined) return new Response(null, { status: 400 });
        answer = { action: approved ? 'approved' : 'rejected' };
      }
      const claim = await db.execute({
        sql: 'INSERT OR IGNORE INTO creator_gateway_approvals (operation_id,tool_call_id,answer_hash) VALUES (?,?,?)',
        args: [operationId, toolCallId, digest],
      });
      if (claim.rowsAffected !== 1) return new Response(null, { status: 409 });
      if (row.state === 'suspended') {
        const now = Date.now();
        const { start, receipt } = operationReceipt(row.receipt);
        const elapsed = start > 0 ? Math.max(0, Number(row.updated_ms) - start) : 0;
        const resumed = await db.execute({
          sql: "UPDATE creator_gateway_receipts SET state='accepted',receipt=?,updated_ms=? WHERE id=? AND state='suspended' AND updated_ms=?",
          args: [
            JSON.stringify({ ...receipt, logTraceId: logIds().trace_id, clockStart: now - elapsed }),
            now,
            operationId,
            row.updated_ms,
          ],
        });
        if (resumed.rowsAffected !== 1) {
          await db.execute({
            sql: 'DELETE FROM creator_gateway_approvals WHERE operation_id=? AND tool_call_id=? AND answer_hash=? AND receipt IS NULL',
            args: [operationId, toolCallId, digest],
          });
          return new Response(null, { status: 409 });
        }
      }
      const requestContext = scopedContext(claims, resource);
      if (parsed.data.locale) requestContext.set(creatorLocaleKey, parsed.data.locale);
      const output = await creatorMeterContext
        .run(operationMeter(operationId, tokenBudget, claims), () =>
          agent.resumeStream(answer, {
            runId,
            toolCallId,
            memory: { thread: thread, resource },
            scopes: [`resource:${resource}`],
            requestContext,
            model: String(row.model) as `altflow/${string}`,
            providerOptions: { altflow: { reasoningLevel: String(row.reasoning), creatorMeterRequired: true } },
          }),
        )
        .catch(async error => {
          const { runs } = await agent.listSuspendedRuns({ threadId: thread, resourceId: resource });
          const stillPending = runs
            .find(run => run.runId === runId)
            ?.toolCalls.some(call => call.toolCallId === toolCallId);
          if (stillPending) {
            if (row.state === 'suspended')
              await db.execute({
                sql: "UPDATE creator_gateway_receipts SET state='suspended',receipt=?,updated_ms=? WHERE id=? AND state='accepted' AND run_id=?",
                args: [row.receipt, row.updated_ms, operationId, runId],
              });
            await db.execute({
              sql: 'DELETE FROM creator_gateway_approvals WHERE operation_id=? AND tool_call_id=? AND answer_hash=? AND receipt IS NULL',
              args: [operationId, toolCallId, digest],
            });
          }
          throw error;
        });
      applicationLogger.info('creator.operation.resumed', { event: 'creator.operation.resumed', stage: 'approval' });
      watchOutput(operationId, output, () => closeOrphanQuestions(claims, thread, resource));
      const result = { accepted: true, runId, toolCallId };
      await db.execute({
        sql: 'UPDATE creator_gateway_approvals SET receipt=? WHERE operation_id=? AND tool_call_id=?',
        args: [JSON.stringify(result), operationId, toolCallId],
      });
      return Response.json(result);
    }),
    route('expire', 'POST', async ({ claims, thread, resource }) => {
      if (!claims.operationId) return new Response(null, { status: 400 });
      const row = await lookup(claims.operationId, thread, resource);
      if (!row) return new Response(null, { status: 404 });
      if (row.state === 'cancelled') {
        if (row.run_id) await agent.__abortRunAcknowledged(String(row.run_id));
        return new Response(null, { status: 204 });
      }
      if (row.state !== 'suspended' || !row.run_id) return new Response(null, { status: 409 });
      const claimed = await finishOperations({
        sql: "UPDATE creator_gateway_receipts SET state='cancelled',updated_ms=? WHERE id=? AND state='suspended'",
        args: [Date.now(), claims.operationId],
      });
      if (claimed.rows.length !== 1) return new Response(null, { status: 409 });
      meters.delete(claims.operationId);
      await agent.__abortRunAcknowledged(String(row.run_id));
      return new Response(null, { status: 204 });
    }),
    route('seal', 'POST', async ({ claims, thread, resource }) => {
      if (!claims.operationId) return new Response(null, { status: 400 });
      await db.execute({
        sql: "INSERT OR IGNORE INTO creator_gateway_receipts (id,thread,resource,state,boot_id,model,reasoning,request_hash,updated_ms) VALUES (?,?,?,'rejected',?,'','','',?)",
        args: [claims.operationId, thread, resource, bootId, Date.now()],
      });
      const row = await lookup(claims.operationId, thread, resource);
      return row?.state === 'rejected' ? new Response(null, { status: 204 }) : new Response(null, { status: 409 });
    }),
    route('send', 'POST', async ({ request, claims, thread, resource }) => {
      const { operationId, tokenBudget } = claims;
      const parsed = messageSchema.safeParse(await request.json());
      if (
        !operationId ||
        !tokenBudget ||
        !parsed.success ||
        parsed.data.threadId !== thread ||
        parsed.data.resourceId !== resource
      )
        return Response.json({ error: 'Invalid conversation request' }, { status: 400 });
      const existingResponse = (row: Awaited<ReturnType<typeof lookup>>) => {
        if (row?.state === 'rejected') return Response.json({ error: 'Operation rejected' }, { status: 409 });
        if (row && row.request_hash !== claims.sha256)
          return Response.json({ error: 'Operation conflict' }, { status: 503 });
        if (row?.receipt) return Response.json(operationReceipt(row.receipt).receipt);
        return Response.json({ error: 'Operation pending' }, { status: 503 });
      };
      const clockStart = Date.now();
      const existing = await lookup(operationId, thread, resource);
      const { message, ifIdle, attachment, attachments, expectedRunId, steerId } = parsed.data;
      const ids = [...(attachment ? [attachment] : []), ...(attachments ?? [])];
      const model = ifIdle.streamOptions.model;
      const reasoningLevel = ifIdle.streamOptions.providerOptions.altflow.reasoningLevel;
      const lookupSteer = async (id: string) =>
        (
          await db.execute({
            sql: 'SELECT request_hash,receipt FROM creator_gateway_steers WHERE operation_id=? AND id=?',
            args: [operationId, id],
          })
        ).rows[0];
      const steerResponse = (row: Awaited<ReturnType<typeof lookupSteer>>) => {
        if (row?.request_hash !== claims.sha256) return Response.json({ error: 'Steer conflict' }, { status: 409 });
        if (!row?.receipt) return Response.json({ error: 'Steer outcome pending' }, { status: 503 });
        const receipt = JSON.parse(String(row.receipt));
        return Response.json(receipt, { status: receipt.accepted ? 200 : 409 });
      };
      if (steerId && expectedRunId) {
        if (existing?.run_id !== expectedRunId)
          return Response.json({ error: 'No matching creator run' }, { status: 409 });
        const prior = await lookupSteer(steerId);
        if (prior) return steerResponse(prior);
        if (existing.state === 'suspended')
          return Response.json({ error: 'Creator run awaiting user' }, { status: 409 });
        if (existing.state !== 'accepted') return Response.json({ error: 'Creator run ended' }, { status: 409 });
      } else {
        if (existing) return existingResponse(existing);
        const saved = await db.execute({
          sql: "INSERT OR IGNORE INTO creator_gateway_receipts (id,thread,resource,state,boot_id,model,reasoning,request_hash,updated_ms) VALUES (?,?,?,'dispatching',?,?,?,?,?)",
          args: [operationId, thread, resource, bootId, model, reasoningLevel, claims.sha256, Date.now()],
        });
        if (saved.rowsAffected === 0) return existingResponse(await lookup(operationId, thread, resource));
      }
      const reject = async (status: number, error: string) => {
        if (!steerId) await setState(operationId, 'rejected');
        return Response.json({ error }, { status });
      };
      const parts: Array<
        { type: 'text'; text: string } | { type: 'file'; data: string; mediaType: string; filename: string }
      > = [];
      const displayAttachments: { id: string; name: string }[] = [];
      const context = scopedContext(claims, resource);
      if (message.contents) parts.push({ type: 'text', text: message.contents });
      try {
        if (!steerId) {
          const snapshot = await catalog.catalog();
          if (String(snapshot.config_version) !== ifIdle.streamOptions.providerOptions.altflow.catalogVersion) {
            return reject(422, 'Model catalog version changed');
          }
          const option = snapshot.free_chat_models.find(item => 'altflow/' + item.id === model);
          if (!option || !option.thinking_options.some(option => option.level === reasoningLevel)) {
            return reject(422, 'Unsupported model or reasoning level');
          }
        }
        if (ids.length) {
          const resolved = await resolveAttachments(claims.userId, thread, ids);
          if (!resolved.ok) return reject(resolved.status, resolved.error);
          await files.run({ owner: claims.userId, root: thread }, async () => {
            for (const file of resolved.files) {
              displayAttachments.push({ id: file.id ?? fileId(file.path, String(file.updatedAt)), name: file.name });
              parts.push({ type: 'text', text: '<attachment>\n' + file.path + '\n</attachment>' });
              if (!nativeImageTypes.has(file.mimeType)) continue;
              const data = await files.read(claims.userId, file.path);
              parts.push({
                type: 'file',
                data: data.toString('base64'),
                mediaType: file.mimeType,
                filename: file.name,
              });
            }
          });
        }
        if (!steerId) {
          const memory = await agent.getMemory({ requestContext: context });
          const stored = await memory?.getThreadById({ threadId: thread });
          if (stored?.resourceId === resource && stored.title === '新会话') {
            await memory?.updateThread({ id: thread, title: '' });
          }
        }
      } catch (error) {
        if (!steerId) {
          await db.execute({
            sql: "DELETE FROM creator_gateway_receipts WHERE id=? AND state='dispatching'",
            args: [operationId],
          });
        }
        throw error;
      }
      const scopes = [`resource:${resource}`];
      const signal = createSignal({
        id: steerId ?? operationId,
        type: 'user-message',
        tagName: 'user',
        contents: ids.length ? parts : message.contents,
        metadata: {
          ...Object.fromEntries(
            Object.entries(message.metadata ?? {}).filter(
              ([key, value]) =>
                (key === 'clientMessageId' && typeof value === 'string' && value.length <= 100) ||
                (key === 'creatorLocale' && creatorLocaleSchema.safeParse(value).success),
            ),
          ),
          ...(displayAttachments.length ? { creatorAttachments: displayAttachments } : {}),
        },
      });
      if (steerId && expectedRunId) {
        const claim = await db.execute({
          sql: 'INSERT OR IGNORE INTO creator_gateway_steers (operation_id,id,request_hash) VALUES (?,?,?)',
          args: [operationId, steerId, claims.sha256],
        });
        if (!claim.rowsAffected) return steerResponse(await lookupSteer(steerId));

        const undelivered = async () => {
          let current = await lookup(operationId, thread, resource);
          if (current?.state === 'accepted' && (await awaitingUser(thread, resource, expectedRunId))) {
            await db.execute({
              sql: "UPDATE creator_gateway_receipts SET state='suspended',updated_ms=? WHERE id=? AND state='accepted'",
              args: [Date.now(), operationId],
            });
            current = await lookup(operationId, thread, resource);
          }
          return {
            accepted: false,
            error: current?.state === 'suspended' ? 'Creator run awaiting user' : 'Creator run ended',
          };
        };
        const receipt = await (async () => {
          const current = await lookup(operationId, thread, resource);
          if (current?.state !== 'accepted') return undelivered();
          if (await awaitingUser(thread, resource, expectedRunId)) return undelivered();
          if (agent.getActiveThreadRunId({ resourceId: resource, threadId: thread }) !== expectedRunId)
            return undelivered();
          const admission = await agent.sendSignal(signal, {
            runId: expectedRunId,
            resourceId: resource,
            threadId: thread,
            scopes,
            ifActive: { behavior: 'deliver' },
            ifIdle: { behavior: 'discard' },
          }).accepted;
          return admission.action === 'deliver' && admission.runId === expectedRunId
            ? { accepted: true, runId: expectedRunId, signal: { id: steerId } }
            : undelivered();
        })();
        await db.execute({
          sql: 'UPDATE creator_gateway_steers SET receipt=? WHERE operation_id=? AND id=?',
          args: [JSON.stringify(receipt), operationId, steerId],
        });
        return Response.json(receipt, { status: receipt.accepted ? 200 : 409 });
      }
      const runId = randomUUID();
      const { trace_id } = bindOperation(operationId, runId);
      const admission = await creatorMeterContext
        .run(
          operationMeter(operationId, tokenBudget, claims),
          async () =>
            agent.sendSignal(signal, {
              resourceId: resource,
              threadId: thread,
              scopes,
              ifActive: { behavior: 'discard' },
              ifIdle: {
                streamOptions: {
                  ...ifIdle.streamOptions,
                  runId,
                  tracingOptions: { traceId: trace_id },
                  memory: { thread, resource, options: { generateTitle: false } },
                  requestContext: context,
                  providerOptions: { altflow: { reasoningLevel, creatorMeterRequired: true } },
                },
              },
            }).accepted,
        )
        .catch(async error => {
          const failed = await setState(operationId, 'interrupted', error);
          if (failed.rows.length) markRequestFailure();
          throw error;
        });
      if (admission.action !== 'wake') {
        return reject(409, 'Conversation busy');
      }
      const receipt = { accepted: true, runId: admission.runId, signal: { id: operationId } };
      await db.execute({
        sql: "UPDATE creator_gateway_receipts SET state='accepted',run_id=?,receipt=?,updated_ms=? WHERE id=?",
        args: [
          admission.runId,
          JSON.stringify({ ...receipt, clockStart, logTraceId: trace_id }),
          Date.now(),
          operationId,
        ],
      });
      applicationLogger.info('creator.operation.started', { event: 'creator.operation.started' });
      if ((!isGreetingOnly(message.contents) || ids.length) && !pendingTitles.has(thread)) {
        creatorMeterContext.run(operationMeter(operationId, tokenBudget, claims), () => {
          const work = generateConversationTitle(
            agent,
            context,
            thread,
            resource,
            [message.contents, ...displayAttachments.map(file => file.name)].filter(Boolean).join('\n'),
          )
            .catch(error =>
              applicationLogger.warn('creator.title.retry', {
                event: 'creator.title.retry',
                error,
                error_code: 'TITLE_GENERATION_FAILED',
                outcome: 'retry',
              }),
            )
            .finally(() => pendingTitles.delete(thread));
          pendingTitles.set(thread, work);
          trackCreatorBackground(work);
        });
      }
      watchOutput(operationId, admission.output, () => closeOrphanQuestions(claims, thread, resource));
      return Response.json(receipt);
    }),
  ];
}

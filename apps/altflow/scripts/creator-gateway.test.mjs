import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { Agent } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { MASTRA_RESOURCE_ID_KEY } from '@mastra/core/request-context';
import { MastraServer } from '@mastra/hono';
import { Hono } from 'hono';
import { CreatorMemory } from '../src/mastra/agents/creator-memory.ts';
import { creatorOutputLanguage } from '../src/mastra/agents/creator-output-language.ts';
import { internalReferencePolicy } from '../src/mastra/agents/internal-reference-policy.ts';
import { protectConversationResponses } from '../src/mastra/agents/reference-visibility.ts';
import { scriptReviewProcessor } from '../src/mastra/agents/script-review.ts';
import { createAltFlowAuth } from '../src/mastra/altflow-auth.ts';
import { requestLogging } from '../src/mastra/application-log.ts';
import { CREATOR_MEMORY_OPTIONS } from '../src/mastra/context-memory.ts';
import { creatorAllowance } from '../src/mastra/creator-meter.ts';
import { ModelHubGateway } from '../src/mastra/modelhub-gateway.ts';
import { creatorGatewayRoutes, creatorOperationCancellation } from '../src/mastra/routes/creator-gateway.ts';
import { ConversationFiles } from '../src/mastra/services/conversation-files.ts';
import { turnFileChangesProcessor } from '../src/mastra/services/turn-file-changes.ts';
import { createSqlClient } from '../src/mastra/sql-client.ts';
import { createAgentTree } from '../src/mastra/subagents/agents.ts';
import { createCreatorQuestionTool } from '../src/mastra/tools/creator-question.ts';
import {
  createDeliverInteractiveScriptTool,
  interactiveScriptFormat,
} from '../src/mastra/tools/deliver-interactive-script.ts';
import { createSaveProjectDocumentTool } from '../src/mastra/tools/save-project-document.ts';
import { creatorBillingFixture } from './creator-billing-fixture.mjs';
import { modelHubFixture } from './modelhub-fixture.mjs';
import { setup } from './storage-fixture.mjs';
import { fixture, context } from './tool-fixture.mjs';

const secret = 'test-only-creator-gateway-secret';
const account = 'alice';
const resourceId = 'altflow-creator:' + account;
const prefix = 'altflow-creator-v1.';

async function until(check) {
  const deadline = Date.now() + 8000;
  for (;;) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < deadline, 'timed out waiting for Agent');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

test('signed creator admission, native thread delivery and billed model usage share one thread', async t => {
  const { billing } = await creatorBillingFixture(t);
  const f = await fixture(t);
  const hub = await modelHubFixture();
  t.after(hub.close);
  const finishReply = Promise.withResolvers();
  const firstFragment = '门廊里落着一把雨伞，';
  const nextFragment = '她沿着走廊往前走看见窗外最后一束光落在对面空房的屋顶';
  const finalFragment = '远处的钟声穿过雨幕她回头确认同行的人都已经走过长桥';
  hub.state.replyParts = [firstFragment, nextFragment + finalFragment];
  hub.state.beforeReplyFinish = body => (body.tools?.length ? finishReply.promise : undefined);
  const fileStore = await setup(t, 4096);
  const { store } = fileStore;
  const files = new ConversationFiles(store, f.storage);
  const catalog = new ModelHubGateway({ apiKey: 'fixture', baseURL: hub.baseURL });
  hub.state.catalog.free_chat_models.push({
    id: 'qwen3.8-flash',
    display_name: 'Qwen3.8 Flash',
    sort_order: 3,
    default_thinking_level: 'low',
    thinking_options: [
      {
        level: 'low',
        target: 'internal-flash-route',
        supports_thinking_level: true,
        supports_thinking_budget: false,
        billing_tier: 'FAST',
      },
    ],
  });
  hub.state.info.data.push({ model_name: 'internal-flash-route', model_info: { max_input_tokens: 983616 } });
  hub.state.catalog.free_chat_models.push({
    id: 'deepseek-v4.1-flash',
    display_name: 'DeepSeek V4.1 Flash',
    sort_order: 4,
    default_thinking_level: 'off',
    thinking_options: [
      {
        level: 'off',
        target: 'internal-deepseek-route',
        supports_thinking_level: false,
        supports_thinking_budget: false,
        billing_tier: 'FAST',
      },
    ],
  });
  const memory = new CreatorMemory({
    storage: f.storage,
    options: {
      ...CREATOR_MEMORY_OPTIONS,
      semanticRecall: false,
      generateTitle: { model: () => catalog.resolveTitleModel('qwen3.8-max'), emitEvent: true },
    },
  });
  const tree = createAgentTree({
    store: f.treeStore,
    memory: f.memoryStore,
    childMemory: f.memory,
    model: 'altflow/qwen3.8-max',
    tools: { ...f.bundle.tools, save_project_document: createSaveProjectDocumentTool(files) },
    childConfig: {
      inputProcessors: [
        turnFileChangesProcessor(),
        files.processor((context, thread) => tree.runtime.actor(context, thread)),
      ],
    },
    teamEnabled: async () => false,
    getMastra: () => mastra,
    getRootAgent: () => agent,
  });
  t.after(() => tree.runtime.close());
  let failMemory = false;
  const agent = new Agent({
    id: 'creator-agent',
    name: 'Creator',
    instructions: 'Write a short response.\n' + internalReferencePolicy,
    model: await catalog.resolveLanguageModel({ modelId: 'qwen3.8-max' }),
    memory,
    tools: {
      ...tree.tools,
      ask_user: createCreatorQuestionTool(files),
      deliver_interactive_script: createDeliverInteractiveScriptTool(files),
      save_project_document: createSaveProjectDocumentTool(files),
    },
    inputProcessors: [
      {
        id: 'failing-memory-step',
        processInputStep: ({ abort }) => {
          if (failMemory) abort('Encountered error during memory observation: Creator billing service unavailable');
        },
      },
      creatorOutputLanguage,
      scriptReviewProcessor(catalog),
      tree.processor,
      turnFileChangesProcessor(),
      files.processor(async (_context, root) => ({ owner: account, root })),
    ],
  });
  const accounts = createAltFlowAuth({
    backendUrl: 'http://127.0.0.1:1',
    origins: [],
    secureCookies: false,
    creatorGatewaySecret: secret,
  });
  const db = createSqlClient({ url: `file:${f.dir}/creator.db` });
  t.after(() => db.close());
  const routes = await creatorGatewayRoutes({
    billing,
    accounts,
    agent,
    db,
    storage: f.storage,
    catalog,
    files,
    subagents: tree.runtime,
  });
  const app = new Hono();
  const mastra = new Mastra({
    agents: { 'creator-agent': agent },
    storage: f.storage,
    gateways: { altflow: catalog },
    server: {
      auth: accounts.auth,
      apiRoutes: routes,
      middleware: [requestLogging, creatorOperationCancellation(accounts, db), protectConversationResponses],
    },
  });
  await new MastraServer({ mastra, app, prefix: '/api', customApiRoutes: routes }).init();
  const conversationId = 'fc_' + randomUUID();
  const threadId = 'free:' + conversationId;
  const other = 'fc_' + randomUUID();
  const operationId = randomUUID();
  const request = (
    path,
    {
      method = 'GET',
      body,
      operation,
      conversation = conversationId,
      user = account,
      signed = true,
      signal,
      projectId = 'project-a',
    } = {},
  ) => {
    const target = path.startsWith('/creator-gateway/') ? path : '/api' + path;
    const binary = Buffer.isBuffer(body) || typeof body === 'string';
    const raw = binary ? body : body && JSON.stringify(body);
    const claims = {
      aud: 'altflow-creator-v1',
      userId: user,
      username: user,
      role: 'user',
      projectId,
      conversationId: conversation,
      method,
      target,
      sha256: createHash('sha256')
        .update(raw ?? '')
        .digest('hex'),
      exp: Math.floor(Date.now() / 1000) + 30,
      nonce: randomUUID(),
      ...(operation ? { operationId: operation, tokenBudget: 1048576 } : {}),
    };
    const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const signature = createHmac('sha256', secret)
      .update(prefix + payload)
      .digest('base64url');
    return app.request(target, {
      method,
      body: raw,
      signal,
      headers: {
        ...(binary
          ? { 'content-type': 'application/octet-stream' }
          : body
            ? { 'content-type': 'application/json' }
            : {}),
        ...(signed ? { authorization: 'Bearer ' + prefix + payload + '.' + signature } : {}),
      },
    });
  };
  const assertStatus = async (response, status) =>
    assert.equal(response.status, status, response.status === status ? undefined : await response.clone().text());
  await assertStatus(await request('/creator-gateway/catalog', { signed: false }), 401);
  // A different worker owns this receipt; local absence is not evidence of failure.
  const foreignOperation = randomUUID();
  const foreignRun = randomUUID();
  await db.execute({
    sql: "INSERT INTO creator_gateway_receipts VALUES (?,?,?,'accepted',?,'{}','another-worker','m','off','h',?)",
    args: [foreignOperation, threadId, resourceId, foreignRun, Date.now() - 60_000],
  });
  assert.equal(
    (await (await request('/creator-gateway/operation', { operation: foreignOperation })).json()).state,
    'accepted',
  );
  const remoteWorkflows = await f.storage.getStore('workflows');
  const remoteSnapshot = status => ({
    runId: foreignRun,
    status,
    value: {},
    context: {},
    activePaths: [],
    serializedStepGraph: [],
    waitingPaths: {},
    suspendedPaths: {},
  });
  await remoteWorkflows.persistWorkflowSnapshot({
    workflowName: 'agentic-loop',
    runId: foreignRun,
    snapshot: remoteSnapshot('running'),
  });
  assert.equal(
    (await (await request('/creator-gateway/operation', { operation: foreignOperation })).json()).state,
    'accepted',
  );
  await remoteWorkflows.persistWorkflowSnapshot({
    workflowName: 'agentic-loop',
    runId: foreignRun,
    snapshot: remoteSnapshot('success'),
  });
  assert.equal(
    (await (await request('/creator-gateway/operation', { operation: foreignOperation })).json()).state,
    'completed',
  );

  const productCatalog = await request('/creator-gateway/catalog');
  await assertStatus(productCatalog, 200);
  const { defaultModelId, models } = await productCatalog.json();
  assert.equal(defaultModelId, 'altflow/deepseek-v4.1-flash');
  assert.deepEqual(
    models.map(model => model.id),
    ['altflow/deepseek-v4-pro', 'altflow/qwen3.8-max', 'altflow/qwen3.8-flash', 'altflow/deepseek-v4.1-flash'],
  );
  await assertStatus(await request('/creator-gateway/thread', { method: 'POST' }), 200);
  const idleOperation = randomUUID();
  await db.execute({
    sql: "INSERT INTO creator_gateway_receipts VALUES (?,?,?,'suspended',NULL,'{}','another-worker','m','off','h',?)",
    args: [idleOperation, threadId, resourceId, Date.now()],
  });
  const pollStarted = performance.now();
  const idle = await request('/creator-gateway/operation', { operation: idleOperation });
  await assertStatus(idle, 200);
  assert.equal((await idle.json()).state, 'suspended');
  assert.ok(performance.now() - pollStarted < 2000, 'status polling must finish within the Go reconciliation deadline');
  await until(
    async () =>
      (await (await request('/creator-gateway/operation', { operation: idleOperation })).json()).state === 'cancelled',
  );
  await assertStatus(await request('/creator-gateway/thread', { method: 'POST', conversation: other }), 200);
  await assertStatus(await request('/creator-gateway/thread', { method: 'POST', user: 'bob' }), 404);
  const taskStore = await f.storage.getStore('threadState');
  const completedTasks = [{ id: 'verified', content: '核对保存正文', activeForm: '核对保存正文', status: 'completed' }];
  await taskStore.setState({ threadId, type: 'task', value: completedTasks });
  assert.deepEqual((await (await request('/creator-gateway/subagents')).json()).tasks, completedTasks);
  assert.deepEqual((await (await request('/creator-gateway/subagents', { conversation: other })).json()).tasks, []);
  await memory.updateWorkingMemory({ threadId, resourceId, workingMemory: 'Only A working memory marker' });
  const native = '/agents/creator-agent/threads/subscribe';
  const subscribe = new AbortController();
  t.after(() => subscribe.abort());
  const stream = await request(native, {
    method: 'POST',
    body: { threadId, resourceId, withInitialHistory: true, withRunStatus: true },
    signal: subscribe.signal,
  });
  assert.equal(stream.status, 200, stream.ok ? undefined : await stream.text());
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  const reader = stream.body.getReader();
  let streamed = '';
  const live = (async () => {
    for (;;) {
      const next = await reader.read();
      if (next.done) return;
      streamed += new TextDecoder().decode(next.value);
      if (streamed.includes('都已经走过长桥')) return;
    }
  })();
  live.catch(() => {});
  const body = {
    threadId,
    resourceId,
    message: { contents: 'Unique current conversation prompt', metadata: { creatorLocale: 'en' } },
    ifIdle: {
      streamOptions: {
        model: 'altflow/qwen3.8-max',
        providerOptions: { altflow: { reasoningLevel: 'high', catalogVersion: '1' } },
      },
    },
  };
  const send = () => request('/creator-gateway/send', { method: 'POST', body, operation: operationId });
  const receipt = await (async () => {
    try {
      const accepted = await send();
      await assertStatus(accepted, 200);
      assert.match(accepted.headers.get('x-request-id'), /^[a-f0-9-]{36}$/);
      const result = await accepted.json();
      assert.ok(result.runId);
      assert.equal(result.logTraceId, undefined);
      const saved = await db.execute({
        sql: 'SELECT receipt FROM creator_gateway_receipts WHERE id=?',
        args: [operationId],
      });
      assert.match(JSON.parse(saved.rows[0].receipt).logTraceId, /^[a-f0-9]{32}$/);
      await until(() => streamed.includes(firstFragment));
      await until(() => streamed.includes('她沿着走廊往前走'));
      assert.ok(!streamed.includes('都已经走过长桥'));
      const early = await until(async () => {
        const snapshot = await (await request('/creator-gateway/subagents')).json();
        return snapshot.title && snapshot;
      });
      assert.equal(early.title, hub.state.replyParts.join(''));
      assert.equal(early.execution.state, 'accepted');
      const runtimeTitle = await (await request('/creator-gateway/thread', { method: 'POST' })).json();
      assert.equal(runtimeTitle.title, early.title);

      await assertStatus(
        await request('/creator-gateway/branch', {
          method: 'POST',
          body: { destination: 'fc_' + randomUUID(), throughMessageId: '' },
        }),
        409,
      );
      return result;
    } finally {
      finishReply.resolve();
    }
  })();
  assert.deepEqual(await (await send()).json(), receipt);
  const settled = await until(async () => {
    const data = await (await request('/creator-gateway/operation', { operation: operationId })).json();
    return ['completed', 'interrupted'].includes(data.state) ? data : undefined;
  });
  assert.equal(settled.state, 'completed');
  const readProgress = async (conversation = conversationId) =>
    (await request('/creator-gateway/subagents', { conversation })).json();
  const progress = await readProgress();
  assert.equal(progress.execution, null);
  assert.equal(progress.lastExecution?.signalId, operationId);
  assert.equal(progress.lastExecution.runId, receipt.runId);
  assert.equal(progress.lastExecution.state, 'completed');
  assert.ok(progress.lastExecution.elapsedMs > 0);
  assert.deepEqual((await readProgress()).lastExecution, progress.lastExecution);
  assert.equal((await readProgress(other)).lastExecution, undefined);
  const titled = await until(async () => {
    const current = await (await request('/creator-gateway/operation', { operation: operationId })).json();
    return current.title && current;
  });
  assert.equal(titled.title, hub.state.replyParts.join(''));
  const isTitleRequest = request => JSON.stringify(request.body.messages).includes('you will generate a short title');
  const titleRequests = () => hub.state.requests.filter(isTitleRequest);
  const isTaskRequest = request => request.body.messages[0]?.content?.includes('[altflow-creative-task]');
  const chatRequests = () => hub.state.requests.filter(request => !isTitleRequest(request) && !isTaskRequest(request));
  assert.equal(titleRequests().length, 1);
  assert.match(JSON.stringify(titleRequests()[0].body.messages), /Unique current conversation prompt/);
  assert.equal(settled.usages.length, 3);
  assert.equal(settled.usages[0].promptTokens, 1);
  const usage = (await readProgress()).usageRecords.find(item => item.signalId === operationId);
  assert.equal(usage.partial, false);
  assert.equal(
    usage.models.reduce((sum, item) => sum + item.input + item.output, 0),
    settled.usages.reduce((sum, item) => sum + item.promptTokens + item.completionTokens, 0),
  );
  assert.equal(
    (await readProgress(other)).usageRecords.some(item => item.signalId === operationId),
    false,
  );
  assert.equal(chatRequests().length, 1);
  assert.match(JSON.stringify(chatRequests()[0].body.messages), /Output language: English/);
  assert.match(
    JSON.stringify(chatRequests()[0].body.messages),
    /Translate common genres, categories and industry terms/,
  );
  assert.match(JSON.stringify(chatRequests()[0].body.messages), /without Chinese parenthetical translations/);
  assert.match(JSON.stringify(chatRequests()[0].body.messages), /Only A working memory marker/);
  assert.equal(chatRequests()[0].body.modelhub_reasoning_effort, 'high');
  await until(() => streamed.includes('都已经走过长桥'));
  await reader.cancel();
  await live;
  const history = await request('/memory/threads/' + threadId + '/messages?agentId=creator-agent');
  await assertStatus(history, 200);
  const durableHistory = (await history.json()).messages;
  const userMessage = durableHistory.find(message =>
    JSON.stringify(message).includes('Unique current conversation prompt'),
  );
  assert.equal(userMessage.id, receipt.signal.id);
  const branch = 'fc_' + randomUUID();
  const branchInput = { destination: branch, throughMessageId: userMessage.id };
  await assertStatus(
    await request('/creator-gateway/branch', { method: 'POST', body: branchInput, conversation: other }),
    404,
  );
  const branchResponse = await request('/creator-gateway/branch', { method: 'POST', body: branchInput });
  await assertStatus(branchResponse, 200);
  assert.deepEqual(
    await (await request('/creator-gateway/branch', { method: 'POST', body: branchInput })).json(),
    await branchResponse.json(),
  );
  const forked = await request('/memory/threads/free:' + branch + '/messages?agentId=creator-agent', {
    conversation: branch,
  });
  await assertStatus(forked, 200);
  const forkedMessages = (await forked.json()).messages;
  assert.equal(
    forkedMessages.filter(message => JSON.stringify(message).includes('Unique current conversation prompt')).length,
    1,
  );
  assert.ok(forkedMessages.every(message => message.role !== 'assistant'));
  const foreign = await request('/memory/threads/' + threadId + '/messages?agentId=creator-agent', {
    conversation: other,
  });
  assert.ok([401, 403, 404].includes(foreign.status));
  const sameOwnerOther = await request('/memory/threads/free:' + other + '/messages?agentId=creator-agent', {
    conversation: other,
  });
  await assertStatus(sameOwnerOther, 200);
  assert.doesNotMatch(await sameOwnerOther.text(), /Unique current conversation prompt/);

  const sealed = randomUUID();
  await assertStatus(await request('/creator-gateway/seal', { method: 'POST', operation: sealed }), 204);
  await assertStatus(await request('/creator-gateway/send', { method: 'POST', body, operation: sealed }), 409);
  const rejected = randomUUID();
  const staleSelection = structuredClone(body);
  staleSelection.ifIdle.streamOptions.providerOptions.altflow.catalogVersion = '0';
  await assertStatus(
    await request('/creator-gateway/send', { method: 'POST', body: staleSelection, operation: rejected }),
    422,
  );
  const rejection = await request('/creator-gateway/operation', { operation: rejected });
  assert.deepEqual(await rejection.json(), {
    state: 'rejected',
    requiredTokenAllowance: 0,
    receipt: null,
    usages: [],
  });
  await assertStatus(await request('/creator-gateway/send', { method: 'POST', body, operation: rejected }), 409);
  assert.equal(chatRequests().length, 1);
  assert.match(JSON.stringify(chatRequests()[0].body.messages), /Output language: English/);

  hub.state.nextToolCall = body =>
    body.messages.some(message => message.role === 'user' && String(message.content).includes('Pending only here')) &&
    !body.messages.some(message => message.role === 'tool')
      ? {
          name: 'ask_user',
          args: { question: 'Secret choice for A', options: [{ label: 'First' }, { label: 'Second' }] },
        }
      : undefined;
  const pause = randomUUID();
  const paused = await request('/creator-gateway/send', {
    method: 'POST',
    operation: pause,
    body: {
      ...body,
      message: { contents: 'Pending only here' },
      ifIdle: {
        streamOptions: {
          model: 'altflow/qwen3.8-flash',
          providerOptions: { altflow: { reasoningLevel: 'low', catalogVersion: '1' } },
        },
      },
    },
  });
  await assertStatus(paused, 200);
  const { runId } = await paused.json();
  const tool = await until(
    async () =>
      (await agent.listSuspendedRuns({ threadId, resourceId })).runs.find(run => run.runId === runId)?.toolCalls[0],
  );
  assert.equal(tool.suspendPayload.question, 'Secret choice for A');
  await until(
    async () =>
      (await (await request('/creator-gateway/operation', { operation: pause })).json()).state === 'suspended',
  );
  const steerAtQuestion = await request('/creator-gateway/send', {
    method: 'POST',
    operation: pause,
    body: { ...body, expectedRunId: runId, steerId: randomUUID(), message: { contents: 'Skip the question' } },
  });
  await assertStatus(steerAtQuestion, 409);
  assert.deepEqual(await steerAtQuestion.json(), { error: 'Creator run awaiting user' });
  const renewal = { allowed: 2097152 };
  await assertStatus(
    await request('/creator-gateway/allowance', { method: 'POST', body: renewal, operation: pause, signed: false }),
    401,
  );
  await assertStatus(
    await request('/creator-gateway/allowance', { method: 'POST', body: renewal, operation: pause, user: 'bob' }),
    409,
  );
  await assertStatus(
    await request('/creator-gateway/allowance', {
      method: 'POST',
      body: renewal,
      operation: pause,
      conversation: other,
    }),
    409,
  );
  await assertStatus(
    await request('/creator-gateway/allowance', { method: 'POST', body: renewal, operation: pause }),
    204,
  );
  assert.equal(Number((await creatorAllowance(db, pause)).allowed), 2097152);

  const secondary = randomUUID();
  const distinct = await request('/creator-gateway/send', {
    method: 'POST',
    operation: secondary,
    conversation: other,
    body: { ...body, threadId: 'free:' + other, message: { contents: 'Independent conversation' } },
  });
  await assertStatus(distinct, 200);
  await until(
    async () =>
      (await (await request('/creator-gateway/operation', { operation: secondary, conversation: other })).json())
        .state === 'completed',
  );
  const secondPrompt = hub.state.requests.at(-1).body.messages;
  assert.doesNotMatch(
    JSON.stringify(secondPrompt),
    /Secret choice for A|Pending only here|Only A working memory marker/,
  );
  const approval = {
    threadId,
    resourceId,
    approved: true,
    toolCallId: tool.toolCallId,
    resumeData: 'Use a different ending.',
    locale: 'zh',
  };
  await assertStatus(
    await request('/creator-gateway/approval', {
      method: 'POST',
      operation: pause,
      conversation: other,
      body: { ...approval, threadId: 'free:' + other },
    }),
    409,
  );
  const decide = () => request('/creator-gateway/approval', { method: 'POST', operation: pause, body: approval });
  await assertStatus(await decide(), 200);
  await until(() => chatRequests().length === 4);
  const afterApproval = await until(async () => {
    const data = await (await request('/creator-gateway/operation', { operation: pause })).json();
    return data.state === 'completed' ? data : undefined;
  });
  await assertStatus(await decide(), 200);
  assert.deepEqual(
    afterApproval.usages.map(call => call.modelId),
    ['altflow/qwen3.8-flash', 'altflow/qwen3.8-flash', 'altflow/qwen3.8-flash', 'altflow/qwen3.8-flash'],
  );
  assert.equal(hub.state.requests.at(-1).body.modelhub_reasoning_effort, 'low');
  assert.match(JSON.stringify(hub.state.requests.at(-1).body.messages), /User answered: Use a different ending/);
  assert.match(JSON.stringify(hub.state.requests.at(-1).body.messages), /Output language: Simplified Chinese/);

  const upload = await request('/creator-gateway/file?id=' + randomUUID() + '&name=notes.txt', {
    method: 'POST',
    body: 'Private notes',
  });
  await assertStatus(upload, 200);
  const { id } = await upload.json();
  await assertStatus(await request('/creator-gateway/file/update?id=' + id, { method: 'POST', body: 'replace' }), 415);
  assert.equal(await (await request('/creator-gateway/file?id=' + id)).text(), 'Private notes');
  await assertStatus(await request('/creator-gateway/file?id=' + id, { conversation: other }), 404);

  const docxBytes = await readFile(new URL('./fixtures/office/body.docx', import.meta.url));
  const docxUpload = await request(
    '/creator-gateway/file?id=' + randomUUID() + '&name=' + encodeURIComponent('中文 小说.docx'),
    { method: 'POST', body: docxBytes },
  );
  await assertStatus(docxUpload, 200);
  const docxId = (await docxUpload.json()).id;
  const documentPreview = await request('/creator-gateway/file/preview?id=' + docxId);
  await assertStatus(documentPreview, 200);
  const documentText = (await documentPreview.json()).text;
  assert.match(documentText, /Office/);
  assert.match(documentText, /松树边的蓝色风筝/);
  assert.deepEqual(Buffer.from(await (await request('/creator-gateway/file?id=' + docxId)).arrayBuffer()), docxBytes);
  await assertStatus(await request('/creator-gateway/file/preview?id=' + docxId, { conversation: other }), 404);
  await assertStatus(await request('/creator-gateway/file/preview?id=invalid'), 400);
  await assertStatus(await request('/creator-gateway/file/preview?id=' + 'f'.repeat(64)), 404);

  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a19sAAAAASUVORK5CYII=';
  const imageUploadId = randomUUID();
  const image = await request('/creator-gateway/file?id=' + imageUploadId + '&name=reference.png', {
    method: 'POST',
    body: Buffer.from(png, 'base64'),
  });
  await assertStatus(image, 200);
  const imageId = (await image.json()).id;
  const listed = await (await request('/creator-gateway/files')).json();
  assert.ok(
    listed.some(
      file =>
        file.id === imageId &&
        file.uploadId === imageUploadId &&
        file.name === 'reference.png' &&
        Number.isFinite(file.updatedAt) &&
        file.path === '/uploads/' + imageUploadId + '/reference.png',
    ),
  );
  assert.deepEqual(await (await request('/creator-gateway/file/structure?id=' + imageId)).json(), {
    graph: null,
    reason: 'not-text',
  });
  await assertStatus(await request('/creator-gateway/file/structure'), 400);
  await assertStatus(await request('/creator-gateway/file/structure?id=' + 'a'.repeat(64)), 404);
  const otherFiles = await (await request('/creator-gateway/files', { conversation: other })).json();
  assert.ok(!otherFiles.some(file => file.uploadId === imageUploadId));
  const preview = await request('/creator-gateway/file?id=' + imageId);
  await assertStatus(preview, 200);
  assert.equal(Buffer.from(await preview.arrayBuffer()).toString('base64'), png);
  const withAttachments = { ...body, message: { contents: '' }, attachments: [id, imageId] };
  await assertStatus(
    await request('/creator-gateway/send', {
      method: 'POST',
      operation: randomUUID(),
      conversation: other,
      body: { ...withAttachments, threadId: 'free:' + other },
    }),
    404,
  );
  const attachmentTurn = randomUUID();
  await assertStatus(
    await request('/creator-gateway/send', { method: 'POST', operation: attachmentTurn, body: withAttachments }),
    200,
  );
  const attached = await until(async () => {
    const data = await (await request('/creator-gateway/operation', { operation: attachmentTurn })).json();
    return ['completed', 'interrupted'].includes(data.state) ? data : undefined;
  });
  const oversized = await request('/creator-gateway/file?id=' + randomUUID() + '&name=large.txt', {
    method: 'POST',
    body: 'x'.repeat(4096),
  });
  await assertStatus(oversized.clone(), 413);
  assert.equal((await oversized.json()).code, 'STORAGE_QUOTA_EXCEEDED');
  const storedHistory = await (await request('/memory/threads/' + threadId + '/messages?agentId=creator-agent')).json();
  assert.ok(
    storedHistory.messages.some(message => {
      const files = message.content.metadata?.signal?.metadata?.creatorAttachments;
      return files?.some(file => file.id === id && file.name === 'notes.txt');
    }),
  );
  assert.equal(attached.state, 'completed');
  await t.test(
    'new project conversations open sent references but not private uploads or generated files',
    async () => {
      const conversation = 'fc_' + randomUUID();
      const scope = { conversation };
      await assertStatus(await request('/creator-gateway/thread', { ...scope, method: 'POST' }), 200);
      const references = await (await request('/creator-gateway/files', scope)).json();
      assert.deepEqual(references.map(file => file.name).sort(), ['notes.txt', 'reference.png']);
      const notes = references.find(file => file.name === 'notes.txt');
      assert.equal(notes.category, 'references');
      assert.equal(await (await request('/creator-gateway/file?id=' + notes.id, scope)).text(), 'Private notes');
      assert.equal(
        (
          await files.run({ owner: account, root: 'free:' + conversation }, () => files.read(account, notes.path))
        ).toString(),
        'Private notes',
      );
      await assertStatus(await request('/creator-gateway/file?id=' + docxId, scope), 404);
      assert.match(notes.path, /^\/uploads\//);
      await assertStatus(
        await request('/creator-gateway/thread', { ...scope, method: 'POST', projectId: 'project-b' }),
        404,
      );
      await assertStatus(await request('/creator-gateway/thread', { conversation: other, method: 'POST' }), 200);
      assert.equal(
        await (await request('/creator-gateway/file?id=' + id, { conversation: other })).text(),
        'Private notes',
      );
      await assertStatus(await request('/creator-gateway/thread', { conversation: branch, method: 'POST' }), 200);
      await assertStatus(await request('/creator-gateway/file?id=' + id, { conversation: branch }), 404);
      const separate = { conversation: 'fc_' + randomUUID(), projectId: 'project-b' };
      await assertStatus(await request('/creator-gateway/thread', { ...separate, method: 'POST' }), 200);
      assert.deepEqual(await (await request('/creator-gateway/files', separate)).json(), []);
      await assertStatus(await request('/creator-gateway/file?id=' + notes.id, separate), 404);
    },
  );
  const attachedParts = hub.state.requests
    .at(-1)
    .body.messages.filter(item => item.role === 'user')
    .at(-1).content;
  assert.ok(attachedParts.some(part => part.type === 'text' && part.text.includes('/notes.txt')));
  assert.ok(
    attachedParts.some(part => part.type === 'image_url' && part.image_url.url === 'data:image/png;base64,' + png),
  );

  // ask_user answers may carry uploaded files; every case here shares the idle thread above.
  store.quota = 64 * 1024 * 1024;
  const upload2 = async (name, bytes) => {
    const response = await request('/creator-gateway/file?id=' + randomUUID() + '&name=' + name, {
      method: 'POST',
      body: bytes,
    });
    await assertStatus(response, 200);
    return (await response.json()).id;
  };
  const askQuestion = async (label, selectionMode) => {
    const toolCallId = 'ask-' + randomUUID();
    hub.state.nextToolCall = request_ => {
      const last = request_.messages.at(-1);
      return last?.role === 'user' && typeof last.content === 'string' && last.content.includes(label)
        ? {
            id: toolCallId,
            name: 'ask_user',
            args: {
              question: 'Question ' + label,
              options: [{ label: 'First' }, { label: 'Second' }],
              ...(selectionMode && { selectionMode }),
            },
          }
        : undefined;
    };
    const operation = randomUUID();
    const started = await request('/creator-gateway/send', {
      method: 'POST',
      operation,
      body: { ...body, message: { contents: label } },
    });
    await assertStatus(started, 200);
    const { runId } = await started.json();
    const pending = await until(
      async () =>
        (await agent.listSuspendedRuns({ threadId, resourceId })).runs.find(run => run.runId === runId)?.toolCalls[0],
    );
    await until(
      async () => (await (await request('/creator-gateway/operation', { operation })).json()).state === 'suspended',
    );
    return {
      operation,
      toolCallId,
      answer: resumeData =>
        request('/creator-gateway/approval', {
          method: 'POST',
          operation,
          body: { threadId, resourceId, approved: true, toolCallId: pending.toolCallId, resumeData, locale: 'zh' },
        }),
      completed: () =>
        until(async () => {
          const data = await (await request('/creator-gateway/operation', { operation })).json();
          return data.state === 'completed' ? data : undefined;
        }),
    };
  };
  const answerDoc = await upload2('only-in-answer.txt', 'Answer-only notes');
  const answerImage = await upload2('answer.png', Buffer.from(png, 'base64'));
  const bigImages = [
    await upload2('big-one.png', Buffer.alloc(6 * 1024 * 1024, 1)),
    await upload2('big-two.png', Buffer.alloc(6 * 1024 * 1024, 2)),
  ];

  const plain = await askQuestion('Plain string answer');
  await t.test('copies a conversation waiting for an answer without inheriting or consuming its question', async () => {
    const sourceFile = await files.run({ owner: account, root: threadId }, async () => {
      const saved = await files.saveProjectDocument(account, '/projects/雨夜/新稿.md', Buffer.from('原稿正文'));
      assert.equal(saved.name, '00-新稿.md');
      await files.setPurpose(account, saved.path, 'script');
      return saved;
    });
    for (let iteration = 0; iteration < 20; iteration++) {
      const target = 'fc_' + randomUUID();
      const responses = await Promise.all(
        [0, 1].map(() =>
          request('/creator-gateway/branch', {
            method: 'POST',
            body: { destination: target, throughMessageId: '' },
          }),
        ),
      );
      assert.ok(responses.every(response => [200, 409].includes(response.status)));
      assert.ok(responses.some(response => response.status === 200));
      const inherited = await (await request('/creator-gateway/files', { conversation: target })).json();
      assert.ok(inherited.some(file => file.path === sourceFile.path && file.purpose === 'script'));
    }
    const destination = 'fc_' + randomUUID();
    const branchInput = { destination, throughMessageId: '' };
    await memory.createThread({
      threadId: 'free:' + destination,
      resourceId,
      metadata: { creatorProjectId: 'project-a', creatorBranchOf: threadId, creatorBranchPending: true },
    });
    await files.run({ owner: account, root: 'free:' + destination }, () =>
      files.write(account, '/drafts/interrupted.md', Buffer.from('partial copy')),
    );
    const copy = () => request('/creator-gateway/branch', { method: 'POST', body: branchInput });
    const simultaneous = await Promise.all([copy(), copy()]);
    assert.ok(simultaneous.every(response => [200, 409].includes(response.status)));
    const receipt = simultaneous.find(response => response.status === 200);
    assert.ok(receipt);
    const inherited = await (await request('/creator-gateway/files', { conversation: destination })).json();
    assert.ok(inherited.some(file => file.path === sourceFile.path && file.purpose === 'script'));
    assert.ok(inherited.every(file => file.path !== '/drafts/interrupted.md'));
    for (const route of ['purpose', 'category']) {
      await assertStatus(
        await request('/creator-gateway/file/' + route, {
          method: 'POST',
          conversation: destination,
          body: {
            id: inherited.find(file => file.path === sourceFile.path).id,
            purpose: 'document',
            category: 'documents',
          },
        }),
        404,
      );
    }
    const originals = await (await request('/creator-gateway/files')).json();
    assert.equal(originals.find(file => file.path === sourceFile.path).purpose, 'script');

    await files.run({ owner: account, root: 'free:' + destination }, () =>
      files.write(account, sourceFile.path, Buffer.from('分支改稿')),
    );
    assert.equal(
      (await files.run({ owner: account, root: threadId }, () => files.read(account, sourceFile.path))).toString(),
      '原稿正文',
    );
    assert.deepEqual(await (await copy()).json(), await receipt.json());
    assert.equal((await agent.listSuspendedRuns({ threadId, resourceId })).runs.length, 1);
    const history = await request('/memory/threads/free:' + destination + '/messages?agentId=creator-agent', {
      conversation: destination,
    });
    await assertStatus(history, 200);
    const copied = (await history.json()).messages;
    const question = copied
      .flatMap(message => message.content.parts)
      .find(part => part.type === 'tool-invocation' && part.toolInvocation.toolCallId === plain.toolCallId);
    assert.equal(question?.toolInvocation.state, 'result');
    assert.equal((await agent.listSuspendedRuns({ threadId: 'free:' + destination, resourceId })).runs.length, 0);
    const operation = randomUUID();
    await assertStatus(
      await request('/creator-gateway/send', {
        method: 'POST',
        conversation: destination,
        operation,
        body: { ...body, threadId: 'free:' + destination, message: { contents: 'Continue the independent copy' } },
      }),
      200,
    );
    await until(
      async () =>
        (await (await request('/creator-gateway/operation', { conversation: destination, operation })).json()).state ===
        'completed',
    );
    assert.match(JSON.stringify(chatRequests().at(-1).body.messages), /Continue the independent copy/);
    assert.equal((await agent.listSuspendedRuns({ threadId, resourceId })).runs.length, 1);
  });
  await assertStatus(await plain.answer('   '), 422);
  await assertStatus(await plain.answer(['First']), 422);
  await assertStatus(await plain.answer('Plain choice'), 200);
  await plain.completed();
  assert.match(JSON.stringify(hub.state.requests.at(-1).body.messages), /User answered: Plain choice/);

  await t.test('steering admitted before a question pauses the run still reports the pending question', async () => {
    for (let iteration = 0; iteration < 20; iteration++) {
      const conversation = 'fc_' + randomUUID();
      const thread = 'free:' + conversation;
      const operation = randomUUID();
      const toolFragment = Promise.withResolvers();
      const finishTool = Promise.withResolvers();
      const readingImage = Promise.withResolvers();
      const finishRead = Promise.withResolvers();
      hub.state.nextToolCall = () => ({
        id: 'racing-question-' + iteration,
        name: 'ask_user',
        args: { question: 'Choose a direction', options: [{ label: 'First' }, { label: 'Second' }] },
      });
      hub.state.afterToolFragment = async () => {
        toolFragment.resolve();
        await finishTool.promise;
      };
      try {
        await assertStatus(await request('/creator-gateway/thread', { method: 'POST', conversation }), 200);
        const uploaded = await request('/creator-gateway/file?id=' + randomUUID() + '&name=race.png', {
          method: 'POST',
          conversation,
          body: Buffer.from(png, 'base64'),
        });
        await assertStatus(uploaded, 200);
        const attachment = (await uploaded.json()).id;
        const started = await request('/creator-gateway/send', {
          method: 'POST',
          operation,
          conversation,
          body: { ...body, threadId: thread, message: { contents: 'Help me choose' } },
        });
        await assertStatus(started, 200);
        const { runId } = await started.json();
        await toolFragment.promise;
        fileStore.beforeRead(async () => {
          readingImage.resolve();
          await finishRead.promise;
        });
        const steering = {
          ...body,
          threadId: thread,
          expectedRunId: runId,
          steerId: randomUUID(),
          attachment,
          message: { contents: 'Use this image to decide' },
        };
        const steer = () =>
          request('/creator-gateway/send', { method: 'POST', operation, conversation, body: steering });
        const sending = steer();
        await readingImage.promise;
        finishTool.resolve();
        await until(async () =>
          (await agent.listSuspendedRuns({ threadId: thread, resourceId })).runs.some(run => run.runId === runId),
        );
        await until(
          async () =>
            (await (await request('/creator-gateway/operation', { operation, conversation })).json()).state ===
            'suspended',
        );
        finishRead.resolve();
        const rejected = await sending;
        await assertStatus(rejected, 409);
        assert.equal((await rejected.json()).error, 'Creator run awaiting user');
        assert.equal((await (await steer()).json()).error, 'Creator run awaiting user');
        const expired = await request('/creator-gateway/expire', { method: 'POST', operation, conversation });
        await assertStatus(expired, 204);
        const status = await request('/creator-gateway/operation', { operation, conversation });
        assert.equal((await status.json()).state, 'cancelled');
      } finally {
        finishTool.resolve();
        finishRead.resolve();
        fileStore.beforeRead(undefined);
        hub.state.afterToolFragment = undefined;
      }
    }
  });

  const multi = await askQuestion('Multi select answer', 'multi_select');
  await assertStatus(await multi.answer(['First', 'Second']), 200);
  await multi.completed();
  assert.match(JSON.stringify(hub.state.requests.at(-1).body.messages), /User answered: First, Second/);

  const withFiles = await askQuestion('Answer with files');
  for (const bad of [
    { answer: 'x', attachments: [answerDoc], extra: true },
    { answer: 'x', attachments: [] },
    { answer: 'x', attachments: [answerDoc, answerDoc] },
    { answer: 'x', attachments: ['not-a-hash'] },
    { answer: 'x', attachments: Array.from({ length: 9 }, (_, index) => String(index).repeat(64)) },
    { attachments: [answerDoc] },
    { answer: 'x'.repeat(4001), attachments: [answerDoc] },
    { answer: 7, attachments: [answerDoc] },
  ])
    await assertStatus(await withFiles.answer(bad), 422);
  await assertStatus(await withFiles.answer({ answer: 'x', attachments: ['f'.repeat(64)] }), 404);
  await assertStatus(await withFiles.answer({ answer: 'x', attachments: [answerDoc, 'f'.repeat(64)] }), 404);
  await assertStatus(await withFiles.answer({ answer: '', attachments: bigImages }), 400);
  // Rejected answers must leave the question open.
  assert.equal(
    (await (await request('/creator-gateway/operation', { operation: withFiles.operation })).json()).state,
    'suspended',
  );
  await assertStatus(await withFiles.answer({ answer: '  请参考附件  ', attachments: [answerDoc, answerImage] }), 200);
  await withFiles.completed();
  const answered = hub.state.requests.at(-1).body.messages;
  const toolMessage = answered.find(
    message => message.role === 'tool' && message.tool_call_id === withFiles.toolCallId,
  );
  assert.match(String(toolMessage.content), /请参考附件/);
  assert.match(String(toolMessage.content), /<attachment>\\n\/uploads\/[^/]+\/only-in-answer\.txt\\n<\/attachment>/);
  assert.match(String(toolMessage.content), /answer\.png/);
  assert.doesNotMatch(String(toolMessage.content), new RegExp(png.slice(0, 40)));
  // Images arrive as native image content, not as base64 text.
  assert.ok(
    answered.some(
      message =>
        message.role === 'user' &&
        Array.isArray(message.content) &&
        message.content.some(
          part => part.type === 'image_url' && part.image_url.url === 'data:image/png;base64,' + png,
        ),
    ),
  );
  const answerHistory = (
    await (await request('/memory/threads/' + threadId + '/messages?agentId=creator-agent')).json()
  ).messages;
  const answerMessage = answerHistory.find(message =>
    message.content.parts?.some(
      part =>
        part.type === 'tool-invocation' &&
        part.toolInvocation.state === 'result' &&
        part.toolInvocation.result?.attachments,
    ),
  );
  const storedResult = answerMessage.content.parts.find(part => part.type === 'tool-invocation').toolInvocation.result;
  assert.equal(storedResult.answer, '请参考附件');
  assert.deepEqual(
    storedResult.attachments.map(file => [file.id, file.name]),
    [
      [answerDoc, 'only-in-answer.txt'],
      [answerImage, 'answer.png'],
    ],
  );
  assert.doesNotMatch(JSON.stringify(storedResult), new RegExp(png.slice(0, 40)));
  // Forking the conversation copies uploads that only the ask_user answer references.
  const answerBranch = 'fc_' + randomUUID();
  await assertStatus(
    await request('/creator-gateway/branch', {
      method: 'POST',
      body: { destination: answerBranch, throughMessageId: answerMessage.id },
    }),
    200,
  );
  const branchFiles = await (await request('/creator-gateway/files', { conversation: answerBranch })).json();
  assert.ok(branchFiles.some(file => file.name === 'only-in-answer.txt'));
  assert.ok(branchFiles.some(file => file.name === 'answer.png'));

  await t.test('reopened conversations receive answer uploads, then pass project references to forks', async () => {
    const scope = { conversation: other };
    await assertStatus(await request('/creator-gateway/thread', { ...scope, method: 'POST' }), 200);
    const list = async conversation => (await request('/creator-gateway/files', { conversation })).json();
    const resources = await list(other);
    assert.equal(resources.filter(item => item.name === 'notes.txt').length, 1);
    assert.ok(resources.some(item => item.id === answerDoc));
    assert.ok(!resources.some(item => item.id === docxId || item.source === 'generated'));
    const destination = 'fc_' + randomUUID();
    await assertStatus(
      await request('/creator-gateway/branch', {
        ...scope,
        method: 'POST',
        body: { destination, throughMessageId: '' },
      }),
      200,
    );
    const inherited = await list(destination);
    const copy = inherited.find(item => item.name === 'only-in-answer.txt');
    assert.notEqual(copy.id, answerDoc);
    assert.equal(
      await (await request('/creator-gateway/file?id=' + copy.id, { conversation: destination })).text(),
      'Answer-only notes',
    );
    const secondFork = 'fc_' + randomUUID();
    await assertStatus(
      await request('/creator-gateway/file?id=' + randomUUID() + '&name=unsent.txt', {
        conversation: destination,
        method: 'POST',
        body: 'private draft',
      }),
      200,
    );
    await assertStatus(
      await request('/creator-gateway/branch', {
        conversation: destination,
        method: 'POST',
        body: { destination: secondFork, throughMessageId: '' },
      }),
      200,
    );
    const inheritedAgain = await list(secondFork);
    assert.deepEqual(inheritedAgain.map(item => item.name).sort(), inherited.map(item => item.name).sort());
    const nextCopy = inheritedAgain.find(item => item.name === 'only-in-answer.txt');
    assert.notEqual(nextCopy.id, copy.id);
    assert.equal(
      await (await request('/creator-gateway/file?id=' + nextCopy.id, { conversation: secondFork })).text(),
      'Answer-only notes',
    );
  });
  hub.state.nextToolCall = undefined;
  const steeringOperation = randomUUID();
  const startIndex = hub.state.requests.length;
  let steering;
  const steer = body => request('/creator-gateway/send', { method: 'POST', body, operation: steeringOperation });
  hub.state.blocked = true;
  try {
    const start = await steer({ ...body, message: { contents: 'Start the original task' } });
    await assertStatus(start, 200);
    const running = await start.json();
    await until(() => hub.state.requests.length > startIndex);
    steering = {
      ...body,
      expectedRunId: running.runId,
      steerId: randomUUID(),
      message: { contents: 'Switch to a first-person narrator' },
    };
    await assertStatus(await steer({ ...steering, expectedRunId: 'different-run' }), 409);
    const delivered = await steer(steering);
    await assertStatus(delivered, 200);
    const original = await delivered.json();
    assert.equal(original.runId, running.runId);
    assert.deepEqual(await (await steer(steering)).json(), original);
    await assertStatus(await steer({ ...steering, message: { contents: 'Changed payload' } }), 409);
  } finally {
    hub.state.blocked = false;
  }
  const steeringUsage = await until(async () => {
    const data = await (await request('/creator-gateway/operation', { operation: steeringOperation })).json();
    return data.state === 'completed' ? data.usages : undefined;
  });
  assert.equal(steeringUsage.length, 4);
  assert.match(
    JSON.stringify(
      hub.state.requests
        .slice(startIndex)
        .filter(r => !isTaskRequest(r))
        .at(-1).body.messages,
    ),
    /Switch to a first-person narrator/,
  );
  const steeredMessages = await until(async () => {
    const history = await (await request('/memory/threads/' + threadId + '/messages?agentId=creator-agent')).json();
    const matches = history.messages.filter(message => message.id === steering.steerId);
    return matches.length ? matches : undefined;
  });
  assert.equal(steeredMessages.length, 1);
  await assertStatus(await steer(steering), 200);
  await assertStatus(await steer({ ...steering, steerId: randomUUID() }), 409);
  const stopOperation = randomUUID();
  const beforeStop = hub.state.requests.length;
  hub.state.blocked = true;
  try {
    const started = await request('/creator-gateway/send', { method: 'POST', body, operation: stopOperation });
    await assertStatus(started, 200);
    const { runId } = await started.json();
    await until(() => hub.state.requests.length > beforeStop);
    const stop = expectedRunId =>
      request('/agents/creator-agent/threads/abort', {
        method: 'POST',
        body: { threadId, resourceId, expectedRunId },
      });
    assert.deepEqual(await (await stop('different-run')).json(), { aborted: false });
    const response = await stop(runId);
    await assertStatus(response, 200);
    assert.deepEqual(await response.json(), { aborted: true });
    await until(async () => {
      const data = await (await request('/creator-gateway/operation', { operation: stopOperation })).json();
      return data.state === 'cancelled';
    });
  } finally {
    hub.state.blocked = false;
  }
  hub.state.nextToolCall = modelBody => {
    const lastUser = modelBody.messages.findLastIndex(message => message.role === 'user');
    if (modelBody.messages.slice(lastUser + 1).some(message => message.role === 'tool')) return undefined;
    const content = JSON.stringify(modelBody.messages[lastUser]);
    const document = /Save project document ([\w-]+)/.exec(content)?.[1];
    if (document) {
      const fileNames = {
        brief: '需求确认.md',
        concept: '创意构思.md',
        characters: '03-人物设计.md',
        'edit-characters': '02-人物设计.md',
      };
      return {
        id: 'save-' + document,
        name: 'save_project_document',
        args: { path: 'projects/测试/' + fileNames[document], content: 'Document: ' + document, purpose: 'document' },
      };
    }
    const path = 'projects/测试/剧本.md';
    if (content.includes('Deliver invalid draft'))
      return { id: 'draft-invalid', name: 'deliver_interactive_script', args: { path, script: '场景1 开门' } };
    if (content.includes('Deliver verified draft'))
      return {
        id: 'draft-verified',
        name: 'deliver_interactive_script',
        args: { path, script: interactiveScriptFormat },
      };
  };
  const deliverDraft = async prompt => {
    const operation = randomUUID();
    await assertStatus(
      await request('/creator-gateway/send', {
        method: 'POST',
        body: { ...body, message: { contents: prompt } },
        operation,
      }),
      200,
    );
    await until(
      async () => (await (await request('/creator-gateway/operation', { operation })).json()).state === 'completed',
    );
  };
  const listProjectFiles = async () =>
    (await (await request('/creator-gateway/files')).json()).filter(file => file.path.startsWith('/projects/测试/'));
  await deliverDraft('Deliver invalid draft');
  assert.deepEqual(await listProjectFiles(), []);
  for (const document of ['brief', 'concept', 'characters', 'edit-characters']) {
    await deliverDraft('Save project document ' + document);
  }
  await deliverDraft('Deliver verified draft');
  const projectFiles = await listProjectFiles();
  assert.deepEqual(projectFiles.map(file => file.name).sort(), [
    '01-需求确认.md',
    '02-创意构思.md',
    '03-人物设计.md',
    '04-剧本.md',
  ]);
  const fileChangesResponse = await request('/creator-gateway/files/changes');
  await assertStatus(fileChangesResponse, 200);
  const fileChanges = await fileChangesResponse.json();
  const characterChanges = fileChanges.filter(change => change.name === '03-人物设计.md');
  assert.equal(characterChanges.length, 2);
  const modified = characterChanges.find(change => change.kind === 'modified');
  assert.ok(modified?.hasDiff);
  const diffPath =
    '/creator-gateway/files/changes?' + new URLSearchParams({ turn: modified.turn, path: modified.path });
  const diff = await request(diffPath);
  await assertStatus(diff, 200);
  assert.deepEqual(await diff.json(), { before: 'Document: characters', after: 'Document: edit-characters' });
  assert.deepEqual(await (await request('/creator-gateway/files/changes', { conversation: other })).json(), []);
  await assertStatus(await request(diffPath, { conversation: other }), 404);
  const fileHistory = await (await request('/memory/threads/' + threadId + '/messages?agentId=creator-agent')).json();
  assert.ok(JSON.stringify(fileHistory).includes(modified.turn), 'file change has a matching history message ID');
  const characters = projectFiles.find(file => file.name === '03-人物设计.md');
  assert.equal(await (await request('/creator-gateway/file?id=' + characters.id)).text(), 'Document: edit-characters');
  const script = projectFiles.find(file => file.name === '04-剧本.md');
  assert.equal(script.path, '/projects/测试/04-剧本.md');
  const downloaded = await request('/creator-gateway/file?id=' + script.id);
  assert.equal(await downloaded.text(), interactiveScriptFormat + '\n');
  const editPath = '/creator-gateway/file/update?id=' + script.editId;
  const editedText = '第01集 灯塔\n△灯亮了。\n程漪：走吧。\n';
  const edit = (options = {}) => request(editPath, { method: 'POST', body: editedText, ...options });
  await assertStatus(await edit({ signed: false }), 401);
  await assertStatus(await edit({ conversation: other }), 409);
  await assertStatus(await edit({ user: 'bob' }), 409);
  const saved = await edit();
  await assertStatus(saved, 200);
  const newVersion = await saved.json();
  assert.equal(newVersion.path, script.path);
  assert.equal(newVersion.id, script.id);
  assert.notEqual(newVersion.editId, script.editId);
  await assertStatus(await edit({ body: 'stale' }), 409);
  assert.equal(await (await request('/creator-gateway/file?id=' + newVersion.id)).text(), editedText);
  for (let revision = 0; revision < 20; revision++) {
    const text = editedText + revision;
    await files.run({ owner: account, root: threadId }, () => files.write(account, script.path, Buffer.from(text)));
    const cachedRead = await request('/creator-gateway/file?id=' + script.id);
    await assertStatus(cachedRead, 200);
    assert.equal(await cachedRead.text(), text);
    const oldVersionRead = await request('/creator-gateway/file?id=' + script.editId);
    await assertStatus(oldVersionRead, 200);
    assert.equal(await oldVersionRead.text(), text);
  }
  await assertStatus(await request('/creator-gateway/file?id=' + script.id, { conversation: other }), 404);
  const updated = await request('/memory/threads/' + threadId + '/messages?agentId=creator-agent');
  assert.match(await updated.text(), /"delivered":true.*"pathCount":2/);
  const actorContext = context(account);
  actorContext.set(MASTRA_RESOURCE_ID_KEY, resourceId);
  const actor = await f.tree.runtime.actor(actorContext, threadId);
  f.setHandler(() => ({ text: 'ACTUAL-CREATOR-CHILD-RESULT' }));
  await f.tree.runtime.spawn(actor, { name: 'researcher', description: '整理原著', prompt: 'Read the source.' });
  const child = await until(async () =>
    (await f.treeStore.read(account, threadId)).children.find(child => child.state === 'completed'),
  );
  const childRoute = '/creator-gateway/subagents?child=' + child.id;
  await assertStatus(await request(childRoute, { user: 'bob' }), 404);
  await assertStatus(await request(childRoute, { conversation: other }), 404);
  await assertStatus(await request('/creator-gateway/subagents?page=-1'), 400);
  const beforeReads = f.requests.length;
  for (let index = 0; index < 2; index++) {
    const snapshot = await request(childRoute);
    await assertStatus(snapshot, 200);
    const visible = await snapshot.json();
    assert.equal(visible.children[0].state, 'completed');
    assert.ok(visible.messages.some(message => message.text === 'ACTUAL-CREATOR-CHILD-RESULT'));
    assert.ok(Number.isFinite(visible.children[0].elapsedMs));
    assert.ok(Number.isFinite(visible.children[0].totalTokens));
    assert.doesNotMatch(JSON.stringify(visible), /"error"|"prompt"|"role":"user"/);
  }
  assert.equal(f.requests.length, beforeReads, 'reading child status must not start model execution');

  const directConversation = 'fc_' + randomUUID();
  const directThread = 'free:' + directConversation;
  const directOperation = randomUUID();
  await request('/creator-gateway/thread', { method: 'POST', conversation: directConversation });
  const leadGate = Promise.withResolvers();
  const directGate = Promise.withResolvers();
  t.after(() => {
    leadGate.resolve();
    directGate.resolve();
  });
  let directRootSteps = 0;
  let directChildSteps = 0;
  const isDirectChild = body => JSON.stringify(body.messages).includes('Your name is direct_worker.');
  hub.state.onRequest = async body => {
    if (isDirectChild(body)) {
      if (++directChildSteps === 3) await directGate.promise;
    } else if (body.tools?.length && directRootSteps === 1) {
      await leadGate.promise;
    }
  };
  hub.state.nextToolCall = body => {
    if (!body.tools?.length) return undefined;
    if (isDirectChild(body)) {
      if (directChildSteps === 1)
        return {
          name: 'save_project_document',
          args: { path: 'projects/测试/child.md', content: 'Child draft', purpose: 'document' },
        };
      return undefined;
    }
    if (++directRootSteps === 1)
      return {
        name: 'subagent',
        args: { name: 'direct_worker', description: 'Review draft', prompt: 'Review the opening.' },
      };
  };
  const directAdmission = await request('/creator-gateway/send', {
    method: 'POST',
    body: { ...body, threadId: directThread, message: { contents: 'Review the opening.' } },
    operation: directOperation,
    conversation: directConversation,
  });
  await assertStatus(directAdmission, 200);
  const directRunId = (await directAdmission.json()).runId;
  const directChild = await until(async () =>
    (await f.treeStore.read(account, directThread)).children.find(c => c.state === 'completed'),
  );
  const directPrompt = 'Focus on the second paragraph.';
  const directAction = (input, options = {}) =>
    request('/creator-gateway/subagents', {
      method: 'POST',
      operation: directOperation,
      conversation: directConversation,
      body: { child: directChild.id, runId: directRunId, ...input },
      ...options,
    });
  try {
    const childChanges = await (
      await request('/creator-gateway/files/changes', { conversation: directConversation })
    ).json();
    assert.ok(
      childChanges.some(change => change.turn === directOperation && change.name === '00-child.md'),
      JSON.stringify(childChanges),
    );
    await assertStatus(await directAction({ action: 'prompt', prompt: directPrompt, runId: 'stale' }), 409);
    await assertStatus(await directAction({ action: 'prompt', prompt: directPrompt }), 200);
    await until(() => directChildSteps === 3);
    assert.ok(
      hub.state.requests.some(r => isDirectChild(r.body) && JSON.stringify(r.body.messages).includes(directPrompt)),
    );
    const directHistory = await request('/creator-gateway/subagents?child=' + directChild.id, {
      conversation: directConversation,
    });
    await assertStatus(directHistory, 200);
    assert.ok((await directHistory.json()).messages.some(m => m.role === 'user' && m.text === directPrompt));
    await assertStatus(await directAction({ action: 'interrupt' }), 200);
    await until(async () =>
      (await f.treeStore.read(account, directThread)).children.some(c => c.state === 'interrupted'),
    );
  } finally {
    directGate.resolve();
    leadGate.resolve();
  }
  await until(
    async () =>
      (
        await (
          await request('/creator-gateway/operation', {
            operation: directOperation,
            conversation: directConversation,
          })
        ).json()
      ).state === 'completed',
  );

  await t.test('stopping an idle lead also cancels its still-running collaborators', async () => {
    const conversation = 'fc_' + randomUUID();
    const operation = randomUUID();
    const gate = Promise.withResolvers();
    t.after(() => gate.resolve());
    let childStarted = false,
      leadSteps = 0;
    await request('/creator-gateway/thread', { method: 'POST', conversation });
    hub.state.onRequest = async body => {
      if (JSON.stringify(body.messages).includes('Your name is cancel_worker.')) {
        childStarted = true;
        await gate.promise;
      }
    };
    hub.state.nextToolCall = body => {
      if (!body.tools?.length || JSON.stringify(body.messages).includes('Your name is cancel_worker.'))
        return undefined;
      if (++leadSteps === 1)
        return { name: 'subagent', args: { name: 'cancel_worker', description: 'Wait', prompt: 'Wait for input.' } };
    };
    const accepted = await request('/creator-gateway/send', {
      method: 'POST',
      conversation,
      operation,
      body: { ...body, threadId: 'free:' + conversation, message: { contents: 'Delegate then wait.' } },
    });
    const receipt = await accepted.json();
    await until(
      () =>
        childStarted && leadSteps >= 2 && !agent.getActiveThreadRunId({ threadId: 'free:' + conversation, resourceId }),
    );
    const stopped = await request('/agents/creator-agent/threads/abort', {
      method: 'POST',
      conversation,
      body: { threadId: 'free:' + conversation, resourceId, expectedRunId: receipt.runId },
    });
    await assertStatus(stopped, 200);
    assert.equal((await stopped.json()).aborted, true);
    await until(
      async () => (await f.treeStore.read(account, 'free:' + conversation)).children[0]?.state === 'interrupted',
    );
    await until(
      async () =>
        (await (await request('/creator-gateway/operation', { conversation, operation })).json()).state === 'cancelled',
    );
    gate.resolve();
  });
  const backgroundConversation = 'fc_' + randomUUID();
  await request('/creator-gateway/thread', { method: 'POST', conversation: backgroundConversation });
  const backgroundOperation = randomUUID();
  let rootSteps = 0,
    childSteps = 0,
    approvalResumed = false,
    releaseApproval,
    releaseChild;
  const approvalGate = new Promise(resolve => {
    releaseApproval = resolve;
  });
  const childGate = new Promise(resolve => {
    releaseChild = resolve;
  });
  t.after(() => releaseChild());
  const isChild = body => JSON.stringify(body.messages).includes('Your name is background_worker.');
  hub.state.onRequest = async body => {
    if (isChild(body) && ++childSteps === 1) await childGate;
    if (body.tools?.length && rootSteps === 3 && !isChild(body)) {
      approvalResumed = true;
      await approvalGate;
    }
  };
  hub.state.nextToolCall = body => {
    if (!body.tools?.length) return undefined;
    if (isChild(body)) return childSteps === 1 ? { name: 'countText', args: { text: 'background task' } } : undefined;
    if (++rootSteps === 1)
      return {
        name: 'subagent',
        args: { name: 'background_worker', description: '整理材料', prompt: 'Count then report.' },
      };
    if (rootSteps === 3)
      return {
        name: 'ask_user',
        id: 'background-question',
        args: { title: '下一步', question: '接下来先写哪一段？', options: [{ label: '开场' }, { label: '结尾' }] },
      };
    return undefined;
  };
  const backgroundBody = {
    ...body,
    threadId: 'free:' + backgroundConversation,
    message: { contents: 'Plan the opening.' },
  };
  const backgroundAdmission = await request('/creator-gateway/send', {
    method: 'POST',
    body: backgroundBody,
    operation: backgroundOperation,
    conversation: backgroundConversation,
  });
  await assertStatus(backgroundAdmission, 200);
  const originalRun = (await backgroundAdmission.json()).runId;
  await until(
    () =>
      childSteps === 1 &&
      rootSteps >= 2 &&
      !agent.getActiveThreadRunId({ threadId: backgroundBody.threadId, resourceId }),
  );
  const backgroundReceipt = async () =>
    (
      await request('/creator-gateway/operation', {
        operation: backgroundOperation,
        conversation: backgroundConversation,
      })
    ).json();
  assert.equal(
    (await backgroundReceipt()).state,
    'accepted',
    'background work must retain its reservation after the lead replies',
  );
  const readExecution = async () =>
    (await (await request('/creator-gateway/subagents', { conversation: backgroundConversation })).json()).execution;
  const active = await readExecution();
  releaseChild();
  assert.equal(active.state, 'accepted');
  assert.equal(active.runId, originalRun);
  assert.ok(active.elapsedMs >= 0, 'running child must expose the elapsed operation time');
  await until(
    async () => (await agent.listSuspendedRuns({ threadId: backgroundBody.threadId, resourceId })).runs.length > 0,
  );
  const resumed = await until(async () => {
    const value = await backgroundReceipt();
    return value.receipt.runId !== originalRun && value;
  });
  assert.ok(['accepted', 'suspended'].includes(resumed.state));
  const waiting = await until(async () => {
    const execution = await readExecution();
    return execution?.state === 'suspended' && execution;
  });
  assert.ok(waiting.elapsedMs >= active.elapsedMs);
  await memory.updateThread({ id: backgroundBody.threadId, title: '' });
  assert.equal((await readExecution()).elapsedMs, waiting.elapsedMs);
  const resumedAt = Date.now();
  let runningThread;
  try {
    await assertStatus(
      await request('/creator-gateway/approval', {
        method: 'POST',
        operation: backgroundOperation,
        conversation: backgroundConversation,
        body: {
          threadId: backgroundBody.threadId,
          resourceId,
          toolCallId: 'background-question',
          approved: true,
          resumeData: '开场',
        },
      }),
      200,
    );
    await until(() => approvalResumed);
    const continued = await readExecution();
    assert.ok(continued.elapsedMs >= waiting.elapsedMs);
    assert.ok(continued.elapsedMs <= waiting.elapsedMs + Date.now() - resumedAt);
    runningThread = await request('/creator-gateway/thread', {
      method: 'POST',
      conversation: backgroundConversation,
    });
  } finally {
    releaseApproval();
  }
  const finished = await until(async () => {
    const value = await backgroundReceipt();
    return value.state === 'completed' && value;
  });
  assert.ok(finished.usages.length >= 6, 'child steps and the awakened lead must all be billed');
  const settledBackground = (await readProgress(backgroundConversation)).lastExecution;
  assert.equal(settledBackground.signalId, backgroundOperation);
  assert.equal(settledBackground.runId, finished.receipt.runId);
  assert.ok(settledBackground.elapsedMs >= waiting.elapsedMs);
  assert.equal(childSteps, 2);
  await assertStatus(runningThread, 200);
  assert.equal((await runningThread.json()).title, 'Plan the opening.');

  const expireConversation = 'fc_' + randomUUID();
  await request('/creator-gateway/thread', { method: 'POST', conversation: expireConversation });
  const expireOperation = randomUUID();
  let asked = false;
  hub.state.onRequest = undefined;
  hub.state.nextToolCall = request => {
    if (!request.tools?.length || asked) return undefined;
    asked = true;
    return {
      name: 'ask_user',
      id: 'expire-question',
      args: { title: '下一步', question: '先写哪一段？', options: [{ label: '开场' }, { label: '结尾' }] },
    };
  };
  const expireScope = { operation: expireOperation, conversation: expireConversation };
  const expireAdmission = await request('/creator-gateway/send', {
    method: 'POST',
    ...expireScope,
    body: { ...body, threadId: 'free:' + expireConversation, message: { contents: 'Expire me' } },
  });
  await assertStatus(expireAdmission, 200);
  const expireRun = (await expireAdmission.json()).runId;
  const expireReceipt = async () => (await request('/creator-gateway/operation', expireScope)).json();
  await until(async () => (await expireReceipt()).state === 'suspended');
  await assertStatus(await request('/creator-gateway/expire', { method: 'POST', ...expireScope, user: 'bob' }), 404);
  await assertStatus(await request('/creator-gateway/expire', { method: 'POST', ...expireScope }), 204);
  const expired = await expireReceipt();
  assert.equal(expired.state, 'cancelled');
  assert.ok(Array.isArray(expired.usages));
  assert.notEqual(
    agent.getActiveThreadRunId({ threadId: 'free:' + expireConversation, resourceId }),
    expireRun,
    'abandoning a question must release the warm run before the next message',
  );
  await until(
    async () => !(await agent.listSuspendedRuns({ threadId: 'free:' + expireConversation, resourceId })).runs.length,
  );
  await assertStatus(await request('/creator-gateway/expire', { method: 'POST', ...expireScope }), 204);
  await assertStatus(
    await request('/creator-gateway/approval', {
      method: 'POST',
      ...expireScope,
      body: {
        threadId: 'free:' + expireConversation,
        resourceId,
        toolCallId: 'expire-question',
        approved: true,
        resumeData: '开场',
      },
    }),
    410,
  );

  const afterQuestion = { operation: randomUUID(), conversation: expireConversation };
  const continued = await request('/creator-gateway/send', {
    method: 'POST',
    ...afterQuestion,
    body: {
      ...body,
      threadId: 'free:' + expireConversation,
      message: { contents: 'Continue after abandoning the question' },
    },
  });
  await assertStatus(continued, 200);
  await until(
    async () => (await (await request('/creator-gateway/operation', afterQuestion)).json()).state === 'completed',
  );
  assert.ok(
    hub.state.requests.some(request =>
      JSON.stringify(request.body.messages).includes('Continue after abandoning the question'),
    ),
  );

  const orphanConversation = 'fc_' + randomUUID();
  await request('/creator-gateway/thread', { method: 'POST', conversation: orphanConversation });
  asked = false;
  const orphanScope = { operation: randomUUID(), conversation: orphanConversation };
  const orphanAdmission = await request('/creator-gateway/send', {
    method: 'POST',
    ...orphanScope,
    body: { ...body, threadId: 'free:' + orphanConversation, message: { contents: 'Orphan me' } },
  });
  await assertStatus(orphanAdmission, 200);
  const orphanRun = (await orphanAdmission.json()).runId;
  const orphanReceipt = async () => (await request('/creator-gateway/operation', orphanScope)).json();
  await until(async () => (await orphanReceipt()).state === 'suspended');
  const workflows = await f.storage.getStore('workflows');
  for (const workflowName of ['agentic-loop', 'executionWorkflow'])
    await workflows.deleteWorkflowRunById({ runId: orphanRun, workflowName });
  const orphanAnswer = () =>
    request('/creator-gateway/approval', {
      method: 'POST',
      ...orphanScope,
      body: {
        threadId: 'free:' + orphanConversation,
        resourceId,
        toolCallId: 'expire-question',
        approved: true,
        resumeData: '开场',
      },
    });
  await assertStatus(await orphanAnswer(), 410);
  assert.equal((await orphanReceipt()).state, 'cancelled');
  const openQuestions = async () =>
    (
      await memory.recall({
        threadId: 'free:' + orphanConversation,
        resourceId,
        perPage: 100,
        hideSignals: [],
      })
    ).messages.flatMap(message =>
      message.content.parts.filter(
        part =>
          part.type === 'tool-invocation' &&
          part.toolInvocation.toolName === 'ask_user' &&
          part.toolInvocation.state === 'call',
      ),
    );
  assert.equal((await openQuestions()).length, 0, 'the unanswerable question is closed in the thread');
  await assertStatus(await orphanAnswer(), 410);

  const reopenConversation = 'fc_' + randomUUID();
  await request('/creator-gateway/thread', { method: 'POST', conversation: reopenConversation });
  asked = false;
  const reopenScope = { operation: randomUUID(), conversation: reopenConversation };
  const reopenAdmission = await request('/creator-gateway/send', {
    method: 'POST',
    ...reopenScope,
    body: { ...body, threadId: 'free:' + reopenConversation, message: { contents: 'Orphan me quietly' } },
  });
  await assertStatus(reopenAdmission, 200);
  const reopenReceipt = async () => (await request('/creator-gateway/operation', reopenScope)).json();
  await until(async () => (await reopenReceipt()).state === 'suspended');
  const reopenOpen = async () =>
    (
      await memory.recall({ threadId: 'free:' + reopenConversation, resourceId, perPage: 100, hideSignals: [] })
    ).messages
      .flatMap(message => message.content.parts)
      .filter(
        part =>
          part.type === 'tool-invocation' &&
          part.toolInvocation.toolName === 'ask_user' &&
          part.toolInvocation.state === 'call',
      );
  assert.equal((await reopenOpen()).length, 1);
  await assertStatus(
    await request('/creator-gateway/thread', { method: 'POST', conversation: reopenConversation }),
    200,
  );
  assert.equal((await reopenOpen()).length, 1, 'a question with a live suspended run stays open');
  const deadConversation = 'fc_' + randomUUID();
  const deadThread = 'free:' + deadConversation;
  await request('/creator-gateway/thread', { method: 'POST', conversation: deadConversation });
  await memory.saveMessages({
    messages: [
      {
        id: randomUUID(),
        role: 'assistant',
        createdAt: new Date(),
        threadId: deadThread,
        resourceId,
        content: {
          format: 2,
          parts: [
            {
              type: 'tool-invocation',
              toolInvocation: {
                state: 'call',
                toolCallId: 'dead-question',
                toolName: 'ask_user',
                args: { title: 'x', question: 'y', options: [{ label: 'a' }, { label: 'b' }] },
              },
            },
          ],
        },
      },
    ],
  });
  const deadOperation = randomUUID();
  await db.execute({
    sql: "INSERT INTO creator_gateway_receipts (id,thread,resource,state,run_id,receipt,boot_id,model,reasoning,request_hash,updated_ms) VALUES (?,?,?,'suspended','gone-run','{}','old-boot','m','high','h',?)",
    args: [deadOperation, deadThread, resourceId, Date.now()],
  });
  const deadOpen = async () =>
    (await memory.recall({ threadId: deadThread, resourceId, perPage: 100, hideSignals: [] })).messages
      .flatMap(message => message.content.parts)
      .filter(part => part.type === 'tool-invocation' && part.toolInvocation.state === 'call');
  assert.equal((await deadOpen()).length, 1);
  await assertStatus(await request('/creator-gateway/thread', { method: 'POST', conversation: deadConversation }), 200);
  assert.equal((await deadOpen()).length, 0, 'opening the thread closes a question left by a lost run');
  assert.equal(
    (await db.execute({ sql: 'SELECT state FROM creator_gateway_receipts WHERE id=?', args: [deadOperation] })).rows[0]
      .state,
    'cancelled',
  );
  hub.state.nextToolCall = undefined;

  await t.test('steering a run that just resumed from a question reaches the run', async () => {
    const conversation = 'fc_' + randomUUID();
    const thread = 'free:' + conversation;
    const operation = randomUUID();
    let asked = false;
    hub.state.nextToolCall = () => {
      if (asked) return undefined;
      asked = true;
      return {
        id: 'repro-question',
        name: 'ask_user',
        args: { question: 'Choose a direction', options: [{ label: 'First' }, { label: 'Second' }] },
      };
    };
    await assertStatus(await request('/creator-gateway/thread', { method: 'POST', conversation }), 200);
    const started = await request('/creator-gateway/send', {
      method: 'POST',
      operation,
      conversation,
      body: { ...body, threadId: thread, message: { contents: 'Help me choose' } },
    });
    await assertStatus(started, 200);
    const { runId } = await started.json();
    await until(
      async () =>
        (await (await request('/creator-gateway/operation', { operation, conversation })).json()).state === 'suspended',
    );
    const before = hub.state.requests.length;
    hub.state.blocked = true;
    try {
      await assertStatus(
        await request('/creator-gateway/approval', {
          method: 'POST',
          operation,
          conversation,
          body: {
            threadId: thread,
            resourceId,
            approved: true,
            toolCallId: 'repro-question',
            resumeData: 'First',
            locale: 'zh',
          },
        }),
        200,
      );
      await until(() => hub.state.requests.length > before);
      const steered = await request('/creator-gateway/send', {
        method: 'POST',
        operation,
        conversation,
        body: {
          ...body,
          threadId: thread,
          expectedRunId: runId,
          steerId: randomUUID(),
          message: { contents: 'Steer now' },
        },
      });
      await assertStatus(steered, 200);
      assert.equal((await steered.json()).runId, runId);
    } finally {
      hub.state.blocked = false;
      hub.state.nextToolCall = undefined;
    }
    await until(
      async () =>
        (await (await request('/creator-gateway/operation', { operation, conversation })).json()).state === 'completed',
    );
    assert.match(JSON.stringify(hub.state.requests.at(-1).body.messages), /Steer now/);
  });
  await t.test('manual rename during parallel title generation is preserved', async () => {
    hub.state.nextToolCall = undefined;
    hub.state.toolCall = undefined;
    hub.state.toolCallText = undefined;
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    hub.state.onRequest = async body => {
      if (!isTitleRequest({ body })) return;
      entered.resolve();
      await release.promise;
    };
    const conversation = 'fc_' + randomUUID();
    const thread = 'free:' + conversation;
    const operation = randomUUID();
    await request('/creator-gateway/thread', { method: 'POST', conversation });
    const before = titleRequests().length;
    try {
      await assertStatus(
        await request('/creator-gateway/send', {
          method: 'POST',
          operation,
          conversation,
          body: { ...body, threadId: thread, message: { contents: '给雨夜故事起一个名字' } },
        }),
        200,
      );
      await entered.promise;
      const naming = await (await request('/creator-gateway/subagents', { conversation })).json();
      assert.equal(naming.titlePending, true);
      const current = await (await request('/creator-gateway/operation', { operation, conversation })).json();
      assert.equal(current.title, undefined);
      const pendingTitle = await (await request('/creator-gateway/thread', { method: 'POST', conversation })).json();
      assert.equal(pendingTitle.title, undefined);
      await memory.updateThread({ id: thread, title: '我手动修改的名字' });
    } finally {
      release.resolve();
      hub.state.onRequest = undefined;
    }
    const result = await until(async () => {
      const current = await (await request('/creator-gateway/operation', { operation, conversation })).json();
      return current.state === 'completed' && current;
    });
    assert.equal(result.title, '我手动修改的名字');
    assert.equal(titleRequests().length, before + 1);
  });
  await t.test('a turn stopped before the model answers is interrupted, not completed', async () => {
    hub.state.nextToolCall = undefined;
    const conversation = 'fc_' + randomUUID();
    const operation = randomUUID();
    await assertStatus(await request('/creator-gateway/thread', { method: 'POST', conversation }), 200);
    failMemory = true;
    try {
      await assertStatus(
        await request('/creator-gateway/send', {
          method: 'POST',
          operation,
          conversation,
          body: { ...body, threadId: 'free:' + conversation, message: { contents: '继续写第二集' } },
        }),
        200,
      );
      const result = await until(async () => {
        const current = await (await request('/creator-gateway/operation', { operation, conversation })).json();
        return ['completed', 'interrupted', 'cancelled'].includes(current.state) && current;
      });
      assert.equal(result.state, 'interrupted');
      const progress = await (await request('/creator-gateway/subagents', { conversation })).json();
      assert.equal(progress.lastExecution.signalId, operation);
      assert.equal(progress.lastExecution.state, 'interrupted');
    } finally {
      failMemory = false;
    }
  });
  await t.test('greeting stays untitled until a concrete topic arrives', async () => {
    hub.state.nextToolCall = undefined;
    hub.state.onRequest = undefined;
    hub.state.toolCall = undefined;
    hub.state.toolCallText = undefined;
    const greetingConversation = 'fc_' + randomUUID();
    const greetingThread = 'free:' + greetingConversation;
    await assertStatus(
      await request('/creator-gateway/thread', { method: 'POST', conversation: greetingConversation }),
      200,
    );
    const beforeTitles = titleRequests().length;
    const sendTurn = async contents => {
      const operation = randomUUID();
      await assertStatus(
        await request('/creator-gateway/send', {
          method: 'POST',
          operation,
          conversation: greetingConversation,
          body: { ...body, threadId: greetingThread, message: { contents } },
        }),
        200,
      );
      return until(async () => {
        const result = await (
          await request('/creator-gateway/operation', { operation, conversation: greetingConversation })
        ).json();
        return result.state === 'completed' && result;
      });
    };
    const greeting = await sendTurn('hello！');
    assert.equal(greeting.title, undefined);
    assert.equal(titleRequests().length, beforeTitles);
    const topic = await sendTurn('把《冰河楼栋》改成五视角互动短剧');
    assert.ok(topic.title);
    assert.equal(titleRequests().length, beforeTitles + 1);
    assert.match(JSON.stringify(titleRequests().at(-1).body.messages), /冰河楼栋/);
  });

  await t.test('a signed review bills both readings and stores only the checked answer', async () => {
    const first = '兰从未见过这个人。',
      second = '兰昨天和这个人见过面。';
    const operation = randomUUID();
    const before = hub.state.requests.length;
    hub.state.onTask = input => {
      const source = input.sources.filter(s => s.role === 'user').at(-1);
      return {
        goal: '审读指定稿件',
        creative: true,
        deliverables: [{ description: '审读', evidence: [{ source: source.id, quote: source.text }] }],
        constraints: [],
        decisions: [],
        state: [],
        materials: [{ source: source.id, quote: '1-1 书房\n△' + first + second, label: '当前稿', usage: 'current' }],
        review: { requested: true, only: true, display: true, edits: false },
        unresolved: [],
      };
    };
    hub.state.onRequest = req => {
      const payload = JSON.parse(req.messages.at(-1).content);
      hub.state.replyParts = [
        JSON.stringify(
          payload.pairs
            ? { checks: [{ first, second, decision: 'confirmed', reason: '从未见过和昨天见面相互排斥。' }] }
            : { basis: [], findings: [{ first, second, kind: 'conflict' }] },
        ),
      ];
    };
    await assertStatus(
      await request('/creator-gateway/send', {
        method: 'POST',
        operation,
        body: {
          ...body,
          message: {
            contents: '请审读下文的事实矛盾。只讨论，不改写。\n1-1 书房\n△' + first + second,
            metadata: { creatorLocale: 'zh' },
          },
        },
      }),
      200,
    );
    const receipt = await until(async () => {
      const r = await (await request('/creator-gateway/operation', { operation })).json();
      return r.state === 'completed' && r;
    });
    assert.deepEqual(
      receipt.usages.map(c => c.modelId),
      ['altflow/qwen3.8-max', 'altflow/qwen3.8-max', 'altflow/qwen3.8-max'],
    );
    for (const { body: call } of hub.state.requests.slice(before)) {
      assert.equal(call.modelhub_reasoning_effort, 'high');
      assert.equal(call.metadata.job_id, operation);
      if (!call.messages[0]?.content?.includes('[altflow-creative-task]'))
        assert.doesNotMatch(JSON.stringify(call.messages), /Unique current conversation prompt/);
    }
    const saved = await f.memoryStore.listMessages({ threadId, resourceId, perPage: false });
    const reply = saved.messages
      .findLast(m => m.role === 'assistant')
      .content.parts.filter(p => p.type === 'text')
      .map(p => p.text)
      .join('');
    assert.match(reply, /事实冲突/);
    assert.doesNotMatch(reply, /findings|checks|confirmed/);
  });
  await t.test(
    'mixed writing bills the review and continuation together without appending the review to user history',
    async () => {
      const operation = randomUUID();
      const before = hub.state.requests.length;
      const first = '兰从未见过这个人。',
        second = '兰昨天和这个人见过面。';
      const reason = '从未见面和昨天见面互斥。';
      hub.state.onTask = input => {
        const source = input.sources.filter(s => s.role === 'user').at(-1);
        return {
          goal: '先审读再续写',
          creative: true,
          deliverables: [{ description: '审读与续写', evidence: [{ source: source.id, quote: source.text }] }],
          constraints: [],
          decisions: [],
          state: [],
          materials: [{ source: source.id, quote: '1-1 书房\n△' + first + second, label: '当前稿', usage: 'current' }],
          review: { requested: true, only: false, display: true, edits: false },
          unresolved: [],
        };
      };
      hub.state.onRequest = req => {
        if (req.messages[0]?.content?.includes('[altflow-creative-result]')) {
          hub.state.replyParts = [JSON.stringify({ issues: [] })];
          return;
        }
        if (!req.response_format) {
          hub.state.replyParts = ['事实冲突，' + reason + '\n兰没有认出眼前的陌生人。'];
          return;
        }
        const payload = JSON.parse(req.messages.at(-1).content);
        hub.state.replyParts = [
          JSON.stringify(
            payload.continuation
              ? { acceptable: true, supported: true, issues: [] }
              : payload.pairs
                ? { checks: [{ decision: 'confirmed', reason }] }
                : { basis: [], findings: [{ first, second, kind: 'conflict' }] },
          ),
        ];
      };
      await assertStatus(
        await request('/creator-gateway/send', {
          method: 'POST',
          operation,
          body: {
            ...body,
            message: {
              contents: '请先检查事实矛盾，再按从未见过续写一场。\n1-1 书房\n△' + first + second,
              metadata: { creatorLocale: 'zh' },
            },
          },
        }),
        200,
      );
      const receipt = await until(async () => {
        const r = await (await request('/creator-gateway/operation', { operation })).json();
        return r.state === 'completed' && r;
      });
      const calls = hub.state.requests.slice(before).map(r => r.body);
      assert.equal(calls.length, 5);
      assert.equal(receipt.usages.length, 5);
      assert.ok(calls.every(c => c.metadata.job_id === operation && c.modelhub_reasoning_effort === 'high'));
      assert.ok(JSON.stringify(calls.find(c => !c.response_format).messages).includes(reason));
      const saved = await f.memoryStore.listMessages({ threadId, resourceId, perPage: false });
      assert.ok(!JSON.stringify(saved.messages.filter(m => m.role === 'user')).includes(reason));
      assert.ok(JSON.stringify(saved.messages.at(-1)).includes(reason));
      assert.ok(JSON.stringify(saved.messages.at(-1)).includes('陌生人'));
    },
  );
});

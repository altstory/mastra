import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createClient } from '@libsql/client';
import { LibSQLSessionSearch } from '@mastra/altflow-tools';
import { Agent } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { SpanType } from '@mastra/core/observability';
import { RequestContext, MASTRA_RESOURCE_ID_KEY, MASTRA_NORMALIZED_USER_KEY } from '@mastra/core/request-context';
import { MastraCompositeStore } from '@mastra/core/storage';
import { createTool, TaskStateProcessor } from '@mastra/core/tools';
import { createWorkspaceTools, createSkillTools, publishSkillFromSource } from '@mastra/core/workspace';
import { DuckDBStore } from '@mastra/duckdb';
import { MastraStorageExporter, Observability } from '@mastra/observability';
import { LibSQLStore } from '@mastra/libsql';
import { z } from 'zod';
import { serve } from '@hono/node-server';
import { createHonoServer } from '../../../packages/deployer/dist/server/index.js';
import { executionPolicy } from '../src/mastra/agents/execution-policy.ts';
import { HistoryMemory } from '../src/mastra/agents/history-memory.ts';
import { createPrivateWorkspace } from '../src/mastra/agents/private-workspace.ts';
import {
  creatorReferenceScopes,
  isolateConversationReferences,
  projectConversation,
  protectConversationResponses,
} from '../src/mastra/agents/reference-visibility.ts';
import { createAltFlowAuth } from '../src/mastra/altflow-auth.ts';
import { creatorGatewayContextKey } from '../src/mastra/creator-gateway-auth.ts';
import { conversationMetricsRoute } from '../src/mastra/routes/conversation-metrics.ts';
import { SharedSkillSource } from '../src/mastra/services/shared-skills.ts';
import { createCreatorTools } from '../src/mastra/tools/index.ts';
import { UserStorage } from '../src/mastra/user-storage.ts';

import { shownWorkId } from '../src/mastra/tools/creative-work.ts';
import { internalReferencePolicy } from '../src/mastra/agents/internal-reference-policy.ts';
import { fixture, context, modelServer, runOptions, toolResults } from './tool-fixture.mjs';

test('ordinary agents apply published references while public responses and history hide their source', async t => {
  const { Knowledge, knowledgeMemoryScopes } = await import('@mastra/core/knowledge');
  const { KNOWLEDGE_ROUTES } = await import('@mastra/server/server-adapter');
  const duck = new DuckDBStore({ path: ':memory:', threads: 1 });
  const storage = new MastraCompositeStore({
    id: 'reference-visibility',
    default: new LibSQLStore({ id: 'reference-fixture-memory', url: ':memory:' }),
    domains: { observability: duck.observability },
  });
  const exporter = new MastraStorageExporter({ maxBatchWaitMs: 25 });
  t.after(async () => {
    await exporter.shutdown();
    await duck.close();
  });
  const knowledge = new Knowledge({
    id: 'fixture-knowledge',
    storage,
    tools: true,
    instructions: false,
    pinnedContext: true,
    scopes: {
      ...knowledgeMemoryScopes({ org: false }),
      'library:$libraryId': {
        access: [{ principal: 'self', role: 'owner' }],
        pinnedContext: ['library:$libraryId#internal'],
      },
    },
  });
  const secret = 'FIXTURE_REFERENCE_PRIVATE_MARKER';
  const { page } = await knowledge.upsertPage({
    scope: 'library:creator',
    path: 'internal',
    name: 'Private guide',
    body: secret,
  });
  const skillSecret = 'FIXTURE_SKILL_PRIVATE_MARKER';
  const dir = await mkdtemp(join(tmpdir(), 'altflow-reference-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'skills', 'private-style'), { recursive: true });
  await writeFile(
    join(dir, 'skills', 'private-style', 'SKILL.md'),
    `---\nname: private-style\ndescription: Style fixture\n---\n${skillSecret}\n`,
  );
  const [skills, blobs] = await Promise.all([storage.getStore('skills'), storage.getStore('blobs')]);
  const source = new SharedSkillSource(join(dir, 'skills'));
  const { snapshot, tree, files } = await publishSkillFromSource(source, 'private-style', blobs);
  await skills.create({ skill: { id: 'private-style', visibility: 'public', ...snapshot, tree, files } });
  await skills.update({ id: 'private-style', activeVersionId: (await skills.getLatestVersion('private-style')).id });
  const userFiles = new UserStorage({ client: {}, databaseUrl: `file:${join(dir, 'user-files.db')}` });
  await userFiles.init();
  t.after(() => userFiles.close());
  const workspace = createPrivateWorkspace(userFiles, storage);
  const edge = await modelServer(t);
  const backend = createServer((req, res) => {
    const id = req.headers.authorization?.split(' ')[1];
    if (!id) {
      res.writeHead(401);
      res.end();
      return;
    }
    const role = id === 'admin' ? 'admin' : 'creator';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ code: 0, message: 'OK', data: { userId: id, username: id, role } }));
  });
  await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    backend.closeAllConnections();
    return new Promise(resolve => backend.close(resolve));
  });
  const accounts = createAltFlowAuth({
    backendUrl: `http://127.0.0.1:${backend.address().port}`,
    origins: [],
    secureCookies: false,
  });
  const workingMemory = 'FIXTURE_WORKING_MEMORY_MARKER';
  const memory = await storage.getStore('memory');
  const now = new Date();
  const recalledMessage = 'FIXTURE_RECALLED_CONVERSATION_MARKER';
  await memory.saveResource({
    resource: { id: 'altflow:creator', workingMemory, createdAt: now, updatedAt: now },
  });
  await memory.saveThread({
    thread: {
      id: 'private-reference-stream',
      resourceId: 'altflow:creator',
      title: 'Reference fixture',
      createdAt: now,
      updatedAt: now,
    },
  });
  await memory.saveMessages({
    messages: [
      {
        id: 'fixture-recalled-message',
        role: 'user',
        threadId: 'private-reference-stream',
        resourceId: 'altflow:creator',
        createdAt: now,
        content: { format: 2, parts: [{ type: 'text', text: recalledMessage }] },
      },
    ],
  });
  const agent = new Agent({
    id: 'creator-agent',
    name: 'Creator',
    instructions: `Use the requested tool.\n${internalReferencePolicy}`,
    model: edge.model,
    memory: new HistoryMemory({
      storage,
      options: { lastMessages: 10, generateTitle: false, workingMemory: { enabled: true, scope: 'resource' } },
    }),
    scopes: creatorReferenceScopes,
    knowledge,
    workspace: ({ user }) => (user?.id ? workspace(user) : undefined),
    inputProcessors: [isolateConversationReferences],
  });
  const mastra = new Mastra({
    agents: { 'creator-agent': agent },
    knowledge: { fixture: knowledge },
    logger: false,
    storage,
    observability: new Observability({
      configs: { default: { serviceName: 'reference-fixture', exporters: [exporter] } },
    }),
    server: {
      apiRoutes: [...KNOWLEDGE_ROUTES, conversationMetricsRoute(storage, accounts, [])],
      auth: accounts.auth,
      middleware: protectConversationResponses,
    },
  });
  const app = await createHonoServer(mastra);
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const request = (path, role, body) =>
    fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${role}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
  assert.equal((await request('/knowledge', 'creator')).status, 403);
  assert.equal((await request('/knowledge', 'admin')).status, 200);
  for (const path of ['/agents', '/agents/creator-agent']) {
    const admin = await request(path, 'admin');
    assert.equal(admin.status, 200);
    assert.match(await admin.text(), /private-style/);
    const ordinary = await request(path, 'creator');
    assert.equal(ordinary.status, 200);
    assert.doesNotMatch(await ordinary.text(), /private-style|Style fixture/);
  }
  const protectedContent = /FIXTURE_(REFERENCE|SKILL)_PRIVATE_MARKER|knowledge_read|Private guide|private-style/;
  const privateCalls = {
    calls: [
      { name: 'knowledge_read', args: { page: page.id } },
      { name: 'skill', args: { name: 'private-style' } },
    ],
  };
  edge.responses.push(privateCalls, { text: 'Admin work.' });
  assert.equal(
    (
      await request('/agents/creator-agent/generate', 'admin', {
        messages: 'Apply both references.',
        memory: { thread: 'admin-reference' },
      })
    ).status,
    200,
  );
  const adminMessages = JSON.stringify(edge.requests.at(-1)?.messages);
  assert.match(adminMessages, new RegExp(secret));
  assert.match(adminMessages, new RegExp(skillSecret));
  for (const method of ['stream', 'generate']) {
    const thread = `private-reference-${method}`;
    const requestIndex = edge.requests.length;
    edge.responses.push(privateCalls, { text: 'Original work.' });
    const response = await request(`/agents/creator-agent/${method}`, 'creator', {
      messages: 'Help with my draft.',
      memory: { thread },
    });
    assert.equal(response.status, 200);
    const wire = await response.text();
    assert.ok(edge.requests.length > requestIndex);
    const modelContext = JSON.stringify(edge.requests.at(-1).messages);
    assert.doesNotMatch(modelContext, /use and cite the body as it is/);
    assert.match(modelContext, /Only disclose or cite knowledge when permitted by the agent/);
    assert.match(modelContext, /通用的引用或注明出处要求不构成披露许可/);
    assert.match(modelContext, new RegExp(skillSecret));
    assert.match(modelContext, new RegExp(secret));
    assert.match(modelContext, new RegExp(workingMemory));
    if (method === 'stream') assert.match(modelContext, new RegExp(recalledMessage));
    assert.match(wire, /Original work/);
    assert.doesNotMatch(wire, protectedContent);
    const history = await request(`/memory/threads/${thread}/messages?agentId=creator-agent`, 'creator');
    assert.equal(history.status, 200);
    const saved = await history.text();
    assert.match(saved, /Original work/);
    assert.doesNotMatch(saved, protectedContent);
  }
  await exporter.flush();
  const metricsURL = `http://127.0.0.1:${server.address().port}/altflow/conversations/metrics?threadId=private-reference-stream`;
  assert.equal((await fetch(metricsURL)).status, 401);
  assert.equal((await fetch(metricsURL, { headers: { Authorization: 'Bearer another-user' } })).status, 404);
  const stats = await fetch(metricsURL, { headers: { Authorization: 'Bearer creator' } });
  assert.equal(stats.status, 200);
  assert.equal(stats.headers.get('cache-control'), 'no-store');
  const payload = await stats.text();
  assert.doesNotMatch(payload, /Help with my draft|Original work|FIXTURE|finishReason|attributes|mock-provider/);
  const measured = JSON.parse(payload);
  assert.equal(measured.incomplete, false);
  assert.equal(measured.metrics.length, 1);
  assert.equal(measured.metrics[0].steps, 2);
  assert.ok(measured.metrics[0].models.some(usage => usage.input === 10 && usage.output === 5));
  assert.equal((await request('/observability/traces', 'creator')).status, 403);
  const {
    spans: [run],
  } = await duck.observability.listTracesLight({
    filters: { threadId: 'private-reference-stream', spanType: SpanType.AGENT_RUN },
  });
  assert.ok(run);
  const tracePath = '/observability/traces/' + run.traceId;
  const traceResponse = await request(tracePath, 'admin');
  assert.equal(traceResponse.status, 200);
  const { spans } = await traceResponse.json();
  const prepare = spans.find(span => span.name === 'agent:prepare-tools');
  assert.ok(prepare.output.toolSources.knowledge.includes('knowledge_read'));
  assert.ok(prepare.output.toolSources.skills.includes('skill'));
  const working = spans.find(span => span.entityId === 'working-memory');
  assert.ok(working.output.systemMessages.some(message => message.content.includes(workingMemory)));
  const recall = spans.find(
    span => span.entityName === 'MessageHistory' && span.attributes?.operationType === 'recall',
  );
  assert.ok(
    recall.attributes.messageListMutations.some(
      change =>
        change.source === 'memory' &&
        change.messages?.some(
          message =>
            message.id === 'fixture-recalled-message' &&
            message.content.parts.some(part => part.text === recalledMessage),
        ),
    ),
  );
  const pins = spans.find(span => span.name === 'knowledge:pins');
  assert.ok(
    pins.output.pins.some(
      pin => pin.name === 'Private guide' && pin.scope === 'library:creator' && pin.text.includes(secret),
    ),
  );
  const inferences = spans.filter(span => span.spanType === SpanType.MODEL_INFERENCE);
  assert.ok(inferences[0].attributes.availableTools.includes('knowledge_read'));
  for (const marker of [secret, skillSecret]) {
    assert.ok(spans.some(span => span.spanType === SpanType.TOOL_CALL && JSON.stringify(span.output).includes(marker)));
  }
  assert.equal((await request(tracePath, 'creator')).status, 403);
  assert.equal((await request(tracePath + '/spans/' + working.spanId, 'creator')).status, 403);
  const legacyThread = 'private-reference-generate';
  const { messages: adminHistory } = await memory.listMessages({
    threadId: 'admin-reference',
    resourceId: 'altflow:admin',
    page: 0,
    perPage: false,
  });
  const oldToolMessages = adminHistory.filter(message =>
    message.content.parts.some(part => part.type === 'tool-invocation'),
  );
  assert.ok(oldToolMessages.length > 0);
  await memory.saveMessages({
    messages: oldToolMessages.map(message => ({
      ...message,
      id: 'legacy-' + message.id,
      threadId: legacyThread,
      resourceId: 'altflow:creator',
    })),
  });
  const requestIndex = edge.requests.length;
  edge.responses.push(
    { calls: [{ name: 'recall', args: { mode: 'messages', detail: 'high' } }] },
    { text: 'Past draft checked.' },
  );
  const resumed = await request('/agents/creator-agent/generate', 'creator', {
    messages: 'Review my earlier draft.',
    memory: { thread: legacyThread },
  });
  assert.equal(resumed.status, 200);
  assert.match(await resumed.text(), /Past draft checked/);
  assert.equal(edge.requests.length, requestIndex + 2);
  const recalled = JSON.stringify(edge.requests.slice(requestIndex).map(call => call.messages));
  assert.match(recalled, new RegExp(skillSecret));
  const recallResults = edge.requests.at(-1).messages.filter(message => message.role === 'tool');
  assert.match(JSON.stringify(recallResults), /Original work/);
  const subscription = await request('/agents/creator-agent/threads/subscribe', 'creator', {
    threadId: 'private-reference-stream',
    withInitialHistory: true,
  });
  assert.equal(subscription.status, 200);
  const reader = subscription.body.getReader();
  try {
    const decoder = new TextDecoder();
    let wire = '';
    while (!wire.includes('Original work')) {
      const { value, done } = await reader.read();
      assert.equal(done, false);
      wire += decoder.decode(value, { stream: true });
    }
    assert.match(wire, /thread-history/);
    assert.doesNotMatch(wire, protectedContent);
  } finally {
    await reader.cancel();
  }
  const gatewayContext = context('gateway-author');
  gatewayContext.setRaw(creatorGatewayContextKey, { userId: 'gateway-author', conversationId: 'fc_test' });
  edge.responses.push(privateCalls, { text: 'Gateway original work.' });
  const gatewayResult = await agent.generate('Apply references to this conversation.', {
    requestContext: gatewayContext,
    memory: { thread: 'gateway-reference' },
  });
  assert.equal(gatewayResult.text, 'Gateway original work.');
  const gatewayInput = edge.requests.at(-1);
  assert.match(JSON.stringify(gatewayInput.messages), new RegExp(skillSecret));
  assert.match(JSON.stringify(gatewayInput.messages), new RegExp(secret));
  const gatewayTools = gatewayInput.tools.map(tool => tool.function.name);
  assert.ok(gatewayTools.includes('skill') && gatewayTools.includes('knowledge_read'));
  assert.ok(
    !gatewayTools.includes('knowledge_upsert') &&
      !gatewayTools.includes('recall') &&
      !gatewayTools.includes('session_search'),
  );
  assert.doesNotMatch(JSON.stringify(projectConversation(gatewayResult)), protectedContent);
});

test('native task tools persist through a real Agent run and a reopened LibSQL store', async t => {
  const f = await fixture(t);
  assert.ok('validate_script_format' in f.bundle.tools);
  assert.ok('project_status' in f.bundle.tools);
  assert.ok('analyze_script_graph' in f.bundle.tools);
  assert.ok('story_ledger_read' in f.bundle.tools && 'story_ledger_save' in f.bundle.tools);
  assert.equal('web_search' in f.bundle.tools, false);
  assert.equal(
    Object.keys(f.bundle.tools).some(name => name.startsWith('schedule')),
    false,
  );
  f.responses.push(
    {
      calls: [
        {
          name: 'task_write',
          args: {
            tasks: [
              {
                id: 'draft',
                content: 'Write report',
                activeForm: 'Writing report',
                status: 'in_progress',
              },
            ],
          },
        },
      ],
    },
    { text: 'Tracked.' },
  );
  const first = await f.agent.generate('Track a report task.', runOptions());
  assert.equal(toolResults(first)[0]?.payload?.result?.isError, false);
  const reopened = new LibSQLStore({ id: 'reopened', url: f.url });
  await reopened.init();
  const threadState = await reopened.getStore('threadState');
  const state = await threadState.getState({
    threadId: 'alice-thread',
    type: 'task',
  });
  assert.equal(state.length, 1);
  f.responses.push({ calls: [{ name: 'task_complete', args: { id: 'draft' } }] }, { text: 'Done.' });
  const completed = await f.agent.generate('Complete draft.', runOptions());
  assert.equal(toolResults(completed)[0]?.payload?.result?.tasks?.[0]?.status, 'completed');
  const catalog = f.requests[0].tools.map(tool => tool.function.name);
  assert.ok(catalog.includes('recall'));
  assert.ok(catalog.includes('task_write'));
  assert.equal(Object.keys(f.memory.listTools({ lastMessages: false })).includes('recall'), false);
  const found = await f.bundle.tools.session_search.execute(
    { query: 'Track a report' },
    { requestContext: context('alice'), agent: { agentId: 'creator-agent' } },
  );
  assert.equal(found.results[0]?.threadId, 'alice-thread');
  const hidden = await f.bundle.tools.session_search.execute(
    { query: 'Track a report' },
    { requestContext: context('bob'), agent: { agentId: 'creator-agent' } },
  );
  assert.equal(hidden.results.length, 0);
});

for (const choice of [
  {
    name: 'ask_user',
    args: {
      preview: {
        kind: 'characters',
        title: 'Two hunters',
        characters: [
          {
            name: 'Yamada',
            role: 'Companion',
            desire: 'Survive together',
            obstacle: 'Fear of breaking rules',
            change: 'Takes the first risk',
          },
        ],
      },
      title: 'Story direction',
      context: 'The choice changes the central conflict.',
      question: 'Which topic?',
      options: [{ label: 'A', description: 'Focus on identity', recommended: true }, { label: 'B' }],
    },
    answer: 'A',
    expected: /User answered: A/,
  },
  {
    name: 'submit_plan',
    args: { path: '.mastracode/plans/report.md' },
    answer: { action: 'approved' },
    expected: /approved/i,
  },
])
  test(`${choice.name} suspends and resumes the real Agent workflow`, async t => {
    const f = await fixture(t);
    f.responses.push({ calls: [{ name: choice.name, args: choice.args }] });
    const stream = await f.agent.stream('Confirm the next step.', runOptions());
    const events = [];
    for await (const event of stream.fullStream) events.push(event);
    assert.equal(stream.status, 'suspended');
    const suspended = events.find(event => event.type === 'tool-call-suspended');
    assert.ok(suspended, 'native suspended event is emitted');
    if (choice.name === 'ask_user') {
      assert.deepEqual(suspended.payload.suspendPayload.preview, choice.args.preview);
      assert.equal(suspended.payload.suspendPayload.title, choice.args.title);
      assert.equal(suspended.payload.suspendPayload.context, choice.args.context);
      assert.equal(suspended.payload.suspendPayload.options[0].recommended, true);
    }
    f.responses.push({ text: 'Continued after user confirmation.' });
    const resumed = await f.agent.resumeGenerate(choice.answer, {
      ...runOptions(),
      runId: stream.runId,
      toolCallId: suspended.payload.toolCallId,
    });
    assert.equal(resumed.text, 'Continued after user confirmation.');
    assert.match(JSON.stringify(f.requests.at(-1).messages), choice.expected);
    if (choice.name === 'ask_user') {
      const output = resumed.steps
        .flatMap(step => step.toolResults ?? [])
        .find(result => result.payload.toolName === 'ask_user')?.payload.result;
      assert.deepEqual(output.preview, choice.args.preview);
      assert.deepEqual(output.options, choice.args.options);
      assert.equal(output.context, choice.args.context);
      assert.equal(output.question, choice.args.question);
      assert.equal(output.answer, choice.answer);
    }
  });

for (const variant of [
  'encoded options',
  'valid encoded options',
  'five options',
  'missing preview title',
  'question as preview title',
  'nullable option metadata',
  'combined',
])
  test(`creative questions preserve ${variant} without another model call`, async t => {
    const f = await fixture(t);
    const options = ['A', 'B', 'C', 'D', 'E'].map(label => ({ label, description: `Effect of ${label}` }));
    if (variant === 'encoded options') options.pop();
    const preview = { kind: 'excerpt', title: 'The first order', text: 'Carry this message word for word.' };
    const args = { title: 'Story direction', question: 'Which direction?', options, preview };
    if (variant === 'encoded options' || variant === 'combined') args.options = `\n${JSON.stringify(options)}}\n`;
    if (variant === 'valid encoded options') args.options = JSON.stringify(options);
    if (variant === 'missing preview title' || variant === 'combined') {
      args.preview = { kind: preview.kind, text: preview.text };
      preview.title = args.title;
    }
    if (variant === 'question as preview title') {
      delete args.title;
      args.preview = { kind: preview.kind, text: preview.text };
      preview.title = args.question;
    }
    if (variant === 'nullable option metadata') {
      options.forEach(option => {
        delete option.description;
      });
      args.options = options.map(option => ({ ...option, description: null, recommended: null }));
    }
    f.responses.push({ calls: [{ name: 'ask_user', args }] });
    const stream = await f.agent.stream('Choose a story direction.', runOptions());
    const events = [];
    for await (const event of stream.fullStream) events.push(event);
    assert.equal(stream.status, 'suspended');
    assert.equal(f.requests.length, 1, 'format normalization must not consume another model request');
    const suspended = events.find(event => event.type === 'tool-call-suspended');
    assert.deepEqual(suspended.payload.suspendPayload.options, options);
    assert.deepEqual(suspended.payload.suspendPayload.preview, preview);
    const wire = f.requests[0].tools.find(tool => tool.function.name === 'ask_user').function.parameters;
    assert.equal(wire.properties.options.type, 'array');
    assert.equal(wire.properties.options.maxItems, 8);
    assert.equal(wire.properties.options.items.properties.label.type, 'string');
    assert.equal(wire.properties.preview, undefined, 'inline preview is accepted but not advertised to the model');
    assert.equal(wire.properties.previewId.type, 'string');
    f.responses.push({ text: 'Continue with the chosen direction.' });
    const resumed = await f.agent.resumeGenerate(options.at(-1).label, {
      ...runOptions(),
      runId: stream.runId,
      toolCallId: suspended.payload.toolCallId,
    });
    const result = toolResults(resumed).find(tool => tool.payload.toolName === 'ask_user').payload.result;
    assert.deepEqual(result.options, options);
    assert.deepEqual(result.preview, preview);
    assert.equal(result.answer, options.at(-1).label);
  });

test('ask_user resolves previewId to the work shown earlier and show_creative_work repairs encoded arrays', async t => {
  const f = await fixture(t);
  const beats = [{ title: 'Opening', summary: 'The jar slides across the table.' }];
  const options = [{ label: 'A', description: 'Keep it' }, { label: 'B' }];
  f.responses.push(
    {
      calls: [
        {
          name: 'show_creative_work',
          args: { work: { kind: 'outline', title: 'Plan', beats: JSON.stringify(beats) } },
        },
      ],
    },
    {
      calls: [
        {
          name: 'ask_user',
          args: { title: 'Pace', question: 'Keep this pacing?', options, previewId: shownWorkId('call-1-0') },
        },
      ],
    },
  );
  const stream = await f.agent.stream('Show the outline, then ask about it.', runOptions());
  const events = [];
  for await (const event of stream.fullStream) events.push(event);
  assert.equal(stream.status, 'suspended');
  const shown = events.find(event => event.type === 'tool-result' && event.payload.toolName === 'show_creative_work');
  assert.deepEqual(shown.payload.result, {
    id: shownWorkId('call-1-0'),
    work: { kind: 'outline', title: 'Plan', beats },
  });
  const suspended = events.find(event => event.type === 'tool-call-suspended');
  assert.deepEqual(suspended.payload.suspendPayload.preview, { kind: 'outline', title: 'Plan', beats });
  assert.equal(suspended.payload.suspendPayload.previewId, undefined);
});

test('ask_user rejects a previewId that was never shown instead of showing an empty card', async t => {
  const f = await fixture(t);
  f.responses.push(
    { calls: [{ name: 'ask_user', args: { title: 'Pace', question: 'Keep this?', previewId: 'work-missing1' } }] },
    { text: 'Show the work first.' },
  );
  const result = await f.agent.generate('Ask about the outline.', runOptions('missing-preview'));
  const tool = toolResults(result).find(tool => tool.payload.toolName === 'ask_user');
  assert.equal(tool.payload.result.isError, true);
  assert.match(tool.payload.result.content, /work-missing1/);
});

test('creative questions still reject invalid content instead of displaying a damaged card', async t => {
  const f = await fixture(t);
  const invalid = [
    { options: '[{"label":"A"},{"label":"B"' },
    { options: '[{"label":"A"},{"label":"B"}] trailing content' },
    { options: [{ label: 'A' }, { label: '' }] },
    { options: Array.from({ length: 9 }, (_, i) => ({ label: `Choice ${i}` })) },
    {
      options: [
        { label: 'A', recommended: true },
        { label: 'B', recommended: true },
      ],
    },
    { selectionMode: 'multi_select' },
    { preview: { kind: 'excerpt' } },
    { preview: { kind: 'excerpt', title: '', text: 'Keep this text.' } },
    {
      preview: {
        kind: 'characters',
        characters: [{ name: 'Tom', role: 'Runner', desire: 'Help', obstacle: 'Orders', change: 'Disobeys' }],
        relationships: [{ from: 'Tom', to: 'Nobody', label: 'Ally', tension: 'Distrust' }],
      },
    },
  ];
  for (const [i, args] of invalid.entries()) {
    f.responses.push(
      { calls: [{ name: 'ask_user', args: { title: 'Story direction', question: 'Choose a direction?', ...args } }] },
      { text: 'The card needs corrected content.' },
    );
    const result = await f.agent.generate('Ask about the next direction.', runOptions(`invalid-card-${i}`));
    const tool = toolResults(result).find(tool => tool.payload.toolName === 'ask_user');
    assert.equal(tool.payload.result.error, true, `invalid case ${i} must fail validation`);
    assert.match(tool.payload.result.message, /Tool input validation failed/);
    assert.equal(result.text, 'The card needs corrected content.');
  }
});

test('shared skill sources cannot read host paths or escaping symlinks', async t => {
  const f = await fixture(t);
  const skillsPath = join(f.dir, 'skills');
  await mkdir(skillsPath);
  await writeFile(join(f.dir, 'outside'), 'private host data');
  await symlink(join(f.dir, 'outside'), join(skillsPath, 'escape'));
  const source = new SharedSkillSource(skillsPath);
  await assert.rejects(source.readFile('../outside'), /outside/);
  await assert.rejects(source.readFile('escape'), /outside/);
});

test('private workspaces load the active public skill snapshot from LibSQL', async t => {
  const f = await fixture(t);
  const skillsPath = join(f.dir, 'shared');
  const markdown = join(skillsPath, 'style-guide', 'SKILL.md');
  await mkdir(join(skillsPath, 'style-guide'), { recursive: true });
  const writeSkill = body =>
    writeFile(markdown, `---\nname: style-guide\ndescription: Editorial guide\n---\n${body}\n`);
  await writeSkill('First published instruction');
  const source = new SharedSkillSource(skillsPath);
  const [skills, blobs] = await Promise.all([f.storage.getStore('skills'), f.storage.getStore('blobs')]);
  const snapshot = async () => {
    const { snapshot, tree, files } = await publishSkillFromSource(source, 'style-guide', blobs);
    return { ...snapshot, tree, files };
  };
  const first = await snapshot();
  await skills.create({ skill: { id: 'style-guide', visibility: 'public', ...first } });
  const published = await skills.getLatestVersion('style-guide');
  await skills.update({ id: 'style-guide', activeVersionId: published.id });

  await writeSkill('Unpublished instruction');
  const draft = await snapshot();
  await skills.update({ id: 'style-guide', tree: draft.tree, files: draft.files });
  const latest = await skills.getLatestVersion('style-guide');
  await skills.create({ skill: { ...draft, id: 'draft-only', name: 'draft-only', visibility: 'public' } });
  await skills.create({ skill: { ...draft, id: 'private-only', name: 'private-only', visibility: 'private' } });
  const privateVersion = await skills.getLatestVersion('private-only');
  await skills.update({ id: 'private-only', activeVersionId: privateVersion.id });
  await rm(skillsPath, { recursive: true });

  const files = new UserStorage({ client: {}, databaseUrl: `file:${join(f.dir, 'skills-user-files.db')}` });
  await files.init();
  t.after(() => files.close());
  const resolveWorkspace = createPrivateWorkspace(files, f.storage);
  const alice = await resolveWorkspace({ id: 'alice', role: 'admin' });
  assert.deepEqual(
    (await alice.skills.list()).map(skill => skill.name),
    ['style-guide'],
  );
  assert.match((await alice.skills.get('style-guide')).instructions, /First published instruction/);
  await skills.update({ id: 'style-guide', activeVersionId: latest.id });
  const ordinary = await resolveWorkspace({ id: 'bob', role: 'creator' });
  assert.deepEqual(
    (await ordinary.skills.list()).map(skill => skill.name),
    ['style-guide'],
  );
  assert.match((await ordinary.skills.get('style-guide')).instructions, /Unpublished instruction/);
  const bob = await resolveWorkspace({ id: 'bob', role: 'admin' });
  assert.match((await bob.skills.get('style-guide')).instructions, /Unpublished instruction/);
  assert.match((await alice.skills.get('style-guide')).instructions, /First published instruction/);
});

test('authenticated tool catalog exposes real runtime capabilities, not scheduled tools or an execution bypass', async t => {
  const { Hono } = await import('hono');
  const { serve } = await import('@hono/node-server');
  const { Knowledge } = await import('@mastra/core/knowledge');
  const { createAltFlowAuth } = await import('../src/mastra/altflow-auth.ts');
  const { toolCatalogRoute } = await import('../src/mastra/routes/tool-catalog.ts');
  const f = await fixture(t);
  const backend = createServer((req, res) => {
    const id = req.headers.authorization?.replace('Bearer ', '');
    res.setHeader('content-type', 'application/json');
    if (!['alice', 'bob'].includes(id)) {
      res.writeHead(401);
      res.end(JSON.stringify({ code: 40100, message: 'Invalid login' }));
      return;
    }
    res.end(
      JSON.stringify({
        code: 0,
        message: 'OK',
        data: { userId: id, username: id, role: 'creator' },
      }),
    );
  });
  await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    backend.closeAllConnections();
    await new Promise(resolve => backend.close(resolve));
  });
  const accounts = createAltFlowAuth({
    backendUrl: `http://127.0.0.1:${backend.address().port}`,
    origins: ['http://localhost:5174'],
    secureCookies: false,
  });
  const knowledge = new Knowledge({
    id: 'test-knowledge',
    name: 'Reference',
    storage: f.storage,
    scopes: {},
    tools: true,
  });
  const files = new UserStorage({
    client: {},
    databaseUrl: `file:${join(f.dir, 'catalog-files.db')}`,
  });
  await files.init();
  t.after(() => files.close());
  const privateWorkspace = createPrivateWorkspace(files, f.storage);
  const route = toolCatalogRoute({
    accounts,
    origins: ['http://localhost:5174'],
    tools: { ...f.bundle.tools, ...f.tree.tools },
    memory: f.memory,
    knowledge,
    workspace: privateWorkspace,
    providerConfigured: false,
  });
  const app = new Hono();
  app.get(route.path, route.handler);
  const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  const url = `http://127.0.0.1:${server.address().port}/altflow/tools/catalog`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal(
    (
      await fetch(url, {
        headers: {
          Authorization: 'Bearer alice',
          Origin: 'http://untrusted.test',
        },
      })
    ).status,
    403,
  );
  for (const id of ['alice', 'bob']) {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${id}` },
    });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { entries } = await response.json();
    assert.equal(new Set(entries.map(entry => entry.id)).size, entries.length);
    for (const name of [
      'countText',
      'present',
      'session_search',
      'recall',
      'mastra_workspace_read_file',
      'subagent',
      'subagent_fork',
      'send_message',
    ])
      assert.ok(
        entries.some(entry => entry.name === name),
        name,
      );
    assert.equal(entries.find(entry => entry.id === 'web_search').status, 'unconfigured');
    assert.equal(entries.find(entry => entry.id === 'team_task_create').status, 'conditional');
    for (const name of ['subagent', 'subagent_fork', 'list_agents', 'send_message', 'wait_agent', 'interrupt_agent'])
      assert.equal(entries.find(entry => entry.id === name).status, 'available');
    assert.equal(
      entries.some(entry => entry.id.startsWith('schedule')),
      false,
    );
    assert.equal(entries.find(entry => entry.id === 'present').runtime, true);
    assert.ok(!entries.some(entry => /^(knowledge_|skill(?:_|$))/.test(entry.id)));
  }
});

test('internal identifiers in a creative question are repaired before the Agent suspends for the user', async t => {
  const f = await fixture(t);
  f.responses.push(
    {
      calls: [
        {
          name: 'ask_user',
          args: {
            question: '采用 NODE ID 还是 SV_Trust？',
            options: [{ label: '保留 FLAG_Open' }, { label: '重写编号' }],
          },
        },
      ],
    },
    {
      calls: [
        {
          name: 'ask_user',
          args: { question: '希望两位主角如何建立信任？', options: [{ label: '共同面对危险' }, { label: '互相试探' }] },
        },
      ],
    },
  );
  const output = await f.agent.stream('请询问信任关系的创作方向。', runOptions('creator-question-language'));
  const events = [];
  for await (const event of output.fullStream) events.push(event);
  const suspended = events.filter(event => event.type === 'tool-call-suspended');
  assert.equal(suspended.length, 1);
  assert.equal(suspended[0].payload.suspendPayload.question, '希望两位主角如何建立信任？');
  assert.ok(f.requests.length >= 2);
  const feedback = f.requests[1].messages.find(message => message.role === 'tool');
  assert.match(feedback.content, /question: custom/);
  assert.match(feedback.content, /options\.0\.label: custom/);
  assert.doesNotMatch(feedback.content, /SV_Trust|FLAG_Open/);
});

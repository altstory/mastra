import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ALTFLOW_ACCOUNT_RESOURCE_KEY } from '@mastra/altflow-tools';
import { Agent, createSignal } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { MASTRA_RESOURCE_ID_KEY } from '@mastra/core/request-context';
import { LibSQLStore, LibSQLVector } from '@mastra/libsql';
import { creativeMemoryProcessor } from '../src/mastra/agents/creative-memory-processor.ts';
import { CreatorMemory } from '../src/mastra/agents/creator-memory.ts';
import { DisabledRecallMemory } from '../src/mastra/agents/disabled-recall-memory.ts';
import { HistoryMemory } from '../src/mastra/agents/history-memory.ts';
import { isolateConversationReferences } from '../src/mastra/agents/reference-visibility.ts';
import { configureContextMemory, CREATOR_MEMORY_OPTIONS } from '../src/mastra/context-memory.ts';
import { creatorGatewayContextKey } from '../src/mastra/creator-gateway-auth.ts';
import { accountMemory } from '../src/mastra/services/account-memory.ts';
import { AccountPreferences } from '../src/mastra/services/account-preferences.ts';
import { ConversationProjects } from '../src/mastra/services/conversation-projects.ts';
import { CreativeMemoryStore } from '../src/mastra/services/creative-memory.ts';
import { setup as fileStorage } from './storage-fixture.mjs';
import { context, modelServer } from './tool-fixture.mjs';

const embedder = {
  specificationVersion: 'v2',
  provider: 'fixture',
  modelId: 'constant',
  maxEmbeddingsPerCall: 16,
  supportsParallelCalls: true,
  doEmbed: async ({ values }) => ({ embeddings: values.map(() => [1, 0, 0, 0]) }),
};

for (const mode of ['stream', 'generate']) {
  test(`${mode}: a new conversation starts without the old conversation's pending choices`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'altflow-recall-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const storage = new LibSQLStore({ id: 'recall', url: `file:${join(dir, 'memory.db')}` });
    const vector = new LibSQLVector({ id: 'recall-vectors', url: `file:${join(dir, 'vectors.db')}` });
    const edge = await modelServer(t);
    const memory = new CreatorMemory({
      storage,
      vector,
      embedder,
      options: { ...CREATOR_MEMORY_OPTIONS, generateTitle: false },
    });
    const agent = new Agent({
      id: 'creator-agent',
      name: 'Creator',
      instructions: 'Reply briefly.',
      model: edge.model,
      memory,
    });
    const resource = 'altflow:alice';
    const transcript = '请在甲和乙之间选一个，我等你回复。';
    const notes = '工作记忆：待确认制作预算';
    const legacyNotes = '旧账号记忆：待确定另一部作品的结局';
    const ask = async (thread, messages) => {
      const start = edge.requests.length;
      const response = await agent[mode](messages, { memory: { thread, resource }, maxSteps: 3 });
      await response.text;
      return JSON.stringify(edge.requests.slice(start).flatMap(call => call.messages));
    };

    await storage.init();
    const store = await storage.getStore('memory');
    const now = new Date();
    await store.saveResource({
      resource: { id: resource, workingMemory: legacyNotes, createdAt: now, updatedAt: now },
    });
    edge.responses.push(
      { calls: [{ name: 'updateWorkingMemory', args: { memory: `# 创作进度\n${notes}` } }] },
      { text: transcript },
    );
    await ask('thread-a', '帮我定一个故事方案，制作预算还没有定。');
    assert.match(await memory.getWorkingMemory({ threadId: 'thread-a', resourceId: resource }), /待确认制作预算/);
    await memory.settled({ threadId: 'thread-a', resourceId: resource });

    const fresh = await ask('thread-b', '你好，你是什么模型？');
    assert.deepEqual(
      [transcript, notes, legacyNotes].filter(text => fresh.includes(text)),
      [],
      'the new conversation must not receive any of the old transcript or working notes',
    );
    const continued = await ask('thread-a', '我们继续。');
    assert.ok(continued.includes(transcript));
    assert.ok(continued.includes(notes));
    assert.ok(!continued.includes(legacyNotes));
  });

  test(`${mode}: confirmed preferences travel with the author, project facts stay in the selected project and candidates stay local`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'altflow-creative-memory-'));
    const storage = new LibSQLStore({ id: 'creative', url: `file:${join(dir, 'messages.db')}` });
    await storage.init();
    const messages = await storage.getStore('memory');
    const projects = new ConversationProjects(`file:${join(dir, 'projects.db')}`, messages);
    const preferences = new AccountPreferences(`file:${join(dir, 'preferences.db')}`, messages);
    const database = `file:${join(dir, 'creative.db')}`;
    let store = new CreativeMemoryStore(database);
    await projects.init();
    await preferences.init();
    await store.init();
    const files = await fileStorage(t);
    const edge = await modelServer(t);
    t.after(async () => {
      store.close();
      projects.close();
      preferences.close();
      await storage.close();
      await rm(dir, { recursive: true, force: true });
    });
    for (const id of ['a', 'b', 'c', 'd', 'bob'])
      await messages.saveThread({
        thread: {
          id,
          resourceId: id === 'bob' ? 'altflow:bob' : 'altflow:alice',
          title: id,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      });
    for (const id of ['lynx', 'other'])
      await projects.command('alice', 'altflow:alice', { type: 'create', id, name: id });
    for (const threadId of ['a', 'c'])
      await projects.command('alice', 'altflow:alice', { type: 'move', threadId, projectId: 'lynx' });
    await projects.command('alice', 'altflow:alice', { type: 'move', threadId: 'd', projectId: 'other' });
    const build = () => {
      const memory = new CreatorMemory({
        storage,
        options: { ...CREATOR_MEMORY_OPTIONS, semanticRecall: false, generateTitle: false },
      });
      const creativeMemory = creativeMemoryProcessor({
        store,
        memory: messages,
        projects,
        preferences,
        files: files.store,
      });
      const agent = new Agent({
        id: 'creator-agent',
        name: 'Creator',
        instructions: 'Help the author.',
        model: edge.model,
        memory: accountMemory(
          preferences,
          memory,
          new DisabledRecallMemory({ storage, options: { generateTitle: false } }),
        ),
        inputProcessors: [
          {
            id: 'persist-before-creative-memory',
            processInputStep: async ({ messageList }) => {
              const pending = messageList.drainUnsavedMessages();
              if (pending.length) await messages.saveMessages({ messages: pending });
            },
          },
          creativeMemory,
        ],
        outputProcessors: [creativeMemory],
      });
      new Mastra({ agents: { creator: agent }, storage });
      return agent;
    };
    let agent = build();
    const run = async (thread, text, calls = [], owner = 'alice') => {
      const start = edge.requests.length;
      if (calls.length) edge.responses.push({ calls }, { text: 'Done.' });
      const result = await agent[mode](text, {
        memory: { thread, resource: `altflow:${owner}` },
        requestContext: context(owner),
        maxSteps: 3,
      });
      await result.text;
      return edge.requests.slice(start);
    };
    const remember = args => ({ name: 'remember', args: { revision: 0, status: 'confirmed', ...args } });
    const author = '以后给我反馈时先指出问题，再给建议。';
    const agreement = '确认《山猫轩》做十二集互动漫剧。';
    const fact = '设定 v1 中铃木是山田的姐姐。';
    const userText = [author, agreement, fact].join('\n');
    const first = await run('a', userText, [
      remember({ kind: 'author_preference', key: 'feedback', content: '反馈先指出问题再给建议', evidence: author }),
      remember({ kind: 'project_agreement', key: 'format', content: '山猫轩十二集互动漫剧', evidence: agreement }),
      remember({ kind: 'story_fact', key: 'siblings', content: '铃木是山田的姐姐', version: 'v1', evidence: fact }),
    ]);
    assert.equal(
      (await store.read('alice', 'lynx')).filter(entry => entry.status === 'confirmed' && entry.key !== 'user-name')
        .length,
      3,
    );
    assert.ok(!JSON.stringify(first[0].messages).includes('If information might be referenced again - store it!'));
    await run('a', '还没有选方向。', [
      { name: 'updateWorkingMemory', args: { memory: '# 待用户决定\n选择红色结局还是蓝色结局（未确认）' } },
    ]);

    store.close();
    store = new CreativeMemoryStore(database);
    await store.init();
    agent = build();
    const same = JSON.stringify(await run('c', '这个项目有哪些已确认的约定？'));
    assert.ok(same.includes('山猫轩十二集互动漫剧'));
    assert.ok(same.includes('铃木是山田的姐姐'));
    assert.ok(!same.includes('选择红色结局还是蓝色结局'));
    for (const thread of ['b', 'd', 'brand-new-thread']) {
      const other = JSON.stringify(await run(thread, '你好。'));
      assert.ok(other.includes('反馈先指出问题再给建议'));
      assert.ok(!other.includes('山猫轩十二集互动漫剧'));
      assert.ok(!other.includes('铃木是山田的姐姐'));
    }
    const stranger = JSON.stringify(await run('bob', '你好。', [], 'bob'));
    assert.ok(!stranger.includes('反馈先指出问题再给建议'));
    assert.ok(!stranger.includes('山猫轩十二集互动漫剧'));

    const eventType = 'data-creator-memory-references';
    const savedReferences = async threadId => {
      const result = await messages.listMessages({ threadId, resourceId: 'altflow:alice' });
      return result.messages.flatMap(message => message.content.parts.filter(part => part.type === eventType));
    };
    const bobMessages = await messages.listMessages({ threadId: 'bob', resourceId: 'altflow:bob' });
    const bobReply = bobMessages.messages.findLast(message => message.role === 'assistant');
    assert.deepEqual(bobReply?.content.parts.find(part => part.type === eventType)?.data, []);
    assert.deepEqual(
      (await savedReferences('d')).at(-1)?.data,
      ['反馈先指出问题再给建议'],
      'only the current account and current project can contribute memories',
    );
    const before = (await savedReferences('d')).length;
    const start = edge.requests.length;
    edge.responses.push({ text: '先说问题，再给你建议。' });
    const annotated = await agent[mode]('评价一下这个想法。', {
      memory: { thread: 'd', resource: 'altflow:alice' },
      requestContext: context('alice'),
      maxSteps: 3,
    });
    if (mode === 'stream') {
      const events = [];
      for await (const event of annotated.fullStream) {
        if (event.type === eventType) events.push(event.data);
      }
      assert.deepEqual(events, [['反馈先指出问题再给建议']]);
    }
    assert.equal(await annotated.text, '先说问题，再给你建议。');
    assert.deepEqual(
      (await savedReferences('d')).slice(before).map(part => part.data),
      [['反馈先指出问题再给建议']],
    );

    const calls = edge.requests.slice(start);
    assert.equal(calls.length, 1, 'memory display does not require another model call');
    assert.ok(!calls[0].tools?.some(tool => tool.function.name === 'report_memory_references'));

    await run('c', '我还没决定。', [
      remember({
        kind: 'project_agreement',
        key: 'unconfirmed',
        content: '采用红色结局',
        evidence: '用户已确认采用红色结局',
      }),
      remember({
        kind: 'project_agreement',
        key: 'candidate',
        status: 'candidate',
        content: '采用蓝色结局',
        evidence: '我还没决定。',
      }),
      remember({ kind: 'story_fact', key: 'no-version', content: '角色年龄二十岁', evidence: '我还没决定。' }),
    ]);
    assert.equal((await store.read('alice', 'lynx')).length, 3);
    await run('b', '确认做十集。', [
      remember({ kind: 'project_agreement', key: 'unbound', content: '十集', evidence: '确认做十集。' }),
    ]);
    assert.equal((await store.read('alice')).length, 1);

    await run('c', '更正，山猫轩改为八集。', [
      remember({
        kind: 'project_agreement',
        key: 'format',
        revision: 1,
        content: '山猫轩八集互动漫剧',
        evidence: '更正，山猫轩改为八集。',
      }),
    ]);
    await run('c', '确认做十集。', [
      remember({
        kind: 'project_agreement',
        key: 'format',
        revision: 1,
        content: '山猫轩十集',
        evidence: '确认做十集。',
      }),
    ]);
    assert.equal(
      (await store.read('alice', 'lynx')).find(entry => entry.key === 'format').content,
      '山猫轩八集互动漫剧',
    );
    await projects.command('alice', 'altflow:alice', { type: 'move', threadId: 'c', projectId: 'other' });
    // Check injected state, since the moved conversation still has its own historical messages.
    const moved = await run('c', '当前项目有哪些约定？');
    const system = moved[0].messages
      .filter(message => message.role === 'system')
      .map(message => message.content)
      .join('\n');
    assert.ok(!system.includes('山猫轩八集互动漫剧'));

    await files.store.write('alice', '/constitution.md', Buffer.from('v1 approved rule'));
    await run('a', '确认本项目采用这份宪法的逻辑一致性原则，版本 v1。', [
      remember({
        kind: 'project_agreement',
        key: 'constitution',
        content: '场景因果必须自洽',
        version: 'v1',
        document: '/constitution.md',
        evidence: '确认本项目采用这份宪法的逻辑一致性原则，版本 v1。',
      }),
    ]);
    assert.equal(
      (await store.read('alice', 'lynx')).find(entry => entry.key === 'constitution').document.path,
      '/constitution.md',
    );
    await files.store.write('alice', '/constitution.md', Buffer.from('v2 changed rule'));
    await projects.command('alice', 'altflow:alice', { type: 'move', threadId: 'c', projectId: 'lynx' });
    const changed = (await run('c', '读取现在的项目约定。'))[0].messages.filter(message => message.role === 'system');
    assert.ok(JSON.stringify(changed).includes('source_changed'));
    assert.ok(!JSON.stringify(changed).includes('场景因果必须自洽'));

    await run('a', '这条临时约定现已过期。', [
      remember({
        kind: 'project_agreement',
        key: 'expired',
        content: '过期的试作期约定',
        expiresAt: '2000-01-01T00:00:00Z',
        evidence: '这条临时约定现已过期。',
      }),
    ]);
    const expired = (await run('c', '当前有效约定有哪些？'))[0].messages.filter(message => message.role === 'system');
    assert.ok(expired.some(message => message.content.includes('"status":"expired"')));
    assert.ok(!JSON.stringify(expired).includes('过期的试作期约定'));

    await run('b', '忘记我的反馈顺序偏好。', [
      {
        name: 'forget_memory',
        args: {
          kind: 'author_preference',
          key: 'feedback',
          revision: 1,
          evidence: '忘记我的反馈顺序偏好。',
        },
      },
    ]);
    assert.equal((await store.read('alice')).find(entry => entry.key === 'feedback').content, undefined);
    const webRun = async (owner, thread, text, calls = []) => {
      const start = edge.requests.length;
      const resource = 'altflow-creator:' + owner;
      const requestContext = context(owner);
      requestContext.set(MASTRA_RESOURCE_ID_KEY, resource);
      requestContext.setRaw(ALTFLOW_ACCOUNT_RESOURCE_KEY, resource);
      requestContext.setRaw('altflow.creatorGateway', { userId: owner, conversationId: thread.slice(5) });
      if (calls.length) edge.responses.push({ calls }, { text: 'Done.' });
      const result = await agent[mode](createSignal({ type: 'user-message', contents: text }), {
        memory: { thread, resource },
        requestContext,
        maxSteps: 3,
      });
      await result.text;
      return JSON.stringify(edge.requests.slice(start));
    };
    const { creatorQuestionTool } = await import('../src/mastra/tools/creator-question.ts');
    const sourceAgent = agent;
    const askMemory = new CreatorMemory({
      storage,
      options: { ...CREATOR_MEMORY_OPTIONS, semanticRecall: false, generateTitle: false },
    });
    const answerMemory = creativeMemoryProcessor({
      store,
      memory: messages,
      projects,
      preferences,
      files: files.store,
    });
    const questionAgent = new Agent({
      id: 'creator-agent',
      name: 'Creator',
      instructions: 'Remember the answer.',
      model: edge.model,
      memory: askMemory,
      tools: { ask_user: creatorQuestionTool },
      inputProcessors: [answerMemory],
    });
    new Mastra({ agents: { creator: questionAgent }, storage });
    edge.responses.push({ calls: [{ name: 'ask_user', args: { question: '以后按什么规则？' } }] });
    const paused = await questionAgent[mode]('询问我的长期偏好。', {
      memory: { thread: 'a', resource: 'altflow:alice' },
      requestContext: context('alice'),
      maxSteps: 3,
    });
    await paused.text;
    edge.responses.push(
      {
        calls: [
          remember({
            kind: 'author_preference',
            key: 'answered-preference',
            content: '不代写原始设定',
            evidence: '原始设定只写我的原话',
          }),
        ],
      },
      { text: 'Saved.' },
    );
    const resumed = await questionAgent.resumeStream('原始设定只写我的原话', {
      runId: paused.runId,
      toolCallId: (await paused.toolCalls)[0].toolCallId,
      memory: { thread: 'a', resource: 'altflow:alice' },
      requestContext: context('alice'),
    });
    await resumed.text;
    assert.equal(
      (await store.read('alice')).find(entry => entry.key === 'answered-preference')?.content,
      '不代写原始设定',
    );
    edge.responses.push(
      {
        calls: [
          remember({
            kind: 'author_preference',
            key: 'stale-answer',
            content: '不代写原始设定',
            evidence: '原始设定只写我的原话',
          }),
        ],
      },
      { text: 'Not saved.' },
    );
    await (
      await questionAgent[mode]('现在说别的。', {
        memory: { thread: 'a', resource: 'altflow:alice' },
        requestContext: context('alice'),
        maxSteps: 3,
      })
    ).text;
    assert.equal(
      (await store.read('alice')).find(entry => entry.key === 'stale-answer'),
      undefined,
    );

    await store.write('alice', undefined, 1, {
      kind: 'author_preference',
      key: 'answered-preference',
      status: 'deleted',
      source: { threadId: 'a', messageId: 'cleanup', quote: 'forget' },
    });
    agent = sourceAgent;
    const multiline = '文件名增加版本号。\n更新记录对应文件名。\n这些作为长期记忆。';
    await webRun('alice', 'free:multiline', multiline, [
      remember({
        kind: 'author_preference',
        key: 'multiline-rule',
        content: '文件名带版本号并维护更新记录',
        evidence: multiline.replaceAll('\n', '\\n'),
      }),
    ]);
    assert.equal((await store.read('alice')).find(entry => entry.key === 'multiline-rule')?.source.quote, multiline);
    await store.write('alice', undefined, 1, {
      kind: 'author_preference',
      key: 'multiline-rule',
      status: 'deleted',
      source: { threadId: 'free:multiline', messageId: 'cleanup', quote: 'forget' },
    });
    const declaredName = '我叫青榆';
    await webRun('alice', 'free:one', declaredName, [
      remember({ kind: 'author_preference', key: 'user-name', content: '青榆', evidence: declaredName }),
    ]);
    assert.equal((await store.read('alice')).find(entry => entry.key === 'user-name')?.content, '青榆');
    assert.match(await webRun('alice', 'free:two', '你记得我的姓名吗？'), /青榆/);
    assert.doesNotMatch(await webRun('bob', 'free:other', '你记得我的姓名吗？'), /青榆/);
    const declaredStyle = '我以后写剧本都想要简洁有力。';
    await webRun('alice', 'free:one', declaredStyle, [
      remember({ kind: 'author_preference', key: 'writing-style', content: '简洁有力', evidence: declaredStyle }),
    ]);
    for (const thread of ['free:one', 'free:two']) {
      const request = await webRun('alice', thread, '帮我写第二集。');
      assert.match(request, /青榆/);
      assert.match(request, /简洁有力/);
      const history = await messages.listMessages({ threadId: thread, resourceId: 'altflow-creator:alice' });
      const reply = history.messages.findLast(message => message.role === 'assistant');
      assert.deepEqual(reply?.content.parts.findLast(part => part.type === eventType)?.data, ['青榆', '简洁有力']);
    }
    const address = '用户要求以后用「云舟老师」称呼自己，适用于所有对话中的称呼与问候。';
    await store.write('alice', undefined, 0, {
      kind: 'author_preference',
      key: 'preferred-address',
      status: 'confirmed',
      content: address,
      source: { threadId: 'settings', messageId: 'settings-ui', quote: address },
    });
    edge.responses.push({ text: '云舟老师。有什么想做的，直接说。' });
    await webRun('alice', 'free:new', '你该叫我啥啊？');
    const fresh = await messages.listMessages({ threadId: 'free:new', resourceId: 'altflow-creator:alice' });
    const answer = fresh.messages.findLast(message => message.role === 'assistant');
    assert.deepEqual(answer?.content.parts.findLast(part => part.type === eventType)?.data, [
      address,
      '青榆',
      '简洁有力',
    ]);
    await webRun('alice', 'free:one', '这个项目暂定叫松岚。', [
      remember({ kind: 'project_agreement', key: 'work-name', content: '松岚', evidence: '这个项目暂定叫松岚。' }),
    ]);
    assert.doesNotMatch(await webRun('alice', 'free:two', '还记得我在做什么吗？'), /松岚/);
    const outputRule = '每次回复以独立一行「青山」结尾';
    await store.write('alice', undefined, 0, {
      kind: 'author_preference',
      key: 'output-rule',
      status: 'confirmed',
      content: outputRule,
      source: { threadId: 'settings', messageId: 'output-settings', quote: outputRule },
    });
    let firstQuestionSystem;
    edge.setHandler(body => {
      const system = body.messages
        .filter(message => message.role === 'system')
        .map(message => message.content)
        .join('\n');
      firstQuestionSystem = system;
      return { text: '接下来你想往哪个方向走？\n青山' };
    });
    await webRun('alice', 'free:first-question', '请先阅读我上传的剧本，然后问我需要做什么。');
    edge.setHandler(undefined);
    assert.match(
      firstQuestionSystem,
      /已确认的账户沟通偏好适用于每次面向用户的回复，包括新建项目首轮、提问和等待用户选择/,
    );
    assert.ok(firstQuestionSystem.includes(outputRule));
    const firstQuestion = await messages.listMessages({
      threadId: 'free:first-question',
      resourceId: 'altflow-creator:alice',
    });
    const questionReply = firstQuestion.messages.findLast(message => message.role === 'assistant');
    assert.ok(questionReply?.content.parts.findLast(part => part.type === eventType)?.data.includes(outputRule));

    await preferences.write('alice', 'altflow:alice', {
      kind: 'memory',
      id: 'creator-agent',
      patch: { enabled: false },
    });
    const off = await run('a', '你好。');
    assert.ok(!JSON.stringify(off[0].messages).includes('山猫轩八集互动漫剧'));
    assert.ok(
      !off[0].tools?.some(tool => ['remember', 'forget_memory', 'updateWorkingMemory'].includes(tool.function.name)),
    );
  });
}

test('concurrent corrections cannot silently overwrite another conversation’s confirmed memory', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'altflow-memory-conflict-'));
  const url = `file:${join(dir, 'memory.db')}`;
  const stores = [new CreativeMemoryStore(url), new CreativeMemoryStore(url)];
  t.after(async () => {
    stores.forEach(store => store.close());
    await rm(dir, { recursive: true, force: true });
  });
  for (const store of stores) await store.init();
  const entry = {
    kind: 'project_agreement',
    key: 'episodes',
    status: 'confirmed',
    content: '十二集',
    source: { threadId: 'a', messageId: 'm1', quote: '确认十二集' },
  };
  await stores[0].write('alice', 'lynx', 0, entry);
  for (let revision = 1; revision <= 20; revision++) {
    const attempts = await Promise.allSettled(
      stores.map((store, i) => store.write('alice', 'lynx', revision, { ...entry, content: `更正 ${revision}-${i}` })),
    );
    const succeeded = attempts.filter(result => result.status === 'fulfilled');
    assert.equal(succeeded.length, 1);
    assert.equal(attempts.filter(result => result.status === 'rejected').length, 1);
    assert.match(attempts.find(result => result.status === 'rejected').reason.message, /记忆已更新/);
    const [saved] = await stores[1].read('alice', 'lynx');
    assert.equal(saved.revision, revision + 1);
    assert.equal(saved.content, succeeded[0].value.content);
  }
});

for (const mode of ['dsh', 'mastra']) {
  test(
    mode + ': a product author can look back at this conversation, but not at another one or at reference pages',
    t => checkConversationRecall(t, mode),
  );
}

async function checkConversationRecall(t, mode) {
  const dir = await mkdtemp(join(tmpdir(), 'altflow-current-recall-'));
  const storage = new LibSQLStore({ id: 'current-recall', url: `file:${join(dir, 'memory.db')}` });
  t.after(async () => {
    await storage.close();
    await rm(dir, { recursive: true, force: true });
  });
  await storage.init();
  const store = await storage.getStore('memory');
  const edge = await modelServer(t);
  const { contextOptions } = configureContextMemory({ gateway: {}, storage, model: 'fixture/model', mode });
  const agent = new Agent({
    id: 'creator-agent',
    name: 'Creator',
    instructions: 'Reply briefly.',
    model: edge.model,
    memory: new HistoryMemory({
      storage,
      options: { ...contextOptions, semanticRecall: false, workingMemory: { enabled: false }, generateTitle: false },
    }),
    inputProcessors: [isolateConversationReferences],
  });
  const resourceId = 'altflow:alice';
  const own = '第三场，林岚把铜钥匙埋进了花盆。';
  const other = '另一部作品里，周行烧掉了航海日志。';
  const page = 'PRIVATE_METHOD_PAGE_BODY';
  const save = (id, threadId, parts, role = 'signal') => ({
    id,
    threadId,
    resourceId,
    role,
    type: role === 'signal' ? 'user' : 'v2',
    createdAt: new Date(Date.now() - 60_000 + Number(id.at(-1)) * 1000),
    content: {
      format: 2,
      parts,
      ...(role === 'signal' && { metadata: { signal: { id, type: 'user', tagName: 'user' } } }),
    },
  });
  for (const id of ['current-thread', 'other-thread'])
    await store.saveThread({
      thread: { id, resourceId, title: `title of ${id}`, createdAt: new Date(), updatedAt: new Date() },
    });
  await store.saveMessages({
    messages: [
      save('own-1', 'current-thread', [{ type: 'text', text: own }]),
      save(
        'own-2',
        'current-thread',
        [
          {
            type: 'tool-invocation',
            toolInvocation: {
              state: 'result',
              toolCallId: 'read-page',
              toolName: 'knowledge_read',
              args: { page: 'library:creator#method/private-page' },
              result: { content: page },
            },
          },
          { type: 'text', text: '已经记下这一场。' },
        ],
        'assistant',
      ),
      save('other-3', 'other-thread', [{ type: 'text', text: other }]),
    ],
  });
  const requestContext = context('alice');
  requestContext.setRaw(creatorGatewayContextKey, { userId: 'alice', conversationId: 'fc_test' });
  const recall = async args => {
    edge.responses.push({ calls: [{ name: 'recall', args }] }, { text: '看过了。' });
    const start = edge.requests.length;
    await agent.generate('回看一下。', {
      requestContext,
      memory: { thread: 'current-thread', resource: resourceId },
      maxSteps: 3,
    });
    assert.equal(edge.requests.length, start + 2);
    return JSON.stringify(
      edge.requests
        .at(-1)
        .messages.filter(message => message.role === 'tool')
        .at(-1),
    );
  };

  for (const args of [
    { mode: 'messages', cursor: 'own-1', detail: 'high', partIndex: 0 },
    { mode: 'messages', cursor: 'own-2', page: -1 },
    { mode: 'messages', threadId: 'current' },
    { mode: 'messages', threadId: 'current-thread' },
    {},
  ])
    assert.match(await recall(args), new RegExp(own), JSON.stringify(args));
  assert.match(await recall({ mode: 'messages', detail: 'high', page: 2, limit: 1 }), /已经记下这一场/);
  assert.doesNotMatch(await recall({ mode: 'messages' }), /knowledge_read|private-page|PRIVATE_METHOD_PAGE_BODY/);

  for (const args of [
    { mode: 'messages', threadId: 'other-thread' },
    { mode: 'threads', threadId: 'other-thread' },
    { mode: 'messages', cursor: 'other-3' },
    { mode: 'messages', cursor: 'other-3', partIndex: 0 },
    { mode: 'messages', cursor: 'other-3', threadId: 'current' },
  ])
    assert.doesNotMatch(await recall(args), new RegExp(other), JSON.stringify(args));
  assert.match(await recall({ mode: 'messages', threadId: 'other-thread' }), /只能回看当前会话/);
  const threads = await recall({ mode: 'threads' });
  assert.match(threads, /title of current-thread/);
  assert.doesNotMatch(threads, /other-thread/);
}

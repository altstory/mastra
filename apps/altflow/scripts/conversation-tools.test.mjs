import assert from 'node:assert/strict';

import { test } from 'node:test';
import { Agent } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { createTool, taskWriteTool, taskCompleteTool, taskCheckTool, TaskStateProcessor } from '@mastra/core/tools';
import { Workspace } from '@mastra/core/workspace';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { z } from 'zod';
import { taskFinalization } from '../src/mastra/agents/task-finalization.ts';
import { turnFileChangesProcessor } from '../src/mastra/services/turn-file-changes.ts';
import { conversationToolPolicy } from '../src/mastra/tools/conversation-policy.ts';
import { suggestRepliesTool, finishSuggestedReplies } from '../src/mastra/tools/suggest-replies.ts';
import { createValidateScriptFormatTool } from '../src/mastra/tools/validate-script-format.ts';
import { UserFilesystem } from '../src/mastra/user-filesystem.ts';
import { setup } from './storage-fixture.mjs';
import { modelServer, runOptions, toolResults } from './tool-fixture.mjs';

for (const mode of ['generate', 'stream'])
  test(mode + ': answering a question records all five deletions separately from creation', async t => {
    const { creatorQuestionTool } = await import('../src/mastra/tools/creator-question.ts');
    const f = await setup(t),
      edge = await modelServer(t);
    const storage = new LibSQLStore({ id: 'answer-files', url: ':memory:' });
    t.after(() => storage.close());
    const paths = ['one', 'two', 'three', 'four', 'five'].map(name => '/' + name + '.md');
    for (const path of paths.slice(0, 3)) await f.store.write('alice', path, Buffer.from('existing'));
    const agent = new Agent({
      id: 'answer-files',
      name: 'Files',
      model: edge.model,
      instructions: 'Use tools.',
      memory: new Memory({ storage, options: { generateTitle: false, semanticRecall: false } }),
      workspace: new Workspace({ filesystem: new UserFilesystem(f.store, 'alice') }),
      tools: { ask_user: creatorQuestionTool },
      inputProcessors: [turnFileChangesProcessor()],
    });
    new Mastra({ agents: { agent }, storage, logger: false });
    const options = { ...runOptions('answer-files'), maxSteps: 5 };
    edge.responses.push(
      { calls: paths.slice(3).map(path => ({ name: 'mastra_workspace_write_file', args: { path, content: 'new' } })) },
      { calls: [{ name: 'ask_user', args: { question: '保留还是删除？' } }] },
    );
    const stream = await agent.stream('整理文件，然后问我。', options);
    let suspended;
    for await (const event of stream.fullStream) if (event.type === 'tool-call-suspended') suspended = event;
    assert.equal(stream.status, 'suspended');
    edge.responses.push(
      { calls: paths.map(path => ({ name: 'mastra_workspace_delete', args: { path } })) },
      { text: 'Deleted.' },
    );
    await (
      await agent[mode === 'generate' ? 'resumeGenerate' : 'resumeStream']('五个全部删除。', {
        ...options,
        runId: stream.runId,
        toolCallId: suspended.payload.toolCallId,
      })
    ).text;
    assert.deepEqual(await f.store.list('alice'), []);
    const changes = await f.store.turnChanges('alice', 'answer-files');
    const deletions = changes.filter(change => change.turn === 'answer:' + suspended.payload.toolCallId);
    assert.equal(deletions.length, 5);
    assert.ok(deletions.every(change => change.kind === 'deleted'));
    assert.equal(changes.filter(change => change.kind === 'added').length, 2);
    edge.responses.push(
      { calls: [{ name: 'mastra_workspace_write_file', args: { path: '/fresh.md', content: 'next' } }] },
      { text: 'Saved.' },
    );
    await (
      await agent[mode]('新的一轮。', options)
    ).text;
    const next = (await f.store.turnChanges('alice', 'answer-files')).find(change => change.path === '/fresh.md');
    assert.ok(next && !next.turn.startsWith('answer:'));
  });

const names = body => body.tools?.map(tool => tool.function.name) ?? [];
const simpleTool = (id, execute = async () => 'ok') =>
  createTool({
    id,
    description: id,
    inputSchema: z.object({}),
    execute,
  });

for (const mode of ['generate', 'stream', 'sendMessage'])
  test(mode + ': a reordered batch is retried and five documents are saved one at a time', async t => {
    const { ConversationFiles } = await import('../src/mastra/services/conversation-files.ts');
    const { createSaveProjectDocumentTool } = await import('../src/mastra/tools/save-project-document.ts');
    const f = await setup(t);
    const edge = await modelServer(t);
    const storage = new LibSQLStore({ id: 'ordered-documents', url: ':memory:' });
    await storage.init();
    t.after(() => storage.close());
    const files = new ConversationFiles(f.store, storage);
    const scope = { owner: 'alice', root: 'ordered-documents-' + mode };
    await files.run(scope, () =>
      files.saveProjectDocument('alice', '/projects/旧项目/故事.md', Buffer.from('继承原稿')),
    );
    const policy = conversationToolPolicy();
    const agent = new Agent({
      id: 'ordered-documents',
      name: 'Documents',
      model: edge.model,
      instructions: '按甲乙丙丁戊的顺序逐份保存，每份成功后再保存下一份。',
      memory: new Memory({ storage, options: { generateTitle: false, semanticRecall: false } }),
      tools: { save_project_document: createSaveProjectDocumentTool(files) },
      inputProcessors: [files.processor(async () => scope), policy],
      outputProcessors: [policy],
      defaultOptions: { maxSteps: 10, maxProcessorRetries: 2, toolCallConcurrency: { limit: 10, strategy: 'called' } },
    });
    new Mastra({ agents: { documents: agent }, storage, logger: false });
    const titles = ['甲', '乙', '丙', '丁', '戊'];
    const call = title => ({
      name: 'save_project_document',
      args: { path: '/projects/新项目/验收' + title + '.md', content: title + '的正文', purpose: 'document' },
    });
    edge.setHandler(async () => {
      const saved = await files.run(scope, () => files.list('alice'));
      const completed = saved.length - 1;
      if (edge.requests.length === 1) return { calls: ['甲', '乙', '丁', '戊', '丙'].map(call) };
      assert.deepEqual(
        saved
          .filter(file => file.path.includes('/新项目/'))
          .map(file => file.name)
          .sort(),
        titles.slice(0, completed).map((title, index) => '0' + (index + 1) + '-验收' + title + '.md'),
      );
      if (edge.requests.length === 2) {
        assert.equal(completed, 0);
        assert.match(JSON.stringify(edge.requests.at(-1).messages), /每次只调用一次/);
      }
      return completed < titles.length ? { calls: [call(titles[completed])] } : { text: '五份已按顺序保存。' };
    });
    const options = runOptions(scope.root);
    if (mode === 'sendMessage') {
      const accepted = await agent.sendMessage('按甲乙丙丁戊逐份保存五份文档。', {
        resourceId: 'altflow:alice',
        threadId: scope.root,
        ifIdle: { streamOptions: { requestContext: options.requestContext } },
      }).accepted;
      await accepted.output.text;
    } else {
      const result = await agent[mode]('按甲乙丙丁戊逐份保存五份文档。', options);
      await result.text;
    }
    await files.run(scope, async () => {
      const saved = (await files.list('alice')).filter(file => file.path.includes('/新项目/'));
      assert.deepEqual(
        saved.map(file => file.name).sort(),
        titles.map((title, index) => '0' + (index + 1) + '-验收' + title + '.md'),
      );
      for (const [index, title] of titles.entries())
        assert.equal(
          (await files.read('alice', '/projects/新项目/0' + (index + 1) + '-验收' + title + '.md')).toString(),
          title + '的正文',
        );
      assert.equal((await files.read('alice', '/projects/旧项目/00-故事.md')).toString(), '继承原稿');
    });
    assert.equal(edge.requests.length, 7);
  });

for (const mode of ['generate', 'stream'])
  test(mode + ': repeated mixed document batches exhaust retries without saving files', async t => {
    const { ConversationFiles } = await import('../src/mastra/services/conversation-files.ts');
    const { createSaveProjectDocumentTool } = await import('../src/mastra/tools/save-project-document.ts');
    const { createDeliverInteractiveScriptTool } = await import('../src/mastra/tools/deliver-interactive-script.ts');
    const f = await setup(t);
    const edge = await modelServer(t);
    const storage = new LibSQLStore({ id: 'repeated-batches', url: ':memory:' });
    await storage.init();
    t.after(() => storage.close());
    const files = new ConversationFiles(f.store, storage);
    const scope = { owner: 'alice', root: 'repeated-batches-' + mode };
    const policy = conversationToolPolicy();
    const agent = new Agent({
      id: 'repeated-batches',
      name: 'Documents',
      model: edge.model,
      instructions: 'Save documents one at a time.',
      tools: {
        save_project_document: createSaveProjectDocumentTool(files),
        deliver_interactive_script: createDeliverInteractiveScriptTool(files),
      },
      inputProcessors: [files.processor(async () => scope), policy],
      outputProcessors: [policy],
      defaultOptions: { maxSteps: 10, maxProcessorRetries: 2 },
    });
    new Mastra({ agents: { agent }, storage, logger: false });
    edge.setHandler(() => ({
      calls: [
        { name: 'save_project_document', args: { path: '/projects/验收/甲.md', content: '甲', purpose: 'document' } },
        { name: 'deliver_interactive_script', args: { path: '/projects/验收/剧本.md', script: '待校验剧本' } },
      ],
    }));
    const result = await agent[mode]('Save these documents.', runOptions(scope.root));
    await result.text;
    assert.equal(edge.requests.length, 3);
    assert.deepEqual(await files.run(scope, () => files.list('alice')), []);
    assert.ok(result.tripwire);
  });

test('model requests gate tools per user request and expose Office tools after a successful skill activation', async t => {
  const edge = await modelServer(t);
  const agent = new Agent({
    id: 'gates',
    name: 'Gates',
    model: edge.model,
    instructions: 'Use tools when requested.',
    tools: {
      countText: simpleTool('count-text'),
      office_convert: simpleTool('office_convert'),
      skill: createTool({
        id: 'skill',
        description: 'Activate a skill',
        inputSchema: z.object({ name: z.string() }),
        execute: async () => 'Office skill instructions',
      }),
    },
    inputProcessors: [conversationToolPolicy()],
  });
  await agent.generate('继续分析小说。');
  assert.equal(names(edge.requests.at(-1)).includes('countText'), false);
  assert.equal(names(edge.requests.at(-1)).includes('office_convert'), false);
  await agent.generate('统计这段有多少个字。');
  assert.ok(names(edge.requests.at(-1)).includes('countText'));
  await agent.generate('将这个 Word 文件转换为 PDF。');
  assert.ok(names(edge.requests.at(-1)).includes('office_convert'));
  edge.responses.push({ calls: [{ name: 'skill', args: { name: 'office' } }] }, { text: 'Verified.' });
  const start = edge.requests.length;
  await agent.generate('检查这个附件。', { maxSteps: 2 });
  assert.equal(names(edge.requests[start]).includes('office_convert'), false);
  assert.ok(names(edge.requests[start + 1]).includes('office_convert'));
});

test('repeated calls yield model-only guidance and oversized output can be read in pages', async t => {
  const edge = await modelServer(t);
  const full = 'begin' + '0123456789'.repeat(3_000) + 'end';
  const agent = new Agent({
    id: 'spill',
    name: 'Spill',
    model: edge.model,
    instructions: 'Read a result.',
    tools: { lookup: simpleTool('lookup', async () => full) },
    inputProcessors: [conversationToolPolicy()],
  });
  edge.setHandler(body => {
    const messages = body.messages.filter(message => message.role === 'tool');
    if (messages.length < 3) return { calls: [{ name: 'lookup', args: {} }] };
    if (messages.length === 3) {
      const id = /using id ([a-f0-9]{32})/.exec(messages.at(-1).content)?.[1];
      if (!id) return { text: 'No preview ID.' };
      return { calls: [{ name: 'read_tool_result', args: { id, offset: 8000 } }] };
    }
    return { text: 'Read from a page.' };
  });
  const result = await agent.generate('Look up the report.', { maxSteps: 5 });
  const repeated = edge.requests[3];
  assert.ok(names(repeated).includes('read_tool_result'));
  assert.ok(
    repeated.messages.some(message => message.role === 'system' && /3 times in succession/.test(message.content)),
  );
  assert.ok(
    repeated.messages.filter(message => message.role === 'tool').every(message => message.content.length < 4_000),
  );
  const outputs = toolResults(result);
  assert.ok(outputs[0].payload.result === full);
  assert.deepEqual(outputs[3].payload.result, { text: full.slice(8000, 16000), nextOffset: 16000 });
  assert.equal(result.text, 'Read from a page.');
});

test('identical execution errors pause the failing tool until a different step makes progress', async t => {
  const edge = await modelServer(t);
  let attempts = 0;
  const agent = new Agent({
    id: 'errors',
    name: 'Errors',
    model: edge.model,
    instructions: 'Read the report.',
    tools: {
      lookup: simpleTool('lookup', async () => {
        if (++attempts <= 3) throw new Error('Unavailable');
        return 'report';
      }),
      check: simpleTool('check'),
    },
    inputProcessors: [conversationToolPolicy()],
  });
  const lookup = { calls: [{ name: 'lookup', args: {} }] };
  edge.responses.push(lookup, lookup, lookup, { calls: [{ name: 'check', args: {} }] }, lookup, { text: 'Done.' });
  const output = await agent.stream('Read.', { maxSteps: 7 });
  await output.consumeStream();
  assert.equal(names(edge.requests[3]).includes('lookup'), false);
  assert.ok(names(edge.requests[3]).includes('check'));
  assert.ok(names(edge.requests[4]).includes('lookup'));
  assert.equal(attempts, 4);
});

test('identical writes share one execution, changed content and new runs still write', async t => {
  const edge = await modelServer(t);
  const writes = [];
  const agent = new Agent({
    id: 'writes',
    name: 'Writes',
    model: edge.model,
    instructions: 'Save.',
    tools: {
      save_project_document: createTool({
        id: 'save_project_document',
        description: 'Save',
        inputSchema: z.object({ content: z.string() }),
        execute: async ({ content }) => {
          writes.push(content);
          return { saved: true };
        },
      }),
    },
    inputProcessors: [conversationToolPolicy()],
  });
  const save = content => ({ name: 'save_project_document', args: { content } });
  edge.responses.push(
    { calls: [save('A'), save('A')] },
    { calls: [save('A')] },
    { calls: [save('B')] },
    { text: 'Done.' },
    { calls: [save('B')] },
    { text: 'Done.' },
  );
  await agent.generate('Save this.', { maxSteps: 5 });
  await agent.generate('Save again.', { maxSteps: 3 });
  assert.deepEqual(writes, ['A', 'B', 'B']);
});

test('a write with unknown outcome pauses for verification before an explicit retry', async t => {
  const edge = await modelServer(t);
  let attempts = 0;
  const agent = new Agent({
    id: 'check-write',
    name: 'Write',
    model: edge.model,
    instructions: 'Save the report.',
    tools: {
      save_project_document: simpleTool('save_project_document', async () => {
        if (++attempts === 1) throw new Error('Connection lost');
        return 'saved';
      }),
      check: simpleTool('check', async () => 'missing'),
    },
    inputProcessors: [conversationToolPolicy()],
  });
  const save = { name: 'save_project_document', args: {} };
  const check = { name: 'check', args: {} };
  edge.responses.push({ calls: [save, check] }, { calls: [check] }, { calls: [save] }, { text: 'Done.' });
  await agent.generate('Save it.', { maxSteps: 5 });
  assert.equal(names(edge.requests[1]).includes(save.name), false);
  assert.ok(names(edge.requests[1]).includes(check.name));
  assert.ok(names(edge.requests[2]).includes(save.name));
  assert.equal(attempts, 2);
});

for (const mode of ['generate', 'stream'])
  test(mode + ': file changes keep their turn after the request is compacted', async t => {
    const fixture = await setup(t);
    await fixture.store.write('alice', '/draft.md', Buffer.from('before'));
    const edge = await modelServer(t);
    const storage = new LibSQLStore({ id: 'memory', url: ':memory:' });
    const agent = new Agent({
      id: 'changes',
      name: 'Changes',
      model: edge.model,
      instructions: 'Edit the document.',
      memory: new Memory({
        storage,
        options: { generateTitle: false, semanticRecall: false, workingMemory: { enabled: false } },
      }),
      workspace: new Workspace({ filesystem: new UserFilesystem(fixture.store, 'alice') }),
      inputProcessors: [
        {
          id: 'compact-observed-request',
          processInputStep({ stepNumber, messageList }) {
            if (stepNumber > 0)
              messageList.removeByIds(
                messageList.get.all
                  .db()
                  .filter(message => message.role === 'user')
                  .map(message => message.id),
                { pruned: true },
              );
          },
        },
        turnFileChangesProcessor(),
      ],
    });
    edge.responses.push(
      { calls: [{ name: 'mastra_workspace_write_file', args: { path: '/draft.md', content: 'first edit' } }] },
      { calls: [{ name: 'mastra_workspace_write_file', args: { path: '/draft.md', content: 'final edit' } }] },
      {
        calls: [
          { name: 'mastra_workspace_write_file', args: { path: '/after-compaction.md', content: 'new document' } },
        ],
      },
      { text: 'Done.' },
    );
    const thread = 'changes-owned';
    await (
      await agent[mode]('Rewrite my draft.', { ...runOptions(thread), maxSteps: 4 })
    ).text;
    const reopened = await fixture.reopen();
    const changes = await reopened.turnChanges('alice', thread);
    assert.equal(changes.length, 2);
    const draft = changes.find(change => change.path === '/draft.md');
    const added = changes.find(change => change.path === '/after-compaction.md');
    assert.ok(draft);
    assert.equal(added?.turn, draft.turn);
    assert.equal(added?.kind, 'added');
    assert.deepEqual(
      { ...draft, turn: undefined, version: undefined },
      { turn: undefined, version: undefined, path: '/draft.md', name: 'draft.md', kind: 'modified', hasDiff: true },
    );
    assert.deepEqual(await reopened.turnDiff('alice', thread, draft.turn, '/draft.md'), {
      before: 'before',
      after: 'final edit',
    });
    assert.deepEqual(await reopened.turnChanges('bob', thread), []);
    assert.deepEqual(await reopened.turnChanges('alice', 'other-thread'), []);
  });

for (const mode of ['generate', 'stream']) {
  test(`${mode}: optional replies finish without another model request and persist in history`, async t => {
    const edge = await modelServer(t);
    edge.responses.push(
      { calls: [{ name: 'show_creative_work', args: {} }] },
      { calls: [{ name: 'suggest_replies', args: { replies: ['展开人物关系', '换一个结局'] } }] },
    );
    const storage = new LibSQLStore({ id: `suggest-${mode}`, url: ':memory:' });
    const memory = new Memory({ storage, options: { generateTitle: false, lastMessages: 20, semanticRecall: false } });
    const agent = new Agent({
      id: 'suggestions',
      name: 'Suggestions',
      model: edge.model,
      instructions: 'Complete the work and offer optional next steps.',
      memory,
      tools: {
        suggest_replies: suggestRepliesTool,
        show_creative_work: simpleTool('show_creative_work', async () => ({ work: 'A finished outline' })),
      },
      defaultOptions: { maxSteps: 5, onIterationComplete: finishSuggestedReplies },
    });
    const options = { memory: { thread: `suggest-${mode}`, resource: 'reader' } };
    if (mode === 'stream') {
      const output = await agent.stream('写一个梗概', options);
      await output.consumeStream();
    } else await agent.generate('写一个梗概', options);
    assert.equal(edge.requests.length, 2, 'successful suggestions must not trigger an extra model iteration');
    const recalled = await memory.recall({ threadId: `suggest-${mode}`, resourceId: 'reader' });
    assert.match(JSON.stringify(recalled.messages), /展开人物关系/);
    assert.match(JSON.stringify(recalled.messages), /suggest_replies/);
  });
}

test('pending-only remaining tasks do not keep the loop running after delivery and suggestions', async t => {
  const edge = await modelServer(t);
  edge.responses.push(
    { calls: [{ name: 'show_creative_work', args: {} }] },
    { calls: [{ name: 'task_check', args: {} }] },
    { calls: [{ name: 'suggest_replies', args: { replies: ['继续写剧本'] } }] },
  );
  const agent = new Agent({
    id: 'pending-tasks',
    name: 'pending-tasks',
    model: edge.model,
    instructions: 'Complete all required work.',
    tools: {
      suggest_replies: suggestRepliesTool,
      show_creative_work: simpleTool('show_creative_work', async () => ({ work: 'Outline' })),
      task_check: simpleTool('task_check', async () => ({
        tasks: [{ status: 'completed' }, { status: 'completed' }, { status: 'pending' }],
      })),
    },
    defaultOptions: { maxSteps: 5, onIterationComplete: finishSuggestedReplies },
  });
  await agent.generate('完成创作');
  assert.equal(edge.requests.length, 3, 'a pending future step must not trigger another model request');
});

for (const scenario of ['mixed-tools', 'invalid-replies', 'no-delivery', 'failed-delivery', 'unfinished-tasks']) {
  test(`suggestions do not cut off required work: ${scenario}`, async t => {
    const edge = await modelServer(t);
    const calls = [
      { name: 'suggest_replies', args: { replies: scenario === 'invalid-replies' ? ['same', 'same'] : ['继续细化'] } },
    ];
    if (scenario === 'mixed-tools') calls.push({ name: 'lookup', args: {} });
    if (scenario !== 'no-delivery') edge.responses.push({ calls: [{ name: 'show_creative_work', args: {} }] });
    if (scenario === 'unfinished-tasks') edge.responses.push({ calls: [{ name: 'task_check', args: {} }] });
    edge.responses.push({ calls }, { text: 'Remaining work delivered.' });
    const agent = new Agent({
      id: scenario,
      name: scenario,
      model: edge.model,
      instructions: 'Complete all required work.',
      tools: {
        suggest_replies: suggestRepliesTool,
        lookup: simpleTool('lookup'),
        show_creative_work: simpleTool('show_creative_work', async () =>
          scenario === 'failed-delivery' ? { isError: true, content: 'Could not deliver' } : { work: 'Outline' },
        ),
        task_check: simpleTool('task_check', async () => ({ tasks: [{ status: 'in_progress' }] })),
      },
      inputProcessors: [conversationToolPolicy()],
      defaultOptions: { maxSteps: 5, onIterationComplete: finishSuggestedReplies },
    });
    const result = await agent.generate('完成创作');
    assert.equal(result.text, 'Remaining work delivered.');
    if (scenario !== 'invalid-replies') assert.equal(names(edge.requests.at(-1)).includes('suggest_replies'), false);
  });
}

test('a user message arriving at the suggestion boundary is still answered', async t => {
  const edge = await modelServer(t);
  const storage = new LibSQLStore({ id: 'suggest-signal', url: ':memory:' });
  const memory = new Memory({ storage, options: { generateTitle: false, lastMessages: 20, semanticRecall: false } });
  let agent;
  edge.responses.push(
    { calls: [{ name: 'show_creative_work', args: {} }] },
    { calls: [{ name: 'suggest_replies', args: { replies: ['展开人物关系'] } }] },
    { text: '已把主角改成侦探。' },
  );
  const suggestionWithUserInput = createTool({
    id: 'suggest_replies',
    description: suggestRepliesTool.description,
    inputSchema: suggestRepliesTool.inputSchema,
    outputSchema: suggestRepliesTool.outputSchema,
    execute: async input => {
      await agent.sendMessage('把主角改成侦探。', { threadId: 'signal-thread', resourceId: 'reader' }).accepted;
      return input;
    },
  });
  agent = new Agent({
    id: 'signal-suggestions',
    name: 'Suggestions',
    model: edge.model,
    instructions: 'Complete user requests.',
    memory,
    tools: {
      suggest_replies: suggestionWithUserInput,
      show_creative_work: simpleTool('show_creative_work', async () => ({ work: 'Outline' })),
    },
    defaultOptions: { maxSteps: 5, onIterationComplete: finishSuggestedReplies },
  });
  const result = await agent.generate('完成梗概', { memory: { thread: 'signal-thread', resource: 'reader' } });
  assert.equal(result.text, '已把主角改成侦探。');
  assert.match(JSON.stringify(edge.requests.at(-1).messages), /把主角改成侦探/);
});

test('after answering ask_user, suggestions finish the resumed run and keep the answer in history', async t => {
  const { creatorQuestionTool } = await import('../src/mastra/tools/creator-question.ts');
  const edge = await modelServer(t);
  const storage = new LibSQLStore({ id: 'suggest-resume', url: ':memory:' });
  const memory = new Memory({ storage, options: { generateTitle: false, lastMessages: 20, semanticRecall: false } });
  const agent = new Agent({
    id: 'resume-suggestions',
    name: 'Suggestions',
    model: edge.model,
    instructions: 'Complete the work after the necessary answer.',
    memory,
    tools: {
      ask_user: creatorQuestionTool,
      suggest_replies: suggestRepliesTool,
      show_creative_work: simpleTool('show_creative_work', async () => ({ work: 'Finished outline' })),
    },
    defaultOptions: { maxSteps: 5, onIterationComplete: finishSuggestedReplies },
  });
  new Mastra({ agents: { agent }, storage, logger: false });
  const options = { memory: { thread: 'resume-thread', resource: 'reader' } };
  edge.responses.push({ calls: [{ name: 'ask_user', args: { question: '请提供原作授权范围。' } }] });
  const stream = await agent.stream('改编已有故事', options);
  let suspended;
  for await (const event of stream.fullStream) if (event.type === 'tool-call-suspended') suspended = event;
  assert.equal(stream.status, 'suspended');
  edge.responses.push(
    { calls: [{ name: 'show_creative_work', args: {} }] },
    { calls: [{ name: 'suggest_replies', args: { replies: ['展开第二幕'] } }] },
  );
  await agent.resumeGenerate('可以改编完整故事。', {
    ...options,
    runId: stream.runId,
    toolCallId: suspended.payload.toolCallId,
  });
  assert.equal(edge.requests.length, 3);
  const recalled = await memory.recall({ threadId: 'resume-thread', resourceId: 'reader' });
  assert.match(JSON.stringify(recalled.messages), /可以改编完整故事/);
  assert.match(JSON.stringify(recalled.messages), /展开第二幕/);
});

for (const mode of ['generate', 'stream']) {
  for (const resolves of [true, false]) {
    test(`${mode}: saved work reconciles its task list before stopping (model updates state: ${resolves})`, async t => {
      const files = await setup(t);
      const edge = await modelServer(t);
      const storage = new LibSQLStore({ id: 'finalize', url: ':memory:' });
      await storage.init();
      t.after(() => storage.close());
      const memory = new Memory({ storage, options: { generateTitle: false, semanticRecall: false } });
      let writes = 0;
      const task = { id: 'deliver', content: 'Save the draft', status: 'pending', activeForm: 'Saving the draft' };
      const agent = new Agent({
        id: 'finalize',
        name: 'Finalize',
        model: edge.model,
        memory,
        instructions: 'Save the draft and finish.',
        inputProcessors: [new TaskStateProcessor()],
        tools: {
          task_write: taskWriteTool,
          task_complete: taskCompleteTool,
          task_check: taskCheckTool,
          save_project_document: simpleTool('save_project_document', async () => {
            writes++;
            return files.store.write('alice', '/draft.md', Buffer.from('Saved manuscript'));
          }),
        },
        defaultOptions: { maxSteps: 12, onIterationComplete: taskFinalization(storage) },
      });
      new Mastra({ agents: { finalize: agent }, storage });
      let repairRequests = 0;
      edge.setHandler(body => {
        if (JSON.stringify(body.messages).includes('[altflow-task-finalization]')) {
          repairRequests++;
          if (resolves && repairRequests === 1) return { calls: [{ name: 'task_complete', args: { id: 'deliver' } }] };
          return {
            text: resolves ? 'Saved and task list updated.' : 'Saved, but the task list still needs reconciliation.',
          };
        }
        if (edge.requests.length === 1) return { calls: [{ name: 'task_write', args: { tasks: [task] } }] };
        if (edge.requests.length === 2) return { calls: [{ name: 'save_project_document', args: {} }] };
        return { text: 'Saved.' };
      });
      const options = runOptions('finalize-' + mode + resolves);
      const output = await agent[mode]('Save my draft.', options);
      if (mode === 'stream') await output.consumeStream();
      assert.equal(writes, 1, 'reconciling tasks must never replay a successful save');
      assert.equal((await files.store.read('alice', '/draft.md')).toString(), 'Saved manuscript');
      const taskStore = await storage.getStore('threadState');
      const stored = await taskStore.getState({ threadId: options.memory.thread, type: 'task' });
      assert.equal(stored[0].status, resolves ? 'completed' : 'pending');
      assert.equal(repairRequests, 2, 'repair must finish or stop after at most two reconciliation requests');
      const previousRequests = edge.requests.length;
      edge.setHandler(() => ({ text: 'Hello.' }));
      const next = await agent[mode]('Hello.', options);
      if (mode === 'stream') await next.consumeStream();
      assert.equal(edge.requests.length - previousRequests, 1, 'an unrelated next turn must not revive stale tasks');
    });
  }
}

test('suggestions do not skip task reconciliation after saving the requested file', async t => {
  const edge = await modelServer(t);
  const storage = new LibSQLStore({ id: 'suggest-finalize', url: ':memory:' });
  await storage.init();
  t.after(() => storage.close());
  const memory = new Memory({ storage, options: { generateTitle: false, semanticRecall: false } });
  const task = { id: 'deliver', content: 'Save the draft', status: 'pending', activeForm: 'Saving the draft' };
  edge.responses.push(
    { calls: [{ name: 'task_write', args: { tasks: [task] } }] },
    { calls: [{ name: 'show_creative_work', args: {} }] },
    { calls: [{ name: 'suggest_replies', args: { replies: ['Continue writing'] } }] },
    { calls: [{ name: 'task_complete', args: { id: task.id } }] },
    { calls: [{ name: 'suggest_replies', args: { replies: ['Continue writing'] } }] },
  );
  const agent = new Agent({
    id: 'suggest-finalize',
    name: 'Finalize',
    model: edge.model,
    memory,
    instructions: 'Finish the task.',
    tools: {
      task_write: taskWriteTool,
      task_complete: taskCompleteTool,
      suggest_replies: suggestRepliesTool,
      show_creative_work: simpleTool('show_creative_work', async () => ({ work: 'Saved draft' })),
    },
    inputProcessors: [new TaskStateProcessor()],
    defaultOptions: { maxSteps: 10, onIterationComplete: taskFinalization(storage) },
  });
  new Mastra({ agents: { finalize: agent }, storage });
  await agent.generate('Finish it.', runOptions('suggest-finalize'));
  const store = await storage.getStore('threadState');
  assert.equal((await store.getState({ threadId: 'suggest-finalize', type: 'task' }))[0].status, 'completed');
  assert.equal(edge.requests.length, 5);
});

for (const mode of ['generate', 'stream']) {
  test(`${mode}: authorized unfinished checks execute before delivery`, async t => {
    const edge = await modelServer(t);
    const storage = new LibSQLStore({ id: 'unfinished-work', url: ':memory:' });
    await storage.init();
    t.after(() => storage.close());
    const tasks = ['format', 'links', 'deliver'].map(id => ({ id, content: id, activeForm: id, status: 'pending' }));
    const files = await setup(t);
    const manuscript = '第1集 雨夜\n1-1 门口（夜）\n△林川推开门。\n林川：回来了。\n本集结束\n';
    const validator = createValidateScriptFormatTool();
    const executed = [];
    let announced = 0;
    const agent = new Agent({
      id: 'unfinished-work',
      name: 'Validation',
      model: edge.model,
      instructions: 'Perform the requested checks and deliver the script.',
      memory: new Memory({ storage, options: { generateTitle: false, semanticRecall: false } }),
      inputProcessors: [new TaskStateProcessor()],
      tools: {
        task_write: taskWriteTool,
        task_complete: taskCompleteTool,
        validate: createTool({
          id: 'validate',
          description: 'Validate one requested aspect',
          inputSchema: z.object({ aspect: z.string() }),
          execute: async ({ aspect }) => {
            const checked = await validator.execute({ script: manuscript }, {});
            assert.equal(checked.valid, true);
            if (aspect === 'deliver') await files.store.write('alice', '/checked-script.md', Buffer.from(manuscript));
            executed.push(aspect);
            return checked;
          },
        }),
      },
      defaultOptions: { maxSteps: 30, onIterationComplete: taskFinalization(storage) },
    });
    new Mastra({ agents: { validate: agent }, storage });
    edge.setHandler(body => {
      if (edge.requests.length === 1) return { calls: [{ name: 'task_write', args: { tasks } }] };
      const completions = body.messages
        .filter(m => m.role === 'tool')
        .filter(m => {
          try {
            const r = JSON.parse(m.content);
            return r.tasks?.some(t => t.status === 'completed');
          } catch {
            return false;
          }
        });
      const remaining = tasks[executed.length];
      if (completions.length > announced) {
        announced = completions.length;
        return { text: 'Finished this check.' };
      }
      const feedback = JSON.stringify(body.messages);
      if (!feedback.includes('Execute the remaining authorized work')) return { text: 'Draft ready.' };
      if (executed.length > completions.length)
        return { calls: [{ name: 'task_complete', args: { id: tasks[executed.length - 1].id } }] };
      if (remaining) return { calls: [{ name: 'validate', args: { aspect: remaining.id } }] };
      return { text: 'Validated and delivered.' };
    });
    const options = runOptions('unfinished-' + mode);
    const result = await agent[mode]('Validate format and links, then deliver.', options);
    if (mode === 'stream') await result.consumeStream();
    assert.deepEqual(executed, ['format', 'links', 'deliver']);
    assert.equal((await files.store.read('alice', '/checked-script.md')).toString(), manuscript);
    const stored = await (
      await storage.getStore('threadState')
    ).getState({ threadId: options.memory.thread, type: 'task' });
    assert.ok(stored.every(task => task.status === 'completed'));
  });
}

for (const delivery of ['generate', 'sendMessage'])
  for (const parallel of [true, false])
    test(delivery + ': all deletes are recorded on the same turn, parallel=' + parallel, async t => {
      const f = await setup(t);
      for (const name of ['one', 'two', 'three']) await f.store.write('alice', '/' + name + '.md', Buffer.from(name));
      const edge = await modelServer(t);
      const storage = new LibSQLStore({ id: 'parallel-changes', url: ':memory:' });
      const agent = new Agent({
        id: 'deletes',
        name: 'Deletes',
        model: edge.model,
        instructions: 'Delete files.',
        memory: new Memory({
          storage,
          options: { generateTitle: false, semanticRecall: false, workingMemory: { enabled: false } },
        }),
        workspace: new Workspace({ filesystem: new UserFilesystem(f.store, 'alice') }),
        inputProcessors: [
          {
            id: 'persist-step-history',
            processInputStep: async ({ messageList, stepNumber }) => {
              if (stepNumber === 0) return;
              const messages = messageList.drainUnsavedMessages();
              if (messages.length) await (await storage.getStore('memory')).saveMessages({ messages });
            },
          },
          turnFileChangesProcessor(),
          conversationToolPolicy(),
        ],
      });
      const calls = ['one', 'two', 'three'].map(name => ({
        name: 'mastra_workspace_delete',
        args: { path: '/' + name + '.md' },
      }));
      edge.responses.push(...(parallel ? [{ calls }] : calls.map(call => ({ calls: [call] }))), { text: 'Deleted.' });
      if (delivery === 'generate')
        await agent.generate('Delete the three files.', { ...runOptions('parallel-delete'), maxSteps: 5 });
      else {
        new Mastra({ agents: { deletes: agent }, storage });
        const accepted = await agent.sendMessage('Delete the three files.', {
          resourceId: 'altflow:alice',
          threadId: 'parallel-delete',
          ifIdle: { streamOptions: { requestContext: runOptions('parallel-delete').requestContext, maxSteps: 5 } },
        }).accepted;
        assert.equal(accepted.action, 'wake');
        await accepted.output.text;
      }
      assert.deepEqual(
        (await f.store.list('alice')).map(f => f.path),
        [],
      );
      const changes = await f.store.turnChanges('alice', 'parallel-delete');
      assert.equal(changes.length, 3);
      assert.ok(changes.every(c => c.kind === 'deleted'));
    });

for (const mode of ['generate', 'stream'])
  for (const action of ['delete', 'save_project_document'])
    test(mode + ': manual edits survive an unread agent ' + action, async t => {
      const { ConversationFiles } = await import('../src/mastra/services/conversation-files.ts');
      const { createSaveProjectDocumentTool } = await import('../src/mastra/tools/save-project-document.ts');
      const f = await setup(t);
      const storage = new LibSQLStore({ id: 'manual-edits', url: ':memory:' });
      await storage.init();
      t.after(() => storage.close());
      const files = new ConversationFiles(f.store, storage);
      const scope = { owner: 'alice', root: 'manual-edits-' + action };
      const path = '/projects/story/00-原始设定.md';
      await files.run(scope, () => files.write('alice', path, Buffer.from('# 原始设定\n用户手动编辑的世界观。')));
      const edge = await modelServer(t);
      const agent = new Agent({
        id: 'manual-editor',
        name: 'Editor',
        model: edge.model,
        instructions: 'Update the setting.',
        memory: new Memory({
          storage,
          options: { generateTitle: false, semanticRecall: false, workingMemory: { enabled: false } },
        }),
        workspace: new Workspace({ filesystem: new UserFilesystem(files, 'alice') }),
        tools: { save_project_document: createSaveProjectDocumentTool(files) },
        inputProcessors: [files.processor(async () => scope)],
      });
      edge.responses.push(
        { calls: [{ name: 'mastra_workspace_file_stat', args: { path } }] },
        {
          calls: [
            {
              name: action === 'delete' ? 'mastra_workspace_delete' : action,
              args: action === 'delete' ? { path } : { path, purpose: 'document', content: '# 旧记忆中的空壳' },
            },
          ],
        },
        { text: 'Stopped.' },
      );
      await (
        await agent[mode]('Update my setting.', { ...runOptions(scope.root), maxSteps: 4 })
      ).text;
      const saved = await files.run(scope, () => files.read('alice', path));
      assert.match(saved.toString(), /用户手动编辑/);
      assert.match(JSON.stringify(edge.requests.at(-1).messages), /read/i);
    });

for (const mode of ['generate', 'stream'])
  for (const action of ['delete', 'save_project_document'])
    test(mode + ': read-before-write survives a later turn and requires rereading manual edits: ' + action, async t => {
      const { ConversationFiles } = await import('../src/mastra/services/conversation-files.ts');
      const { createSaveProjectDocumentTool } = await import('../src/mastra/tools/save-project-document.ts');
      const f = await setup(t);
      const storage = new LibSQLStore({ id: 'read-versions', url: ':memory:' });
      await storage.init();
      t.after(() => storage.close());
      const scope = { owner: 'alice', root: 'read-versions-' + action };
      let files = new ConversationFiles(f.store, storage);
      const path = '/projects/story/00-原始设定.md';
      await files.run(scope, () => files.write('alice', path, Buffer.from('# 原始设定\n第一版。')));
      const edge = await modelServer(t);
      const build = () =>
        new Agent({
          id: 'version-editor',
          name: 'Editor',
          model: edge.model,
          instructions: 'Update the setting.',
          memory: new Memory({
            storage,
            options: { generateTitle: false, semanticRecall: false, workingMemory: { enabled: false } },
          }),
          workspace: new Workspace({ filesystem: new UserFilesystem(files, 'alice') }),
          tools: { save_project_document: createSaveProjectDocumentTool(files) },
          inputProcessors: [files.processor(async () => scope)],
        });
      let agent = build();
      const options = { ...runOptions(scope.root), maxSteps: 4 };
      edge.responses.push({ calls: [{ name: 'mastra_workspace_read_file', args: { path } }] }, { text: 'Read.' });
      await (
        await agent[mode]('Read it.', options)
      ).text;
      files = new ConversationFiles(f.store, storage);
      agent = build();
      await files.run(scope, () => files.write('alice', path, Buffer.from('# 原始设定\n手动新增人物。')));
      const call = {
        name: action === 'delete' ? 'mastra_workspace_delete' : action,
        args: action === 'delete' ? { path } : { path, purpose: 'document', content: '# 原始设定\n保留手动新增人物。' },
      };
      edge.responses.push({ calls: [call] }, { text: 'Blocked.' });
      await (
        await agent[mode]('Change it.', options)
      ).text;
      assert.match((await files.run(scope, () => files.read('alice', path))).toString(), /手动新增人物/);
      assert.match(JSON.stringify(edge.requests.at(-1).messages), /modified since last read/);
      edge.responses.push(
        { calls: [{ name: 'mastra_workspace_read_file', args: { path } }] },
        { calls: [call] },
        { text: 'Done.' },
      );
      await (
        await agent[mode]('Read the latest content, then change it.', options)
      ).text;
      if (action === 'delete') await assert.rejects(() => files.run(scope, () => files.read('alice', path)));
      else assert.match((await files.run(scope, () => files.read('alice', path))).toString(), /保留手动新增人物/);
    });

for (const mode of ['generate', 'stream']) {
  test(mode + ': a failed save survives a different successful save and a completed checklist', async t => {
    const { ConversationFiles } = await import('../src/mastra/services/conversation-files.ts');
    const { createSaveProjectDocumentTool } = await import('../src/mastra/tools/save-project-document.ts');
    const f = await setup(t);
    const edge = await modelServer(t);
    const storage = new LibSQLStore({ id: 'check-saves', url: ':memory:' });
    await storage.init();
    t.after(() => storage.close());
    const files = new ConversationFiles(f.store, storage);
    const scope = { owner: 'alice', root: 'check-saves-' + mode };
    const policy = conversationToolPolicy();
    const agent = new Agent({
      id: 'check-saves',
      name: 'Check saves',
      instructions: 'Save both documents.',
      model: edge.model,
      memory: new Memory({ storage, options: { generateTitle: false, semanticRecall: false } }),
      tools: {
        save_project_document: createSaveProjectDocumentTool(files),
        task_write: taskWriteTool,
        task_complete: taskCompleteTool,
        suggest_replies: suggestRepliesTool,
      },
      inputProcessors: [new TaskStateProcessor(), policy, files.processor(async () => scope)],
      outputProcessors: [policy],
      defaultOptions: { maxSteps: 12, onIterationComplete: taskFinalization(storage) },
    });
    new Mastra({ agents: { agent }, storage, logger: false });
    const task = { id: 'both', content: '保存正文和总览', status: 'pending', activeForm: '保存两份文件' };
    const save = (title, args) => ({
      calls: [
        {
          name: 'save_project_document',
          args: { path: '/projects/雨夜/' + title + '.md', purpose: 'document', ...args },
        },
      ],
    });
    const manuscript = '走廊里没人。甲推开门。';
    if (mode === 'stream') edge.responses.push({ calls: [{ name: 'task_write', args: { tasks: [task] } }] });
    edge.responses.push(
      save('正文', { fromUser: { start: '走廊里没人。', end: '甲转身离开。' } }),
      save('总览', { content: '第一集' }),
    );
    if (mode === 'stream') edge.responses.push({ calls: [{ name: 'task_complete', args: { id: 'both' } }] });
    edge.responses.push(
      { text: '已全部保存。' },
      save('正文', { fromUser: { start: '走廊里没人。', end: '甲推开门。' } }),
      { text: '已补存正文。' },
    );
    const options = runOptions(scope.root);
    const result = await agent[mode]('保存正文和总览。正文如下。\n' + manuscript, options);
    if (mode === 'stream') await result.consumeStream();
    const saved = await files.run(scope, () => files.list('alice'));
    assert.deepEqual(saved.map(file => file.name).sort(), ['00-总览.md', '01-正文.md']);
    assert.equal(
      (await files.run(scope, () => files.read('alice', '/projects/雨夜/01-正文.md'))).toString(),
      manuscript + '\n',
    );
    assert.equal(edge.requests.length, mode === 'stream' ? 7 : 5);
    const count = edge.requests.length;
    await agent.generate('换个话题。', options);
    assert.equal(edge.requests.length, count + 1);
  });
}

test('an ambiguous edit must be relocated before the Agent can finish', async t => {
  const f = await setup(t);
  const edge = await modelServer(t);
  const path = '/scene.md';
  await f.store.write('alice', path, Buffer.from('甲：开门。\n乙：开门。'));
  const storage = new LibSQLStore({ id: 'relocate', url: ':memory:' });
  await storage.init();
  t.after(() => storage.close());
  const agent = new Agent({
    id: 'relocate',
    name: 'Editor',
    model: edge.model,
    instructions: 'Edit only one line.',
    memory: new Memory({ storage, options: { generateTitle: false, semanticRecall: false } }),
    workspace: new Workspace({ filesystem: new UserFilesystem(f.store, 'alice') }),
    inputProcessors: [conversationToolPolicy()],
    defaultOptions: { maxSteps: 8, onIterationComplete: taskFinalization(storage) },
  });
  new Mastra({ agents: { agent }, storage, logger: false });
  const read = { calls: [{ name: 'mastra_workspace_read_file', args: { path } }] };
  const edit = (old_string, new_string) => ({
    calls: [{ name: 'mastra_workspace_edit_file', args: { path, old_string, new_string } }],
  });
  edge.responses.push(
    read,
    edit('开门。', '别开门。'),
    edit('甲：', '甲（低声）：'),
    { text: '已修改。' },
    read,
    edit('乙：开门。', '乙：别开门。'),
    { text: '已改乙。' },
  );
  await agent.generate('甲低声说话，只改乙的台词。', runOptions('relocate'));
  assert.equal((await f.store.read('alice', path)).toString(), '甲（低声）：开门。\n乙：别开门。');
  assert.equal(edge.requests.length, 7);
});

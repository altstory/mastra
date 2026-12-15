import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { Mastra } from '@mastra/core/mastra';
import { Memory } from '@mastra/memory';
import { LibSQLStore } from '@mastra/libsql';
import { Workspace } from '@mastra/core/workspace';
import { z } from 'zod';
import { suggestRepliesTool, finishSuggestedReplies } from '../src/mastra/tools/suggest-replies.ts';
import { conversationToolPolicy } from '../src/mastra/tools/conversation-policy.ts';
import { turnFileChangesProcessor } from '../src/mastra/services/turn-file-changes.ts';
import { UserFilesystem } from '../src/mastra/user-filesystem.ts';
import { setup } from './storage-fixture.mjs';
import { modelServer, runOptions, toolResults } from './tool-fixture.mjs';

const names = body => body.tools?.map(tool => tool.function.name) ?? [];
const simpleTool = (id, execute = async () => 'ok') =>
  createTool({
    id,
    description: id,
    inputSchema: z.object({}),
    execute,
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

test('agent mutations store first and last snapshots on the authenticated conversation turn', async t => {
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
    inputProcessors: [turnFileChangesProcessor()],
  });
  edge.responses.push(
    { calls: [{ name: 'mastra_workspace_write_file', args: { path: '/draft.md', content: 'first edit' } }] },
    { calls: [{ name: 'mastra_workspace_write_file', args: { path: '/draft.md', content: 'final edit' } }] },
    { text: 'Done.' },
  );
  const thread = 'changes-owned';
  await agent.generate('Rewrite my draft.', { ...runOptions(thread), maxSteps: 3 });
  const reopened = await fixture.reopen();
  const changes = await reopened.turnChanges('alice', thread);
  assert.equal(changes.length, 1);
  assert.deepEqual(
    { ...changes[0], turn: undefined, version: undefined },
    { turn: undefined, version: undefined, path: '/draft.md', name: 'draft.md', kind: 'modified', hasDiff: true },
  );
  assert.deepEqual(await reopened.turnDiff('alice', thread, changes[0].turn, '/draft.md'), {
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

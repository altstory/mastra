import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCreatorQuestionTool } from '../src/mastra/tools/creator-question.ts';

const id = 'a'.repeat(64);
const docId = 'b'.repeat(64);
const png = Buffer.from('fake-png-bytes');
const files = { read: async () => png };
const attachments = [
  { id, name: 'ref.png', path: '/uploads/u1/ref.png', mediaType: 'image/png' },
  { id: docId, name: 'notes.txt', path: '/uploads/u2/notes.txt', mediaType: 'text/plain' },
];
const input = { question: '下一步？' };
const run = (tool, resumeData) =>
  tool.execute(input, {
    agent: { resumeData, toolCallId: 't1', suspend: async () => {} },
    requestContext: undefined,
  });

// Image delivery reads files as the authenticated owner, so it needs a request context.
const ctxRun = (tool, resumeData) =>
  tool.execute(input, {
    agent: { agentId: 'creator', resumeData, toolCallId: 't1', suspend: async () => {} },
    requestContext: {
      getRaw: key => (key === 'mastra__altflowAccountResourceId' ? 'res-1' : { id: 'user-1' }),
      get: () => undefined,
    },
  });

test('plain string and multi-select answers are unchanged', async () => {
  const tool = createCreatorQuestionTool(files);
  const text = await run(tool, '开场');
  assert.equal(text.answer, '开场');
  assert.equal(text.attachments, undefined);
  assert.equal(tool.toModelOutput(text), undefined);
  const multi = await run(tool, ['开场', '结尾']);
  assert.deepEqual(multi.answer, ['开场', '结尾']);
  assert.equal(multi.attachments, undefined);
});

test('answer with attachments keeps plain-text answer, lists attachments and adds path markers', async () => {
  const tool = createCreatorQuestionTool(files);
  const result = await run(tool, { answer: '参考这张图', attachments });
  assert.equal(result.answer, '参考这张图');
  assert.deepEqual(
    result.attachments,
    attachments.map(({ id, name, path }) => ({ id, name, path })),
  );
  assert.match(result.content, /User answered: 参考这张图/);
  assert.match(result.content, /<attachment>\n\/uploads\/u1\/ref\.png\n<\/attachment>/);
  assert.match(result.content, /<attachment>\n\/uploads\/u2\/notes\.txt\n<\/attachment>/);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(png.toString('base64')));
});

test('image attachments reach the model output as image parts, documents stay path-only', async () => {
  const tool = createCreatorQuestionTool(files);
  const result = await ctxRun(tool, { answer: '', attachments });
  assert.equal(result.answer, '');
  const output = tool.toModelOutput(result);
  assert.equal(output.type, 'content');
  const images = output.value.filter(part => part.type === 'image-data');
  assert.deepEqual(images, [{ type: 'image-data', data: png.toString('base64'), mediaType: 'image/png' }]);
  assert.match(output.value[0].text, /notes\.txt/);
});

test('unreadable images and tools without file access degrade to text', async () => {
  const broken = createCreatorQuestionTool({ read: async () => Promise.reject(new Error('gone')) });
  const result = await ctxRun(broken, { answer: 'x', attachments });
  assert.equal(result.isError, false);
  assert.equal(broken.toModelOutput(result), undefined);
  const bare = createCreatorQuestionTool();
  assert.equal(bare.toModelOutput(await ctxRun(bare, { answer: 'x', attachments })), undefined);
});

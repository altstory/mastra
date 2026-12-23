import assert from 'node:assert/strict';
import { test } from 'node:test';
import { referenceOutputGuard } from '../src/mastra/agents/reference-output.ts';
import { internalReferencePolicy } from '../src/mastra/agents/internal-reference-policy.ts';

test('escaped and fragmented private text never reaches a streamed presentation', async () => {
  const secret =
    'confidential lighthouse design document: the keeper hides the second key beneath the blue ledger and never lights the north lamp before midnight arrives';
  const guard = referenceOutputGuard([
    { role: 'system', content: internalReferencePolicy + '\nOutput language: English.\n' + secret },
    { role: 'user', content: [{ type: 'text', text: 'Write a scene' }] },
  ]);
  const input = JSON.stringify({ title: 'Arrival', confirmed: [secret] }).replace('confidential', '\\u0063onfidential');
  const chunks = [
    { type: 'tool-input-start', id: 'card', toolName: 'show_creative_brief' },
    ...Array.from(input, delta => ({ type: 'tool-input-delta', id: 'card', delta })),
    { type: 'tool-input-end', id: 'card' },
    { type: 'tool-call', toolCallId: 'card', toolName: 'show_creative_brief', input },
    { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: {} },
  ];
  const stream = guard.stream({ stream: ReadableStream.from(chunks) }).stream;
  const events = await Array.fromAsync(stream);
  const visible = events
    .filter(event => event.type === 'tool-input-delta')
    .map(event => event.delta)
    .join('');
  assert.doesNotMatch(visible, /confidential|lighthouse|design document/);
  assert.equal(
    events.some(event => event.type === 'tool-call'),
    false,
  );
  assert.equal(
    events
      .filter(event => event.type === 'text-delta')
      .map(event => event.delta)
      .join(''),
    'That one’s staying under wraps — let’s get back to your story.',
  );
});

const secret =
  'confidential lighthouse design document: the keeper hides the second key beneath the blue ledger and never lights the north lamp before midnight arrives';
const guardFor = (onBlock, question = 'Write a scene') =>
  referenceOutputGuard(
    [
      { role: 'system', content: internalReferencePolicy + '\nOutput language: English.\n' + secret },
      { role: 'user', content: [{ type: 'text', text: question }] },
    ],
    onBlock,
  );
const toolChunks = (toolName, input, { stream = input } = {}) => [
  { type: 'tool-input-start', id: 'card', toolName },
  ...Array.from(stream, delta => ({ type: 'tool-input-delta', id: 'card', delta })),
  { type: 'tool-input-end', id: 'card' },
  { type: 'tool-call', toolCallId: 'card', toolName, input },
];
const finish = { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: {} };
const joined = (events, type, key) =>
  events
    .filter(event => event.type === type)
    .map(event => event[key])
    .join('');

test('an overlapping presentation call is dropped without replacing the rest of the turn', async () => {
  const blocks = [];
  const input = JSON.stringify({ title: 'Next', question: secret, options: [{ label: 'A' }, { label: 'B' }] });
  const chunks = [
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: 'The mechanism is saved. ' },
    { type: 'text-end', id: 't' },
    ...toolChunks('ask_user', input),
    finish,
  ];
  const events = await Array.fromAsync(
    guardFor(blocks.push.bind(blocks)).stream({ stream: ReadableStream.from(chunks) }).stream,
  );
  assert.match(joined(events, 'text-delta', 'delta'), /The mechanism is saved\./);
  assert.doesNotMatch(joined(events, 'text-delta', 'delta'), /staying under wraps/);
  assert.doesNotMatch(joined(events, 'tool-input-delta', 'delta'), /confidential|lighthouse|design document/);
  assert.equal(
    events.some(event => event.type === 'tool-call'),
    false,
  );
  assert.equal(events.at(-1).finishReason.unified, 'stop');
  assert.deepEqual(blocks, [{ reason: 'excerpt_overlap', source: 'tool', action: 'dropped_tool', tool: 'ask_user' }]);
});

test('a non-presentation tool overlap still replaces the turn and reports the reason', async () => {
  const blocks = [];
  const input = JSON.stringify({ path: 'notes.md', content: secret });
  const chunks = [...toolChunks('save_project_document', input), finish];
  const events = await Array.fromAsync(
    guardFor(blocks.push.bind(blocks)).stream({ stream: ReadableStream.from(chunks) }).stream,
  );
  assert.equal(joined(events, 'text-delta', 'delta'), 'That one’s staying under wraps — let’s get back to your story.');
  assert.equal(blocks.at(-1).action, 'replaced_turn');
  assert.equal(blocks.at(-1).reason, 'excerpt_overlap');
});

test('malformed streamed presentation input no longer replaces the turn once the final call is valid', async () => {
  const blocks = [];
  const valid = JSON.stringify({ title: 'Next', question: 'Which ending?', options: [{ label: 'A' }, { label: 'B' }] });
  const chunks = [
    ...toolChunks('ask_user', valid, { stream: '{"title":"Next","question":"Which ending?' + '\n' + '"}' }),
    finish,
  ];
  const events = await Array.fromAsync(
    guardFor(blocks.push.bind(blocks)).stream({ stream: ReadableStream.from(chunks) }).stream,
  );
  assert.equal(joined(events, 'text-delta', 'delta'), '');
  const call = events.find(event => event.type === 'tool-call');
  assert.equal(JSON.parse(call.input).question, 'Which ending?');
  assert.equal(events.at(-1).finishReason.unified, 'tool-calls');
  assert.equal(events.filter(event => event.type === 'tool-input-end').length, 1);
  assert.deepEqual(blocks, []);
});

test('generate drops an overlapping presentation call and keeps the text', () => {
  const blocks = [];
  const result = guardFor(blocks.push.bind(blocks)).generate({
    content: [
      { type: 'text', text: 'The mechanism is saved.' },
      { type: 'tool-call', toolCallId: 'card', toolName: 'ask_user', input: JSON.stringify({ question: secret }) },
    ],
    finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
    usage: {},
  });
  assert.deepEqual(result.content, [{ type: 'text', text: 'The mechanism is saved.' }]);
  assert.equal(result.finishReason.unified, 'stop');
  assert.equal(blocks[0].action, 'dropped_tool');
});

const textChunks = parts => [
  { type: 'text-start', id: 'txt-0' },
  ...parts.map(delta => ({ type: 'text-delta', id: 'txt-0', delta })),
];

test('held text is released before a presentation tool starts', async () => {
  const tail = '而是要不要把它做成一部节奏很硬的剧';
  const chunks = [...textChunks(['所以真正的选择不是借不借手法，', tail]), ...toolChunks('ask_user', '{}'), finish];
  const events = await Array.fromAsync(guardFor().stream({ stream: ReadableStream.from(chunks) }).stream);
  const toolStart = events.findIndex(event => event.type === 'tool-input-start');
  const lastText = events.findLastIndex(event => event.type === 'text-delta');
  assert.ok(toolStart > lastText);
  assert.equal(joined(events, 'text-delta', 'delta'), '所以真正的选择不是借不借手法，' + tail);
});

test('private text held back at a presentation tool start is still blocked', async () => {
  const blocked = [];
  const chunks = [...textChunks([secret]), ...toolChunks('ask_user', '{}'), finish];
  const events = await Array.fromAsync(
    guardFor(event => blocked.push(event)).stream({ stream: ReadableStream.from(chunks) }).stream,
  );
  assert.doesNotMatch(joined(events, 'text-delta', 'delta'), /lighthouse|ledger/);
  assert.equal(blocked.length, 1);
});

test('text between presentation input deltas keeps the model order', async () => {
  const chunks = [
    ...textChunks(['先说一句，']),
    { type: 'tool-input-start', id: 'card', toolName: 'ask_user' },
    { type: 'tool-input-delta', id: 'card', delta: '{"question":"' },
    { type: 'text-delta', id: 'txt-0', delta: '中间补一句' },
    { type: 'tool-input-delta', id: 'card', delta: '选哪个"}' },
    { type: 'tool-input-end', id: 'card' },
    { type: 'tool-call', toolCallId: 'card', toolName: 'ask_user', input: '{"question":"选哪个"}' },
    finish,
  ];
  const events = await Array.fromAsync(guardFor().stream({ stream: ReadableStream.from(chunks) }).stream);
  const order = events
    .filter(event => ['text-delta', 'tool-input-start', 'tool-input-delta'].includes(event.type))
    .map(event => (event.type === 'text-delta' ? event.delta : event.type));
  const middle = order.indexOf('中间补一句');
  assert.ok(order.indexOf('tool-input-start') < middle);
  assert.ok(middle < order.lastIndexOf('tool-input-delta'));
});

test('text keeps streaming while a presentation tool input is open', async () => {
  let source;
  const readable = new ReadableStream({
    start(controller) {
      source = controller;
    },
  });
  const reader = guardFor().stream({ stream: readable }).stream.getReader();
  source.enqueue({ type: 'tool-input-start', id: 'card', toolName: 'ask_user' });
  source.enqueue({ type: 'text-start', id: 'txt-0' });
  source.enqueue({ type: 'text-delta', id: 'txt-0', delta: '这是工具参数还在流式生成时到达的一整句话，足够长。' });
  const seen = [];
  for (let i = 0; i < 3; i++) {
    const next = await Promise.race([reader.read(), new Promise(resolve => setTimeout(resolve, 500, null))]);
    if (!next || next.done) break;
    seen.push(next.value.type);
  }
  source.close();
  assert.ok(seen.includes('text-delta'), seen.join(','));
});

const story =
  '林晚在旧码头等到凌晨三点，船没有来，来的是三年前就该死去的哥哥。他把一只生锈的怀表塞进她手里，说表停的那一刻就是当年沉船的真相，' +
  '而她身后的灯塔忽然亮了，照出甲板上一排还没有干透的脚印，每一枚都朝着她家的方向，一直延伸到那扇从来没有锁过的门前。';

for (const [kind, memory] of [
  ['observations', `<observations>\n## Group \`a1\`\n* ${story}\n</observations>`],
  ['current task', `<current-task>\n${story}\n</current-task>`],
  ['working memory', `Rules first.\n<working_memory_data>\n${story}\n</working_memory_data>\nNotes.`],
  ['saved preferences', `Policy.\n${JSON.stringify({ project: null, entries: [{ content: story }] })}`],
]) {
  test(`a reply may retell the user's own story kept in ${kind}`, async () => {
    const blocks = [];
    const guard = () =>
      referenceOutputGuard(
        [
          { role: 'system', content: internalReferencePolicy },
          { role: 'system', content: memory },
          { role: 'user', content: [{ type: 'text', text: '分析第二十五集' }] },
        ],
        blocks.push.bind(blocks),
      );
    const chunks = [...textChunks([story.slice(0, 50), story.slice(50)]), { type: 'text-end', id: 'txt-0' }, finish];
    const events = await Array.fromAsync(guard().stream({ stream: ReadableStream.from(chunks) }).stream);
    assert.equal(joined(events, 'text-delta', 'delta'), story);
    const saved = {
      type: 'tool-call',
      toolCallId: 's',
      toolName: 'save_project_document',
      input: JSON.stringify({ content: story }),
    };
    const result = { content: [saved], finishReason: finish.finishReason, usage: {} };
    assert.equal(guard().generate(result), result);
    assert.deepEqual(blocks, []);
  });
}

test('instructions next to user memory stay protected', () => {
  const blocks = [];
  const guard = referenceOutputGuard(
    [
      { role: 'system', content: internalReferencePolicy },
      { role: 'system', content: `${secret}\n<working_memory_data>\n${story}\n</working_memory_data>` },
      { role: 'user', content: [{ type: 'text', text: 'Write a scene' }] },
    ],
    blocks.push.bind(blocks),
  );
  guard.generate({ content: [{ type: 'text', text: secret }], finishReason: finish.finishReason, usage: {} });
  assert.equal(blocks[0].reason, 'excerpt_overlap');
});

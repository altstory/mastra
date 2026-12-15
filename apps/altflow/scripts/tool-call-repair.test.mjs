import assert from 'node:assert/strict';
import { test } from 'node:test';
import { repairToolCallInput } from '../src/mastra/agents/tool-call-repair.ts';

test('valid tool-call input is returned unchanged', () => {
  const input = '{"title":"A","options":[{"label":"x"}]}';
  assert.equal(repairToolCallInput(input), input);
  const tokens = '{"a":1}<|call|>';
  assert.equal(repairToolCallInput(tokens), tokens);
});

test('common model JSON mistakes are repaired into an object', () => {
  for (const broken of [
    '{"title":"A","question":"选哪个？",}',
    '{"title":"A" "question":"选哪个？"}',
    '{"title":"A","question":"他说"你好"然后走了","options":[{"label":"甲"},{"label":"乙"}]}',
    '{"title":"A","question":"第一行\n第二行"}',
    "{'title':'A','question':'选哪个？'}",
    '{"title":"A","options":[{"label":"甲"},{"label":"乙"}',
  ]) {
    const repaired = repairToolCallInput(broken);
    const value = JSON.parse(repaired);
    assert.equal(typeof value, 'object');
    assert.equal(value.title, 'A', broken);
  }
  assert.equal(
    JSON.parse(repairToolCallInput('{"title":"A","question":"他说"你好"然后走了"}')).question,
    '他说"你好"然后走了',
  );
});

test('task text keeps the file path, embedded JSON and following tasks', () => {
  const input =
    '{"tasks":[{"id":"ep5_outline","content":"她打开 C:\\\\story\\\\草稿，屏幕显示 {"结局":"重逢"}）","status":"in_progress"},{"id":"ep5_revise","content":"改稿","status":"pending"}]}';
  assert.deepEqual(JSON.parse(repairToolCallInput(input, 'task_write')), {
    tasks: [
      { id: 'ep5_outline', content: '她打开 C:\\story\\草稿，屏幕显示 {"结局":"重逢"}）', status: 'in_progress' },
      { id: 'ep5_revise', content: '改稿', status: 'pending' },
    ],
  });
});

test('quoted snippets stay literal across arrays, escaped dialogue and nested braces', () => {
  const input = '{"question":"他说\\"看这里\\"\\n["甲","乙"] 或 { "值": ["}","{"] }？","options":["甲","乙"]}';
  assert.deepEqual(JSON.parse(repairToolCallInput(input, 'ask_user')), {
    question: '他说"看这里"\n["甲","乙"] 或 { "值": ["}","{"] }？',
    options: ['甲', '乙'],
  });
});

test('input that cannot become an object is left for the model to retry', () => {
  for (const hopeless of ['', 'not json at all', '[1,2,3]', '"just a string"', '42']) {
    assert.equal(repairToolCallInput(hopeless), hopeless);
  }
});

test('properties written after a prematurely closed object are merged back into it', () => {
  const real =
    '{"context":"大纲已出，只有EP01要定调。","options":[{"description":"开场三十秒给明白：对空牢房叫一句“系统”。","label":"明说穿越","recommended":true},{"description":"只让他“懂得太多”。","label":"不明说"}],"previewId":"work-87a737ea","question":"许七安的「穿越」在第一集怎么处理？"},"title":"穿越设定的处理"}';
  const value = JSON.parse(repairToolCallInput(real));
  assert.equal(value.title, '穿越设定的处理');
  assert.equal(value.question, '许七安的「穿越」在第一集怎么处理？');
  assert.equal(value.options.length, 2);
  assert.equal(value.previewId, 'work-87a737ea');

  const several = JSON.parse(repairToolCallInput('{"a":{"b":"}"},"c":"x"},"title":"T","n":2}'));
  assert.deepEqual(several, { title: 'T', n: 2, a: { b: '}' }, c: 'x' });

  const truncated = JSON.parse(repairToolCallInput('{"question":"q"},"title":"T'));
  assert.deepEqual(truncated, { title: 'T', question: 'q' });

  const conflict = JSON.parse(repairToolCallInput('{"title":"first"},"title":"second"}'));
  assert.equal(conflict.title, 'first');
});

test('text after a closed object that is not more properties is never turned into an array', () => {
  for (const input of ['{"a":1} trailing words', '{"a":1},[1,2]', '{"a":1}{"b":2}']) {
    const out = repairToolCallInput(input);
    if (out === input) continue;
    const value = JSON.parse(out);
    assert.equal(Array.isArray(value), false, input);
    assert.equal(typeof value, 'object', input);
  }
});

function captureWarnings(run) {
  const lines = [];
  const original = console.warn;
  console.warn = line => lines.push(String(line));
  try {
    return { result: run(), lines };
  } finally {
    console.warn = original;
  }
}

test('unrepairable input is logged once with a bounded snippet and returned unchanged', () => {
  const body = '甲'.repeat(500);
  const hopeless = `{"title":"T","question":"${body}" @@ "options":[${'x'.repeat(500)}`;
  const { result, lines } = captureWarnings(() => repairToolCallInput(`[1,${hopeless}`, 'ask_user'));
  assert.equal(result, `[1,${hopeless}`);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].startsWith('[altflow tool-repair] '));
  const log = JSON.parse(lines[0].slice('[altflow tool-repair] '.length));
  assert.equal(log.tool, 'ask_user');
  assert.equal(log.inputLength, hopeless.length + 3);
  assert.equal(typeof log.error, 'string');
  assert.ok(log.snippet.length <= 200 || (log.head.length <= 100 && log.tail.length <= 100));
  assert.ok(lines[0].length < 1200, 'never logs the whole input');
  assert.ok(!/[甲T@]|title|question|options/u.test(lines[0]), 'never logs user text, only JSON structure');
  assert.match(log.snippet ?? log.head, /^[{}[\]:,"\\\sx]+$/u);
});

test('valid, repaired and empty input produce no log line', () => {
  const { lines } = captureWarnings(() => {
    repairToolCallInput('{"a":1}', 'ask_user');
    repairToolCallInput('{"a":1,}', 'ask_user');
    repairToolCallInput('', 'ask_user');
    repairToolCallInput('   ', 'ask_user');
  });
  assert.deepEqual(lines, []);
});

test('a non-object payload is logged without a position', () => {
  const { result, lines } = captureWarnings(() => repairToolCallInput('[1,2,3]'));
  assert.equal(result, '[1,2,3]');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /not a JSON object/);
});

test('arguments that were cut off are repaired and logged with the structure around the cut', () => {
  const cut = '{"context":"甲乙丙","options":[{"label":"丁"}],"previewId":';
  const { result, lines } = captureWarnings(() => repairToolCallInput(cut, 'ask_user'));
  assert.deepEqual(JSON.parse(result), { context: '甲乙丙', options: [{ label: '丁' }], previewId: null });
  assert.equal(lines.length, 1);
  const log = JSON.parse(lines[0].slice('[altflow tool-repair] '.length));
  assert.equal(log.outcome, 'truncated');
  assert.equal(log.tool, 'ask_user');
  assert.equal(log.inputLength, cut.length);
  assert.ok(!/[甲乙丙丁]|context|options|label|previewId/u.test(lines[0]), 'never logs user text or key names');
  assert.match(log.snippet ?? log.tail, /"x+":$/u);
});

test('repaired input that was not cut off stays silent', () => {
  const { lines } = captureWarnings(() => {
    repairToolCallInput('{"a":1,}', 'ask_user');
    repairToolCallInput('{"a":"x" "b":2}', 'ask_user');
  });
  assert.deepEqual(lines, []);
});

test('a property written without a colon or quotes keeps its text up to the next property', () => {
  const input =
    '{"options":[{"label":"甲","description":"先抛问题"},{"label":"乙"}],"previewId":"work-ab12cd34","question" 你心里想碰哪个方向，还是先出几个"味道"给你挑？,"selectionMode":"single_select","title":"方向"}';
  assert.deepEqual(JSON.parse(repairToolCallInput(input, 'ask_user')), {
    options: [{ label: '甲', description: '先抛问题' }, { label: '乙' }],
    previewId: 'work-ab12cd34',
    question: '你心里想碰哪个方向，还是先出几个"味道"给你挑？',
    selectionMode: 'single_select',
    title: '方向',
  });
});

test('a missing colon before the last property and before a quoted value are both restored', () => {
  assert.deepEqual(JSON.parse(repairToolCallInput('{"title":"方向","question" 选哪个？}', 'ask_user')), {
    title: '方向',
    question: '选哪个？',
  });
  assert.deepEqual(JSON.parse(repairToolCallInput('{"title":"方向","question" "选哪个？"}', 'ask_user')), {
    title: '方向',
    question: '选哪个？',
  });
});

test('a missing colon with nothing after it is still left for the model to retry', () => {
  const input = '{"title":"方向","question"}';
  assert.equal(repairToolCallInput(input, 'ask_user'), input);
});

// Shape seen on dev 2026-12-11: ask_user closed with `}]` as if the question sat in an array, then added `title`.
test('properties after an early close with stray array closers are merged back', () => {
  const input =
    '{"options": [{"label": "甲"}, {"label": "乙"}], "previewId": "work-ab12cd34", "question": "选哪个？"}], "title": "方向"}';
  assert.deepEqual(JSON.parse(repairToolCallInput(input, 'ask_user')), {
    options: [{ label: '甲' }, { label: '乙' }],
    previewId: 'work-ab12cd34',
    question: '选哪个？',
    title: '方向',
  });
  const repeated = JSON.parse(repairToolCallInput('{"question":"前"}]},"question":"后","title":"方向"}', 'ask_user'));
  assert.deepEqual(repeated, { question: '前', title: '方向' });
});

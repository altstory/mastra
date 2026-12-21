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

test('repair diagnostics omit tool arguments and only report malformed or truncated input', async () => {
  const { execFileSync } = await import('node:child_process');
  const cut = '{"context":"甲乙丙","options":[{"label":"丁"}],"previewId":';
  const hopeless = '[1,{"private":"SENSITIVE_FIXTURE_CONTENT" @@ ';
  const logs = execFileSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      "import {repairToolCallInput} from './src/mastra/agents/tool-call-repair.ts';for(const input of JSON.parse(process.argv[1]))repairToolCallInput(input,'ask_user');",
      JSON.stringify(['', '   ', '{"a":1}', '{"a":1,}', '{"a":"x" "b":2}', hopeless, '[1,2,3]', cut]),
    ],
    { encoding: 'utf8', cwd: new URL('../', import.meta.url) },
  );
  assert.doesNotMatch(logs, /甲乙丙|previewId|SENSITIVE_FIXTURE_CONTENT|private/);
  const rows = logs
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  assert.deepEqual(
    rows.map(row => row.outcome),
    ['unrepairable', 'unrepairable', 'truncated'],
  );
  assert.ok(rows.every(row => row.level === 'warn' && row.tool === 'ask_user' && row.message && row.error_code));
  assert.equal(rows[2].bytes, Buffer.byteLength(cut));
  assert.equal(repairToolCallInput(hopeless), hopeless);
  assert.equal(repairToolCallInput('[1,2,3]'), '[1,2,3]');
  assert.deepEqual(JSON.parse(repairToolCallInput(cut)), {
    context: '甲乙丙',
    options: [{ label: '丁' }],
    previewId: null,
  });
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

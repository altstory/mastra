import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  creativeWorkSchema,
  creativeWorkTool,
  normalizeCreativeWork,
  shownWorkId,
} from '../src/mastra/tools/creative-work.ts';
import { creatorQuestionTool } from '../src/mastra/tools/creator-question.ts';

const script = {
  kind: 'script',
  title: 'Salt',
  start: 'start',
  scenes: [
    {
      id: 'start',
      title: 'Table',
      blocks: [{ type: 'action', text: 'A jar slides across the table.' }],
      choices: [
        { label: 'Hide it', to: 'safe' },
        { label: 'Ask the waiter', to: 'caught' },
      ],
    },
    {
      id: 'safe',
      title: 'Clue',
      blocks: [{ type: 'dialogue', speaker: 'Yamada', text: 'We can leave together.' }],
      ending: 'Safe',
    },
    { id: 'caught', title: 'Trap', blocks: [{ type: 'action', text: 'The door locks.' }], ending: 'Caught' },
  ],
};
test('playable previews accept branching paths and merges that reach endings', () => {
  assert.equal(creativeWorkSchema.safeParse(script).success, true);
  const merged = structuredClone(script);
  merged.scenes[2] = { ...merged.scenes[2], ending: undefined, choices: [{ label: 'Escape the trap', to: 'safe' }] };
  assert.equal(creativeWorkSchema.safeParse(merged).success, true);
});
for (const [name, mutate] of [
  [
    'missing entry',
    work => {
      work.start = 'missing';
    },
  ],
  [
    'dangling choice',
    work => {
      work.scenes[0].choices[0].to = 'missing';
    },
  ],
  [
    'duplicate scene IDs',
    work => {
      work.scenes[2].id = 'safe';
    },
  ],
  [
    'unreachable scenes',
    work => {
      work.scenes[0].choices.pop();
    },
  ],
  [
    'endless cycles',
    work => {
      work.scenes[1].ending = undefined;
      work.scenes[1].choices = [{ label: 'Again', to: 'safe' }];
    },
  ],
  [
    'choices at an ending',
    work => {
      work.scenes[0].ending = 'Done';
    },
  ],
  [
    'dead end without a conclusion',
    work => {
      work.scenes[1].ending = undefined;
    },
  ],
])
  test(`playable previews reject ${name} before displaying a broken path`, () => {
    const work = structuredClone(script);
    mutate(work);
    assert.equal(creativeWorkSchema.safeParse(work).success, false);
  });
test('relationships reference actual, distinct characters and allow several relationships', () => {
  const character = name => ({ name, role: 'hunter', desire: 'escape', obstacle: 'fear', change: 'trust' });
  const work = {
    kind: 'characters',
    title: 'Hunters',
    characters: [character('A'), character('B')],
    relationships: [{ from: 'A', to: 'B', label: 'trust', tension: 'a hidden clue' }],
  };
  assert.equal(creativeWorkSchema.safeParse(work).success, true);
  work.relationships[0].to = 'C';
  assert.equal(creativeWorkSchema.safeParse(work).success, false);
  work.relationships[0].to = 'A';
  assert.equal(creativeWorkSchema.safeParse(work).success, false);
});
test('revision previews allow additions and deletions but reject two empty versions', () => {
  for (const [before, after, valid] of [
    ['', 'new', true],
    ['old', '', true],
    ['', '', false],
  ]) {
    assert.equal(
      creativeWorkSchema.safeParse({ kind: 'revision', title: 'Change', reason: 'Feedback', before, after }).success,
      valid,
    );
  }
});

test('playable excerpts allow returning to a hub when an ending remains reachable', () => {
  const work = structuredClone(script);
  work.scenes[1].ending = undefined;
  work.scenes[1].choices = [{ label: 'Return', to: 'start' }];
  assert.equal(creativeWorkSchema.safeParse(work).success, true);
});

test('arrays encoded as JSON strings are decoded before validation, at every nesting level', () => {
  const beats = [{ title: 'Opening', summary: 'The jar appears.' }];
  const outline = { kind: 'outline', title: 'Plan', beats: JSON.stringify(beats) };
  assert.equal(creativeWorkSchema.safeParse(outline).success, false);
  assert.deepEqual(normalizeCreativeWork(outline).beats, beats);
  assert.equal(creativeWorkSchema.safeParse(normalizeCreativeWork(outline)).success, true);

  const encodedScript = { ...script, scenes: JSON.stringify(script.scenes) };
  assert.equal(creativeWorkSchema.safeParse(normalizeCreativeWork(encodedScript)).success, true);
  assert.equal(creativeWorkSchema.safeParse(normalizeCreativeWork(JSON.stringify(encodedScript))).success, true);

  const nested = {
    ...script,
    scenes: script.scenes.map(scene => ({ ...scene, blocks: JSON.stringify(scene.blocks) })),
  };
  assert.equal(creativeWorkSchema.safeParse(normalizeCreativeWork(nested)).success, true);
});

test('truncated or oversized encoded arrays still fail validation', () => {
  const broken = { kind: 'outline', title: 'Plan', beats: '[{"title":"Opening","summary":"x"' };
  assert.equal(creativeWorkSchema.safeParse(normalizeCreativeWork(broken)).success, false);
  const tooMany = Array.from({ length: 13 }, (_, i) => ({ title: `Beat ${i}`, summary: 'x' }));
  const oversized = { kind: 'outline', title: 'Plan', beats: JSON.stringify(tooMany) };
  assert.equal(creativeWorkSchema.safeParse(normalizeCreativeWork(oversized)).success, false);
});

test('shown work ids are short, stable and valid previewId values', () => {
  const id = shownWorkId('call_7cf2c3757b7a4d07b9a47cfa');
  assert.match(id, /^work-[a-z0-9]{8}$/);
  assert.equal(id, shownWorkId('call_7cf2c3757b7a4d07b9a47cfa'));
});

const messages = work => {
  const result = creativeWorkSchema.safeParse(work);
  assert.equal(result.success, false);
  return result.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message }));
};

test('rejections name the offending character, scene or target so the model can fix everything in one call', () => {
  const character = name => ({ name, role: 'hunter', desire: 'escape', obstacle: 'fear', change: 'trust' });
  const people = {
    kind: 'characters',
    title: 'Hunters',
    characters: [character('Ann'), character('Ann'), character('Bo')],
    relationships: [
      { from: 'Ann', to: 'Player', label: 'trust', tension: 'a clue' },
      { from: 'Nobody', to: 'Bo', label: 'trust', tension: 'a clue' },
      { from: 'Bo', to: 'Bo', label: 'self', tension: 'doubt' },
    ],
  };
  const found = messages(people);
  assert.deepEqual(
    found.map(item => item.path),
    ['characters', 'relationships.0.to', 'relationships.1.from', 'relationships.2'],
  );
  assert.match(found[0].message, /「Ann」/);
  assert.match(found[1].message, /人物表里没有「Player」，to 必须用 characters 里的精确 name/);
  assert.match(found[2].message, /没有「Nobody」，from 必须/);
  assert.match(found[3].message, /同一个人物「Bo」/);

  const broken = structuredClone(script);
  broken.start = 'nowhere';
  broken.scenes[0].choices[0].to = 'ghost';
  broken.scenes[1].ending = undefined;
  broken.scenes.push({ id: 'island', title: 'Island', blocks: [{ type: 'action', text: 'Alone.' }], ending: 'Lost' });
  broken.scenes.push({
    id: 'both',
    title: 'Both',
    blocks: [{ type: 'action', text: 'Hm.' }],
    ending: 'X',
    choices: [{ label: 'Go', to: 'safe' }],
  });
  const text = messages(broken)
    .map(item => item.message)
    .join('|');
  assert.match(text, /start 指向的场景「nowhere」不存在/);
  assert.match(text, /场景「start」的选项「Hide it」指向不存在的场景「ghost」/);
  assert.match(text, /场景「safe」既没有 choices 也没有 ending.*并入上一场景/);
  assert.match(text, /场景「both」同时有 choices 和 ending/);
  assert.match(text, /走不到任何结局：「safe」/);
  assert.match(text, /无法到达：.*「island」/);
  assert.doesNotMatch(text, /Use either|must be unique|does not exist/);

  const twins = structuredClone(script);
  twins.scenes[2].id = 'safe';
  assert.match(
    messages(twins)
      .map(item => item.message)
      .join('|'),
    /场景 id 不能重复，重复的有：「safe」/,
  );
});

test('ask_user advertises only previewId to the model but still accepts and validates a replayed inline preview', async () => {
  const schema = creatorQuestionTool.inputSchema['~standard'];
  const advertised = schema.jsonSchema.input({ target: 'draft-07' });
  assert.equal('preview' in advertised.properties, false);
  assert.ok(advertised.properties.previewId);
  assert.ok(JSON.stringify(advertised).length < 2500, 'the 7-kind work union must not be embedded');
  assert.ok(
    'preview' in creatorQuestionTool.suspendSchema['~standard'].jsonSchema.input({ target: 'draft-07' }).properties,
  );
  assert.doesNotMatch(creatorQuestionTool.description, /内嵌 preview|在 preview/);
  assert.match(creatorQuestionTool.description, /「」/);

  const replayed = {
    question: 'Keep this?',
    options: [{ label: 'A' }, { label: 'B' }],
    preview: { kind: 'excerpt', title: 'Draft', text: 'A jar.' },
  };
  const ok = await schema.validate(replayed);
  assert.equal(ok.issues, undefined);
  assert.deepEqual(ok.value.preview, replayed.preview);
  const document = await schema.validate({
    ...replayed,
    preview: { kind: 'document', title: 'Draft', markdown: '# Saved manuscript' },
  });
  assert.equal(document.issues, undefined);
  assert.deepEqual(document.value.preview.sections, []);
  const bad = await schema.validate({ ...replayed, preview: { kind: 'excerpt', title: 'Draft' } });
  assert.ok(bad.issues?.length, 'an invalid inline preview is still rejected');
});

test('show_creative_work tells the model every scene needs choices or an ending', () => {
  assert.match(creativeWorkTool.description, /过渡场景并入上一场景或只给一个选项/);
});

test('document display advertises one outer source path and excludes output-only manuscript fields', async () => {
  const { createCreativeWorkTool } = await import('../src/mastra/tools/creative-work.ts');
  const tool = createCreativeWorkTool({ read: async () => Buffer.from('saved') });
  const schema = tool.inputSchema['~standard'].jsonSchema.input({ target: 'draft-07' });
  const document = schema.properties.work.anyOf.find(option => option.properties.kind.const === 'document');
  assert.deepEqual(Object.keys(document.properties).sort(), ['kind', 'summary', 'title']);
  assert.ok(schema.properties.sourcePath);
});

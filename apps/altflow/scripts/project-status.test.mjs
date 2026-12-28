import assert from 'node:assert/strict';
import { test } from 'node:test';
import { context } from './tool-fixture.mjs';
import { createProjectStatusTool, describeProjects } from '../src/mastra/tools/project-status.ts';

const at = '2026-11-24T00:00:00.000Z';
const files = paths => paths.map(path => ({ path, updatedAt: at }));

test('without a project name every project folder is listed, ignoring other files', () => {
  const result = describeProjects(
    files(['/projects/雨夜/01-创意构思.md', '/projects/长街/03-人物设计.md', '/notes/a.md']),
  );
  assert.deepEqual(result, { projects: ['雨夜', '长街'].sort() });
});

test('a named project lists its generated documents by number and continues legacy numbering', () => {
  const result = describeProjects(
    [
      ...files([
        '/projects/雨夜/05-互动设计.md',
        '/projects/雨夜/00-需求确认.md',
        '/projects/雨夜/02-人物设计.md',
        '/projects/雨夜/旧笔记.md',
        '/projects/长街/99-大纲.md',
      ]),
      { path: '/projects/雨夜/98-原著.md', updatedAt: at, source: 'upload' },
    ],
    '雨夜',
  );
  assert.equal(result.exists, true);
  assert.deepEqual(
    result.documents.map(file => file.name),
    ['00-需求确认.md', '02-人物设计.md', '05-互动设计.md', '旧笔记.md'],
  );
  assert.equal(result.nextNumber, '100');
});

test('an unknown project continues the conversation sequence', () => {
  const result = describeProjects(files(['/projects/雨夜/01-创意构思.md']), '不存在');
  assert.equal(result.exists, false);
  assert.deepEqual(result.documents, []);
  assert.equal(result.nextNumber, '02');
});

test('the tool lists files for the calling user only', async () => {
  const owners = [];
  const tool = createProjectStatusTool({
    files: {
      list: async owner => {
        owners.push(owner);
        return files(['/projects/雨夜/01-创意构思.md']);
      },
    },
  });
  const result = await tool.execute(
    { project: '雨夜' },
    { requestContext: context('alice'), agent: { agentId: 'creator-agent', threadId: 't', toolCallId: 'c' } },
  );
  assert.deepEqual(owners, ['alice']);
  assert.equal(result.documents[0].name, '01-创意构思.md');
  assert.equal(result.ledger, undefined);
});

test('a named project also reports its ledger counts and unrevealed foreshadows', async () => {
  const tool = createProjectStatusTool({
    files: { list: async () => files(['/projects/雨夜/01-创意构思.md']) },
    ledger: {
      read: async (owner, project) => {
        assert.deepEqual([owner, project], ['alice', '雨夜']);
        return [{ kind: 'character' }, { kind: 'foreshadow' }, { kind: 'foreshadow', revealedEpisode: 3 }];
      },
    },
  });
  const agent = { agentId: 'creator-agent', threadId: 't', toolCallId: 'c' };
  const named = await tool.execute({ project: '雨夜' }, { requestContext: context('alice'), agent });
  assert.deepEqual(named.ledger, { counts: { character: 1, foreshadow: 2 }, openForeshadows: 1 });
  const listing = await tool.execute({}, { requestContext: context('alice'), agent });
  assert.equal(listing.ledger, undefined);
});

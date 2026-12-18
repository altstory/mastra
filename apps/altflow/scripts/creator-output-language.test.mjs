import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MessageList, createSignal } from '@mastra/core/agent';
import { RequestContext } from '@mastra/core/request-context';
import { creatorOutputLanguage, creatorLocaleKey } from '../src/mastra/agents/creator-output-language.ts';
import { childContext } from '../src/mastra/subagents/runtime.ts';
import { context } from './tool-fixture.mjs';

test('current message locale survives tool steps and a later steer replaces the resume locale', () => {
  const messageList = new MessageList({ threadId: 'locale' });
  const addUser = locale =>
    messageList.addSignal(createSignal({ type: 'user', contents: 'Continue', metadata: { creatorLocale: locale } }));
  addUser('en');
  const requestContext = new RequestContext();
  const language = () => {
    creatorOutputLanguage.processInputStep({ messageList, requestContext });
    const systems = messageList.getSystemMessages('altflow-output-language');
    assert.equal(systems.length, 1);
    return systems[0].content;
  };
  assert.match(language(), /Output language: English/);
  messageList.addSignal(createSignal({ type: 'reactive', contents: '内部工具说明保持中文' }));
  assert.match(language(), /Output language: English/);
  requestContext.set(creatorLocaleKey, 'zh');
  assert.match(language(), /Output language: Simplified Chinese/);
  assert.match(language(), /Output language: Simplified Chinese/);
  addUser('en');
  assert.match(language(), /Output language: English/);
});

test('collaborator keeps the selected language after direct instructions replace the initial prompt', () => {
  const messageList = new MessageList({ threadId: 'child-locale' });
  const requestContext = childContext(
    { owner: 'alice', resourceId: 'alice', root: 'root', self: 'root', context: context('alice') },
    'zh',
  );
  const language = () => {
    creatorOutputLanguage.processInputStep({ messageList, requestContext });
    return messageList.getSystemMessages('altflow-output-language')[0].content;
  };
  messageList.addSignal(createSignal({ type: 'user', contents: 'Review the file.' }));
  assert.match(language(), /Output language: Simplified Chinese/);
  messageList.addSignal(createSignal({ type: 'user', contents: 'Continue from the saved conversation.' }));
  assert.match(language(), /Output language: Simplified Chinese/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MessageList, createSignal } from '@mastra/core/agent';
import { RequestContext } from '@mastra/core/request-context';
import { creatorOutputLanguage, creatorLocaleKey } from '../src/mastra/agents/creator-output-language.ts';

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

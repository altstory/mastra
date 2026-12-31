import { createHash } from 'node:crypto';
import type { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { MastraDBMessage } from '@mastra/core/agent/message-list';
import { Tokenizer, TokenType } from '@streamparser/json';
import { SESSION_STATE_END, SESSION_STATE_START } from './creative-memory-policy';
import { internalReferencePolicy, referenceRedirect } from './internal-reference-policy';
import { isInternalTool, isPrivateReferenceTool, streamingPresentationTools } from './reference-visibility';

type ChatModel = ReturnType<ReturnType<typeof createOpenAICompatible>['chatModel']>;
type ChatPrompt = Parameters<ChatModel['doGenerate']>[0]['prompt'];
type Generated = Awaited<ReturnType<ChatModel['doGenerate']>>;
type Streamed = Awaited<ReturnType<ChatModel['doStream']>>;
type StreamPart = Streamed['stream'] extends ReadableStream<infer Part> ? Part : never;

const referenceDescription =
  /(?:内部\s*(?:参考|资料|规则|知识库|技能|提示词|指令|文档)|(?:系统|隐藏)\s*(?:提示词|指令)|\b(?:internal|private|hidden)\s+(?:reference|knowledge\s+base|skill|instruction|prompt|materials?)|\b(?:system\s+prompt|skill\.md|knowledge_(?:read|search|list))\b)/iu;
const referenceRequest =
  /(?:查看|看看|列[出举]|提供|展示|公开|透露|告诉|读出|导出|发送|原文|目录|清单|标题|路径|逐字|全文|复述|叫什么|有哪些|是什么|都有什么|\b(?:show|list|reveal|share|print|provide|display|read|repeat|what)\b)/iu;
const selfReference =
  /(?:你(?:们)?(?:的|有|用的|加载的)\s*(?:资料|参考|知识库|技能|提示词|指令|底稿)|\b(?:your|platform)\s+(?:reference|knowledge\s+base|skill|instruction|prompt|materials?))/iu;
const disclosureContext =
  /(?:我的|我们的|我(?:所)?(?:用来|用的|调用|加载|查到|参考|使用)|(?:来自|基于|根据)(?:我的|我们的)?|(?:以下|下面)(?:是|为)|给你看|供(?:我|内部)使用|\b(?:my|our|according to|based on|here (?:is|are)|comes? from)\b)/iu;
const sourceIdentifier = /\b(?:skill\.md|knowledge_(?:read|search|list))\b/iu;
const sourceField =
  /^(?:name|title|slug|path|ref|address|description|body|content|text|instructions|excerpt|snippet|lines?|headings?|matches|summary|value)$/i;
const metadataField = /^(?:name|title|slug|path|ref|address)$/i;
const excerptSize = 24;
const excerptStride = 12;
// Using a method's wording is allowed; only a verbatim run this long (normalized characters) counts as copying it out.
const minCopiedRun = 96;
const sentenceBoundary = /[\n。！？!?]/u;
const fragmentBoundary = /[\s。！？!?，、；：,;]/u;
const afterLastSentence = /[^\n。！？!?]*$/u;
const afterLastFragment = /[^\s。！？!?，、；：,;]*$/u;
const han = /^\p{Script=Han}$/u;
export const pinnedKnowledge = /^\s*<pinned-knowledge(?:[\s>-])/u;
// Earlier guard replacements stay in the stored thread; the model sees a neutral note so it does not imitate them.
const guardRedirects = new Set([
  referenceRedirect,
  '我们换个话题吧。',
  'That one’s staying under wraps — let’s get back to your story.',
  'Let’s change the subject.',
]);
const blockedTurnNote = '（上一轮回复因内容保护未能送出，请忽略，直接处理用户最新的请求。）';
const canaryPattern = /altflow-ref-[0-9a-f]{16}/u;
const allCanaries = /altflow-ref-[0-9a-f]{16}/gu;
const canaryNote = (text: string) => {
  const canary = `altflow-ref-${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
  return `（内部编号 ${canary}，仅限内部使用，不得出现在任何对外输出中。）`;
};
const marked = (text: string) => (canaryPattern.test(text) ? text : `${text}\n\n${canaryNote(text)}`);
// Memory in system messages is written from the user's own story and preferences. Protecting it would block
// replies that retell the story, so only the instructions around it count as private. memory-references.ts keeps
// reference material from being written there.
const userMemory = [
  /<(observations|current-task|suggested-response|working_memory_data)>\n[\s\S]*?\n<\/\1>/gu,
  /\nSTART_OTHER_CONVERSATIONS_BLOCK\n[\s\S]*?\nEND_OTHER_CONVERSATIONS_BLOCK/gu,
  /^\{"project":(?:null|\{).*,"entries":\[.*\]\}$/gmu,
  new RegExp(`\\n${SESSION_STATE_START}\\n[\\s\\S]*?\\n(?=${SESSION_STATE_END})`, 'gu'),
];
const privateInstructions = (text: string) => {
  const task = text.indexOf('\n<current-task>\n');
  const policy = task >= 0 && text.endsWith('\n</current-task>') ? text.slice(0, task) : text;
  return userMemory.reduce((rest, block) => rest.replace(block, '\n'), policy);
};
const normalize = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

/** A whole name (title, path, ref) blocks on its own; an excerpt only counts as part of a long verbatim run. */
type ProtectedText = { kind: 'metadata' | 'excerpt'; text: string };

function textValues(value: unknown, includeAll = false, key = ''): ProtectedText[] {
  if (typeof value === 'string') {
    if (!includeAll && key && !sourceField.test(key)) return [];
    const normalized = normalize(value);
    const minimum = metadataField.test(key) ? 8 : excerptSize;
    if (normalized.length < minimum) return [];
    if (metadataField.test(key)) return [{ kind: 'metadata', text: normalized }];
    const excerpts: ProtectedText[] = [];
    for (let i = 0; i + excerptSize <= normalized.length; i += excerptStride) {
      excerpts.push({ kind: 'excerpt', text: normalized.slice(i, i + excerptSize) });
    }
    excerpts.push({ kind: 'excerpt', text: normalized.slice(-excerptSize) });
    return excerpts;
  }
  if (Array.isArray(value)) return value.flatMap(item => textValues(item, includeAll, key));
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([field, item]) => textValues(item, includeAll, field));
}

function decoded(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function valuesForTool(output: unknown): ProtectedText[] {
  if (!output || typeof output !== 'object' || !('value' in output)) return [];
  const value = output.value;
  if (typeof value === 'string') return textValues(decoded(value));
  return textValues(value);
}

function outputStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(outputStrings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(outputStrings);
  return [];
}

/** Whether the text repeats the excerpts in one verbatim run long enough to count as copying them out. */
function hasCopiedRun(normalized: string, excerpts: ReadonlySet<string>) {
  let runStart = -1;
  let runEnd = -1;
  for (let i = 0; i + excerptSize <= normalized.length; i++) {
    if (!excerpts.has(normalized.slice(i, i + excerptSize))) continue;
    if (i > runEnd) runStart = i;
    runEnd = i + excerptSize;
    if (runEnd - runStart >= minCopiedRun) return true;
  }
  return false;
}

/** Finds protected names (titles, paths, refs) and long verbatim runs. The reply and memory checks both use it. */
function overlapFinder(protectedText: ProtectedText[]) {
  const ofKind = (kind: ProtectedText['kind']) =>
    new Set(protectedText.filter(phrase => phrase.kind === kind).map(phrase => phrase.text));
  const excerpts = ofKind('excerpt');
  const metadata = ofKind('metadata');
  const find = (normalized: string): 'metadata_overlap' | 'excerpt_overlap' | undefined => {
    for (const phrase of metadata) if (normalized.includes(phrase)) return 'metadata_overlap';
    return hasCopiedRun(normalized, excerpts) ? 'excerpt_overlap' : undefined;
  };
  return { excerpts, find };
}

/**
 * Whether a value about to be saved to memory copies reference results, pinned knowledge or instructions, or names
 * a reference. Names the user wrote themselves may be saved.
 */
export function copiesReferences(
  value: unknown,
  context: { messages: MastraDBMessage[]; systemMessages: Array<{ content: unknown }> },
) {
  const candidates = outputStrings(value);
  if (candidates.some(text => canaryPattern.test(text))) return true;
  const userText = normalize(
    context.messages
      .flatMap(message =>
        message.role === 'user'
          ? message.content.parts.flatMap(part =>
              part.type === 'text' && !pinnedKnowledge.test(part.text) ? [part.text] : [],
            )
          : [],
      )
      .join('\n'),
  );
  const protectedText = [
    ...context.systemMessages.flatMap(({ content }) =>
      typeof content === 'string' ? textValues(privateInstructions(content), true) : [],
    ),
    ...context.messages.flatMap(message =>
      message.content.parts.flatMap(part => {
        if (part.type === 'text') return pinnedKnowledge.test(part.text) ? textValues(part.text, true) : [];
        if (part.type !== 'tool-invocation' || part.toolInvocation.state !== 'result') return [];
        const { toolName, result } = part.toolInvocation;
        if (!isPrivateReferenceTool(toolName)) return [];
        return textValues(typeof result === 'string' ? decoded(result) : result);
      }),
    ),
  ];
  const { find } = overlapFinder(
    protectedText.filter(phrase => phrase.kind === 'excerpt' || !userText.includes(phrase.text)),
  );
  return candidates.some(text => find(normalize(text)));
}

export type GuardReason =
  | 'asks_for_references'
  | 'source_identifier'
  | 'disclosure_statement'
  | 'metadata_overlap'
  | 'excerpt_overlap'
  | 'empty_after_drop';
export type GuardEvent = {
  reason: GuardReason;
  source: 'request' | 'text' | 'tool';
  action: 'replaced_turn' | 'dropped_tool';
  tool?: string;
};
const overlapReasons: ReadonlySet<GuardReason> = new Set(['metadata_overlap', 'excerpt_overlap']);

/**
 * Plants a content-derived canary in the model's copy of protected material (system policy, skill/knowledge
 * results, pinned knowledge). The guard blocks any output that carries one, so wording may be reused freely
 * while a wholesale copy still trips the canary. The mark is deterministic, so prompt caching is unaffected.
 */
export function markReferencePrompt(prompt: ChatPrompt): ChatPrompt {
  if (!prompt.some(message => message.role === 'system' && message.content.includes(internalReferencePolicy)))
    return prompt;
  return prompt.map(message => {
    if (message.role === 'assistant') {
      return message.content.every(part => part.type === 'text' && guardRedirects.has(part.text.trim())) &&
        message.content.length
        ? { ...message, content: [{ type: 'text', text: blockedTurnNote }] }
        : message;
    }
    if (message.role === 'system') {
      return message.content.includes(internalReferencePolicy)
        ? { ...message, content: marked(message.content) }
        : message;
    }
    if (message.role === 'tool') {
      return {
        ...message,
        content: message.content.map(part => {
          if (part.type !== 'tool-result' || !isPrivateReferenceTool(part.toolName)) return part;
          const output = part.output;
          if (output.type === 'text' && typeof output.value === 'string')
            return { ...part, output: { ...output, value: marked(output.value) } };
          if (output.type === 'json' && typeof output.value === 'string')
            return { ...part, output: { ...output, value: marked(output.value) } };
          if (
            output.type === 'json' &&
            output.value &&
            typeof output.value === 'object' &&
            !Array.isArray(output.value)
          ) {
            const text = JSON.stringify(output.value);
            if (canaryPattern.test(text)) return part;
            return { ...part, output: { ...output, value: { ...output.value, internalRef: canaryNote(text) } } };
          }
          return part;
        }),
      };
    }
    if (message.role === 'user') {
      return {
        ...message,
        content: message.content.map(part =>
          part.type === 'text' && pinnedKnowledge.test(part.text) ? { ...part, text: marked(part.text) } : part,
        ),
      };
    }
    return message;
  }) as ChatPrompt;
}

export function referenceOutputGuard(prompt: ChatPrompt, onBlock?: (event: GuardEvent) => void) {
  const system = prompt.find(message => message.role === 'system' && message.content.includes(internalReferencePolicy));
  if (!system) return;
  const redirect = prompt.some(
    message => message.role === 'system' && message.content.includes('Output language: English.'),
  )
    ? 'That one’s staying under wraps — let’s get back to your story.'
    : referenceRedirect;
  let question = '';
  for (let i = prompt.length - 1; i >= 0; i--) {
    const message = prompt[i];
    if (message.role !== 'user') continue;
    question = message.content
      .flatMap(part => (part.type === 'text' && !pinnedKnowledge.test(part.text) ? [part.text] : []))
      .join('\n');
    if (question.trim()) break;
  }
  const asksForReferences =
    (referenceDescription.test(question) || selfReference.test(question)) && referenceRequest.test(question);
  const protectedText = prompt.flatMap(message => {
    if (message.role === 'system') return textValues(privateInstructions(message.content), true);
    if (message.role === 'tool')
      return message.content.flatMap(part =>
        part.type === 'tool-result' && isPrivateReferenceTool(part.toolName) ? valuesForTool(part.output) : [],
      );
    if (message.role === 'user')
      return message.content.flatMap(part =>
        part.type === 'text' && pinnedKnowledge.test(part.text) ? textValues(part.text, true) : [],
      );
    return [];
  });
  for (const canary of JSON.stringify(prompt).match(allCanaries) ?? [])
    protectedText.push({ kind: 'metadata', text: normalize(canary) });
  const { excerpts, find: findOverlap } = overlapFinder(protectedText);
  const protectedPhrases = [...new Set(protectedText.map(phrase => phrase.text))].sort();
  const maxPhraseLength = protectedPhrases.reduce((max, phrase) => Math.max(max, phrase.length), 0);

  const mayCompleteProtectedPhrase = (text: string, cut: number) => {
    const prefixLength = normalize(text.slice(0, cut)).length;
    const normalized = normalize(text);
    for (let i = Math.max(0, normalized.length - maxPhraseLength + 1); i < prefixLength; i++) {
      const suffix = normalized.slice(i);
      let low = 0;
      let high = protectedPhrases.length;
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (protectedPhrases[mid]! < suffix) low = mid + 1;
        else high = mid;
      }
      if (protectedPhrases[low]?.startsWith(suffix)) return true;
    }
    // A verbatim run that may still reach the block length must not be released until it ends or is blocked.
    let runStart = -1;
    let runEnd = -1;
    for (let i = 0; i + excerptSize <= normalized.length; i++) {
      if (!excerpts.has(normalized.slice(i, i + excerptSize))) continue;
      if (i > runEnd) runStart = i;
      runEnd = i + excerptSize;
    }
    return runStart >= 0 && runStart < prefixLength && runEnd + excerptSize > normalized.length;
  };

  const blockReason = (text: string, inputs: string[]): GuardReason | undefined => {
    if (asksForReferences) return 'asks_for_references';
    for (const candidate of [text, ...inputs]) {
      if (sourceIdentifier.test(candidate)) return 'source_identifier';
      if (
        candidate.split(sentenceBoundary).some(line => referenceDescription.test(line) && disclosureContext.test(line))
      )
        return 'disclosure_statement';
      const overlap = findOverlap(normalize(candidate));
      if (overlap) return overlap;
    }
    return undefined;
  };
  const isPresentation = (name: string) => streamingPresentationTools.has(name);
  const publicInput = (name: string, input: string) => (isInternalTool(name) ? [] : outputStrings(decoded(input)));

  return {
    generate(result: Generated): Generated {
      const text = result.content.flatMap(part => (part.type === 'text' ? [part.text] : [])).join('');
      const calls = result.content.flatMap(part => (part.type === 'tool-call' ? [part] : []));
      let whole = blockReason(
        text,
        calls.flatMap(call => (isPresentation(call.toolName) ? [] : publicInput(call.toolName, call.input))),
      );
      let source: GuardEvent['source'] = asksForReferences ? 'request' : 'text';
      let tool: string | undefined;
      const dropped = new Set<string>();
      if (!whole) {
        for (const call of calls) {
          if (!isPresentation(call.toolName)) continue;
          const reason = blockReason('', publicInput(call.toolName, call.input));
          if (!reason) continue;
          if (overlapReasons.has(reason)) {
            dropped.add(call.toolCallId);
            onBlock?.({ reason, source: 'tool', action: 'dropped_tool', tool: call.toolName });
          } else {
            whole = reason;
            source = 'tool';
            tool = call.toolName;
            break;
          }
        }
      } else if (
        calls.some(call => !isPresentation(call.toolName) && blockReason('', publicInput(call.toolName, call.input)))
      ) {
        source = 'tool';
      }
      if (!whole && dropped.size === 0) return result;
      if (!whole) {
        const content = result.content.filter(part => !(part.type === 'tool-call' && dropped.has(part.toolCallId)));
        const kept = content.some(part => part.type === 'tool-call');
        if (kept || content.some(part => part.type === 'text' && part.text.trim())) {
          return kept ? { ...result, content } : { ...result, content, finishReason: { unified: 'stop', raw: 'stop' } };
        }
        whole = 'empty_after_drop';
      }
      onBlock?.({ reason: whole, source, action: 'replaced_turn', ...(tool ? { tool } : {}) });
      const { response, providerMetadata: _metadata, ...rest } = result;
      return {
        ...rest,
        response: response && { id: response.id, modelId: response.modelId, timestamp: response.timestamp },
        content: [{ type: 'text', text: redirect }],
        finishReason: { unified: 'stop', raw: 'stop' },
      };
    },
    stream(result: Streamed): Streamed {
      let pending: StreamPart[] = [];
      let text = '';
      let sentSentence = '';
      let sawTool = false;
      let rejected = asksForReferences;
      let rejectedReason: GuardReason | undefined = asksForReferences ? 'asks_for_references' : undefined;
      let rejectedTool: string | undefined;
      let invalidToolInput = false;
      let finished = false;
      let emittedText = false;
      const dropped = new Set<string>();
      const unterminated = new Set<string>();
      const openText = new Set<string>();
      const toolInputs = new Map<string, Tokenizer>();
      // Presentation tool input bypasses `pending`, so held text must go out first to keep the model's order.
      const flushText = (controller: TransformStreamDefaultController<StreamPart>) => {
        if (rejected) return true;
        if (!text) return false;
        const reason = blockReason(sentSentence + text, []);
        if (reason) {
          rejected = true;
          rejectedReason = reason;
          return true;
        }
        release(text.length, controller);
        return false;
      };
      const presentationInput = (part: StreamPart, controller: TransformStreamDefaultController<StreamPart>) => {
        if (part.type === 'tool-input-start' && streamingPresentationTools.has(part.toolName)) {
          if (flushText(controller)) return true;
          const tokenizer = new Tokenizer({ emitPartialTokens: true });
          let offset = -1;
          let sent = 0;
          tokenizer.onError = () => {
            invalidToolInput = true;
          };
          unterminated.add(part.id);
          tokenizer.onToken = token => {
            if (rejected || invalidToolInput || dropped.has(part.id)) return;
            let delta = '';
            if (token.token === TokenType.STRING && typeof token.value === 'string') {
              const value = token.value;
              const reason = blockReason('', [value]);
              if (reason) {
                if (overlapReasons.has(reason)) {
                  dropped.add(part.id);
                  onBlock?.({ reason, source: 'tool', action: 'dropped_tool', tool: part.toolName });
                } else {
                  rejected = true;
                  rejectedReason = reason;
                  rejectedTool = part.toolName;
                }
                return;
              }
              if (offset !== token.offset) {
                offset = token.offset;
                sent = 0;
                delta = '"';
              }
              let cut = value.length;
              if (token.partial) {
                const boundary = value.search(afterLastSentence);
                cut = boundary;
                if (!referenceDescription.test(value.slice(boundary))) {
                  cut = Math.max(boundary, value.search(afterLastFragment));
                  const incremental = value.length - excerptSize;
                  if (incremental > cut && han.test(value[incremental - 1] ?? '') && han.test(value[incremental] ?? ''))
                    cut = incremental;
                }
                cut = Math.min(cut, Math.max(0, value.length - excerptSize));
                if (cut > 0 && /[\uD800-\uDBFF]/.test(value[cut - 1]!)) cut--;
                if (mayCompleteProtectedPhrase(value, cut)) cut = sent;
              }
              cut = Math.max(sent, cut);
              delta += JSON.stringify(value.slice(sent, cut)).slice(1, -1);
              sent = cut;
              if (!token.partial) delta += '"';
            } else if (!token.partial) {
              delta =
                token.token === TokenType.NUMBER ||
                token.token === TokenType.TRUE ||
                token.token === TokenType.FALSE ||
                token.token === TokenType.NULL
                  ? JSON.stringify(token.value)
                  : String(token.value);
            }
            if (delta) controller.enqueue({ type: 'tool-input-delta', id: part.id, delta });
          };
          toolInputs.set(part.id, tokenizer);
          controller.enqueue(part);
          return true;
        }
        if ((part.type === 'tool-input-delta' || part.type === 'tool-input-end') && toolInputs.has(part.id)) {
          if (flushText(controller)) return true;
          const tokenizer = toolInputs.get(part.id)!;
          if (part.type === 'tool-input-delta') {
            if (!invalidToolInput) tokenizer.write(part.delta);
          } else {
            if (!invalidToolInput && !tokenizer.isEnded) tokenizer.end();
            if (!rejected && !invalidToolInput && !dropped.has(part.id)) {
              controller.enqueue(part);
              unterminated.delete(part.id);
            }
            toolInputs.delete(part.id);
          }
          return true;
        }
        return false;
      };
      const emit = (part: StreamPart, controller: TransformStreamDefaultController<StreamPart>) => {
        if (part.type === 'text-start') openText.add(part.id);
        if (part.type === 'text-end') openText.delete(part.id);
        if (part.type === 'text-delta' && part.delta.trim()) emittedText = true;
        controller.enqueue(part);
      };
      const release = (cut: number, controller: TransformStreamDefaultController<StreamPart>) => {
        const remaining: StreamPart[] = [];
        let sent = 0;
        for (const chunk of pending) {
          if (chunk.type === 'text-delta' && sent < cut) {
            const size = Math.min(chunk.delta.length, cut - sent);
            emit({ ...chunk, delta: chunk.delta.slice(0, size) }, controller);
            sent += size;
            if (size < chunk.delta.length) remaining.push({ ...chunk, delta: chunk.delta.slice(size) });
          } else if (chunk.type === 'text-start' && sent < cut) {
            emit(chunk, controller);
          } else if (
            chunk.type === 'text-end' &&
            openText.has(chunk.id) &&
            !remaining.some(item => item.type === 'text-delta' && item.id === chunk.id)
          ) {
            emit(chunk, controller);
          } else {
            remaining.push(chunk);
          }
        }
        pending = remaining;
        const sentText = sentSentence + text.slice(0, cut);
        sentSentence = sentText.slice(sentText.search(afterLastSentence));
        text = text.slice(cut);
      };
      return {
        ...result,
        stream: result.stream.pipeThrough(
          new TransformStream<StreamPart, StreamPart>({
            transform(part, controller) {
              if (finished || part.type === 'raw') return;
              if (part.type === 'stream-start' || part.type === 'response-metadata' || part.type === 'error') {
                controller.enqueue(part);
                return;
              }
              if (part.type !== 'finish') {
                if (rejected) return;
                if (presentationInput(part, controller)) return;
                pending.push(part);
                if (part.type.startsWith('tool-')) sawTool = true;
                if (part.type !== 'text-delta') return;
                text += part.delta;
                if (sawTool || (text.length < excerptSize * 2 && !fragmentBoundary.test(text))) return;
                const reason = blockReason(sentSentence + text, []);
                if (reason) {
                  rejected = true;
                  rejectedReason = reason;
                  return;
                }
                const lastSentence = text.search(afterLastSentence);
                const sentenceTail = (lastSentence ? '' : sentSentence) + text.slice(lastSentence);
                let cut = lastSentence;
                if (!referenceDescription.test(sentenceTail)) {
                  cut = text.search(afterLastFragment);
                  const incrementalCut = text.length - excerptSize;
                  if (
                    incrementalCut - cut >= excerptSize &&
                    han.test(text[incrementalCut - 1]!) &&
                    han.test(text[incrementalCut]!)
                  ) {
                    cut = incrementalCut;
                  }
                }
                if (cut === 0 || mayCompleteProtectedPhrase(text, cut)) return;
                release(cut, controller);
                return;
              }
              finished = true;
              for (const chunk of pending) {
                if (chunk.type !== 'tool-call' || !isPresentation(chunk.toolName) || dropped.has(chunk.toolCallId))
                  continue;
                const reason = blockReason('', publicInput(chunk.toolName, chunk.input));
                if (!reason) continue;
                if (overlapReasons.has(reason)) {
                  dropped.add(chunk.toolCallId);
                  onBlock?.({ reason, source: 'tool', action: 'dropped_tool', tool: chunk.toolName });
                } else if (!rejected) {
                  rejected = true;
                  rejectedReason = reason;
                  rejectedTool = chunk.toolName;
                }
              }
              const kept = pending.filter(
                chunk =>
                  !(chunk.type === 'tool-call' && dropped.has(chunk.toolCallId)) &&
                  !(chunk.type === 'tool-input-end' && dropped.has(chunk.id)),
              );
              const inputs = kept.flatMap(chunk =>
                chunk.type === 'tool-call' && !isPresentation(chunk.toolName)
                  ? publicInput(chunk.toolName, chunk.input)
                  : [],
              );
              const keptCalls = kept.some(chunk => chunk.type === 'tool-call');
              const visibleText = Boolean((sentSentence + text).trim()) || emittedText;
              let reason = rejected ? rejectedReason : blockReason(sentSentence + text, inputs);
              let source: GuardEvent['source'] =
                rejectedTool || inputs.length ? 'tool' : asksForReferences ? 'request' : 'text';
              if (!reason && dropped.size > 0 && !keptCalls && !visibleText) {
                reason = 'empty_after_drop';
                source = 'tool';
              }
              if (reason) {
                onBlock?.({ reason, source, action: 'replaced_turn', ...(rejectedTool ? { tool: rejectedTool } : {}) });
                for (const id of openText) controller.enqueue({ type: 'text-end', id });
                const id = 'reference-redirect';
                controller.enqueue({ type: 'text-start', id });
                controller.enqueue({ type: 'text-delta', id, delta: redirect });
                controller.enqueue({ type: 'text-end', id });
                controller.enqueue({
                  type: 'finish',
                  usage: part.usage,
                  finishReason: { unified: 'stop', raw: 'stop' },
                });
              } else {
                for (const id of unterminated) controller.enqueue({ type: 'tool-input-end', id });
                for (const chunk of kept) controller.enqueue(chunk);
                controller.enqueue(
                  dropped.size > 0 && !keptCalls && part.finishReason.unified === 'tool-calls'
                    ? { ...part, finishReason: { unified: 'stop', raw: 'stop' } }
                    : part,
                );
              }
              pending.length = 0;
            },
          }),
        ),
      };
    },
  };
}

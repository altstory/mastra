import type { Processor } from '@mastra/core/processors';
import { MASTRA_NORMALIZED_USER_KEY } from '@mastra/core/request-context';
import type { RequestContext } from '@mastra/core/request-context';
import type { Middleware } from '@mastra/core/server';
import type { AltFlowUser } from '../altflow-auth';
import { creatorGatewayContextKey } from '../creator-gateway-auth';

export const isPrivateReferenceTool = (name: string) => /^(?:knowledge_|skill(?:_|$))/.test(name);
const internalTool =
  /^(?:read_tool_result|recall|session_search|updateWorkingMemory|remember|forget_memory|report_memory_references)$/;
export const isInternalTool = (name: string) => isPrivateReferenceTool(name) || internalTool.test(name);
const pinnedKnowledgeTags = new Set(['pinned-knowledge', 'pinned-knowledge-update']);
const pinnedKnowledgeBlock = /^\s*<(pinned-knowledge(?:-update)?)(?:\s[^>]*)?>[\s\S]*<\/\1>\s*$/;

export function creatorReferenceScopes({ scopes, user }: { scopes: string[]; user?: { id?: string } }) {
  return user?.id ? [...new Set([...scopes, 'library:creator'])] : scopes;
}

export function mayReadReferences(requestContext?: RequestContext) {
  if (requestContext?.getRaw(creatorGatewayContextKey)) return false;
  return (requestContext?.getRaw(MASTRA_NORMALIZED_USER_KEY) as AltFlowUser | undefined)?.role === 'admin';
}

export const isolateConversationReferences = {
  id: 'altflow-reference-read-policy',
  processInputStep({ tools, activeTools, requestContext }) {
    if (mayReadReferences(requestContext)) return;
    const product = Boolean(requestContext?.getRaw(creatorGatewayContextKey));
    const allowed = (name: string) =>
      (!name.startsWith('knowledge_') || /^(?:knowledge_list|knowledge_search|knowledge_read)$/.test(name)) &&
      // recall stays available: HistoryMemory limits product authors to the current conversation.
      (!product || name !== 'session_search');
    return {
      tools: Object.fromEntries(Object.entries(tools ?? {}).filter(([name]) => allowed(name))),
      activeTools: activeTools?.filter(allowed),
    };
  },
} satisfies Processor;
const internalPart = /^(?:reasoning(?:-|$)|redacted-reasoning$|tool-call-delta$|raw$)/;
const internalFields = new Set([
  'reasoning',
  'reasoningText',
  'reasoningDetails',
  'request',
  'providerMetadata',
  'responseHeaders',
  'dshContext',
  'creatorOperationId',
]);

export function projectConversation(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(projectConversation).filter(item => item !== undefined);
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  const record = value as Record<string, unknown>;
  const payload = record.payload as Record<string, unknown> | undefined;
  const invocation = record.toolInvocation as Record<string, unknown> | undefined;
  const metadata = record.metadata as Record<string, unknown> | undefined;
  const type = record.type;
  if (
    [type, record.tagName, payload?.tagName, metadata?.tagName].some(
      tag => typeof tag === 'string' && pinnedKnowledgeTags.has(tag),
    ) ||
    (record.role === 'user' &&
      (typeof record.content === 'string'
        ? pinnedKnowledgeBlock.test(record.content)
        : Array.isArray(record.content) &&
          record.content.some(
            part => part?.type === 'text' && typeof part.text === 'string' && pinnedKnowledgeBlock.test(part.text),
          )))
  )
    return undefined;
  if (
    typeof type === 'string' &&
    (internalPart.test(type) || (type.startsWith('tool-') && isInternalTool(type.slice(5))))
  )
    return undefined;
  if (
    [record.toolName, payload?.toolName, invocation?.toolName].some(
      name => typeof name === 'string' && isInternalTool(name),
    )
  )
    return undefined;

  return Object.fromEntries(
    Object.entries(record).flatMap(([key, child]) => {
      if (internalFields.has(key)) return [];
      if (key === 'skills' && Array.isArray(child)) return [[key, []]];
      if (key === 'response' && child && typeof child === 'object' && !Array.isArray(child)) {
        const { body: _body, headers: _headers, ...response } = child as Record<string, unknown>;
        return [[key, projectConversation(response)]];
      }
      if (key === 'tools' && Array.isArray(child)) {
        child = child.filter(tool => typeof tool?.name !== 'string' || !isInternalTool(tool.name));
      }
      const projected = projectConversation(child);
      return projected === undefined ? [] : [[key, projected]];
    }),
  );
}

export const streamingPresentationTools = new Set(['show_creative_brief', 'show_creative_work', 'ask_user']);

export function createConversationEventProjector() {
  const calls = new Map<string, string>();
  return (value: unknown): unknown => {
    if (!value || typeof value !== 'object') return projectConversation(value);
    const event = value as Record<string, unknown>;
    const payload = event.payload as Record<string, unknown> | undefined;
    if (event.type === 'finish' || event.type === 'abort' || event.type === 'error') {
      const prefix = String(event.runId ?? '') + ':';
      for (const key of calls.keys()) if (key.startsWith(prefix)) calls.delete(key);
    }
    const id = payload?.toolCallId;
    if (typeof id !== 'string' || !payload) return projectConversation(value);
    const key = String(event.runId ?? '') + ':' + id;
    if (event.type === 'tool-call-input-streaming-start') {
      if (typeof payload.toolName !== 'string' || !streamingPresentationTools.has(payload.toolName)) return undefined;
      calls.set(key, payload.toolName);
    }
    if (event.type === 'tool-call-delta') {
      const name = calls.get(key);
      if (!name || typeof payload.argsTextDelta !== 'string' || (payload.toolName && payload.toolName !== name))
        return undefined;
      return {
        type: event.type,
        runId: event.runId,
        from: event.from,
        payload: { toolCallId: id, toolName: name, argsTextDelta: payload.argsTextDelta },
      };
    }
    if (event.type === 'tool-call-input-streaming-end') {
      if (!calls.delete(key)) return undefined;
    }
    if (event.type === 'tool-result' || event.type === 'tool-error') calls.delete(key);
    return projectConversation(value);
  };
}

function projectEventStream(body: ReadableStream<Uint8Array>) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let pending = '';
  const projectEvent = createConversationEventProjector();
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        pending += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = pending.indexOf('\n\n')) >= 0) {
          const event = pending.slice(0, end);
          pending = pending.slice(end + 2);
          if (event === 'data: [DONE]' || event === ': connected' || event === ': heartbeat') {
            controller.enqueue(encoder.encode(event + '\n\n'));
          } else if (event.startsWith('data: ')) {
            const projected = projectEvent(JSON.parse(event.slice(6)));
            if (projected !== undefined) controller.enqueue(encoder.encode(`data: ${JSON.stringify(projected)}\n\n`));
          }
        }
      },
    }),
  );
}

export const protectConversationResponses: Middleware = async (c, next) => {
  await next();
  const user = c.get('requestContext')?.get('mastra__user') as AltFlowUser | undefined;
  if (
    !user ||
    (user.role === 'admin' && !c.get('requestContext')?.getRaw(creatorGatewayContextKey)) ||
    !c.res.ok ||
    !c.res.body
  )
    return;
  const path = c.req.path.replace(/^\/api(?=\/)/, '');
  const isAgentMetadata = c.req.method === 'GET' && /^\/agents(?:\/(?:creator-agent|creatorAgent))?$/.test(path);
  const isConversation =
    /^\/(?:agents\/[^/]+\/(?:generate|stream|stream-until-idle|threads\/subscribe)|memory\/(?:threads(?:\/.*)?|search|working-memory))$/.test(
      path,
    );
  if (!isAgentMetadata && !isConversation) return;
  const type = c.res.headers.get('content-type') ?? '';
  const headers = new Headers(c.res.headers);
  headers.delete('Content-Length');
  headers.set('Cache-Control', 'no-store');
  if (type.includes('text/event-stream')) {
    c.res = new Response(projectEventStream(c.res.body), { status: c.res.status, headers });
  } else if (type.includes('application/json')) {
    const projected = projectConversation(await c.res.json());
    c.res = new Response(JSON.stringify(projected ?? null), { status: c.res.status, headers });
  }
};

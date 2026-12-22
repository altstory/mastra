import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Processor, ProcessInputStepArgs } from '@mastra/core/processors';
import { toStandardSchema, standardSchemaToJSONSchema } from '@mastra/schema-compat/schema';
import { applicationLogger } from '../application-log';
import { isRecord, withAdvertisedSchema } from '../tools/encoded-json';

const tag = 'altflow-tool-input-recovery';
const event = 'data-creator-tool-input-recovery';
const invalidInput = /provided JSON could not be parsed|^Tool input validation failed/;

type Failure = { tool: string; count: number; call: string; calls: string[] };
type Pending = Failure & { correction?: { tool: string; args: unknown } };
export const questionRetryKey = 'altflow-question-retry';

export function recoveryEvent(
  runId: string,
  failure: Failure,
  status: 'recovered' | 'retrying' | 'exhausted',
  replacement?: string,
) {
  const { tool, count, call, calls } = failure;
  const data = { runId, tool, count, call, calls, status, replacement };
  const action = 'tool.input.recovery';
  applicationLogger[status === 'recovered' ? 'info' : status === 'retrying' ? 'warn' : 'error'](action, {
    event: action,
    generation_id: runId,
    tool: failure.tool,
    tool_call_id: failure.calls[0] ?? failure.call,
    attempt: failure.count,
    stage: status,
    outcome: status === 'exhausted' ? 'failure' : status === 'retrying' ? 'retry' : 'success',
    ...(status === 'exhausted' && { error_code: 'TOOL_RECOVERY_EXHAUSTED', error_type: 'ToolInputError' }),
  });
  return { type: event, data } as const;
}

export class ToolInputRecovery implements Processor {
  readonly id = tag;

  async processInputStep(args: ProcessInputStepArgs) {
    args.messageList.clearSystemMessages(tag);
    const runId = args.runId ?? (typeof args.state.runId === 'string' ? args.state.runId : randomUUID());
    const messages = args.messageList.get.all.db();
    const priorCalls =
      args.state.runId === runId && Array.isArray(args.state.priorCalls)
        ? (args.state.priorCalls as string[])
        : messages.flatMap(message =>
            message.content.parts.flatMap(part =>
              part.type === 'tool-invocation' ? [part.toolInvocation.toolCallId] : [],
            ),
          );
    args.state.runId = runId;
    args.state.priorCalls = priorCalls;

    const failed = new Map<string, Failure>();
    const pending = args.state.pending as Pending | undefined;
    args.requestContext?.delete(questionRetryKey);
    const previousIds = new Set((args.state.seenIds as string[] | undefined) ?? []);
    const fresh: { tool: string; id: string; args: unknown; success: boolean }[] = [];
    const corrections = new Map<string, { tool: string; args: unknown }>();
    const completed = new Set((args.state.completed as string[] | undefined) ?? []);
    const announce = async (failure: Failure, status: 'recovered' | 'retrying' | 'exhausted', replacement?: string) => {
      await args.writer?.custom(recoveryEvent(runId, failure, status, replacement));
    };
    const announced = new Set<string>();
    const previews = new Set<string>();
    const counted = new Set<string>();
    for (const message of messages) {
      for (const part of message.content.parts ?? []) {
        const currentRun = message.content.metadata?.runId === runId;
        if (
          part.type === event &&
          'data' in part &&
          isRecord(part.data) &&
          part.data.runId === runId &&
          'call' in part.data
        ) {
          announced.add(String(part.data.call));
          if (part.data.status === 'recovered' && Array.isArray(part.data.calls))
            for (const id of part.data.calls) if (typeof id === 'string') completed.add(id);
        }
        if (part.type !== 'tool-invocation') continue;
        const call = part.toolInvocation;
        const result = 'result' in call && isRecord(call.result) ? call.result : undefined;
        if (call.toolName === 'show_creative_work' && !result?.isError && typeof result?.id === 'string')
          previews.add(result.id);
        if (!currentRun && priorCalls.includes(call.toolCallId)) continue;
        if (!previousIds.has(call.toolCallId)) {
          previousIds.add(call.toolCallId);
          fresh.push({
            tool: call.toolName,
            id: call.toolCallId,
            args: call.args,
            success:
              call.state === 'result' &&
              !result?.error &&
              !result?.isError &&
              result?.delivered !== false &&
              result?.ok !== false &&
              result?.success !== false &&
              !('errorText' in call) &&
              !('isError' in call && call.isError),
          });
        }
        const errorText = ('errorText' in call ? call.errorText : undefined) ?? result?.content ?? result?.message;
        const unknownTool = typeof errorText === 'string' && errorText.startsWith(`Tool "${call.toolName}" not found.`);
        if (unknownTool && call.toolName.startsWith('mastr_workspace_')) {
          const tool = call.toolName.replace(/^mastr_workspace_/, 'mastra_workspace_');
          if (Object.hasOwn(args.tools ?? {}, tool) && (!args.activeTools || args.activeTools.includes(tool)))
            corrections.set(call.toolCallId, { tool, args: call.args });
        }
        if (
          completed.has(call.toolCallId) ||
          !(result?.isError || result?.error || 'errorText' in call) ||
          !(
            (typeof errorText === 'string' && invalidInput.test(errorText)) ||
            result?.code === 'INVALID_TOOL_REFERENCE' ||
            result?.code === 'LEDGER_CONFLICT' ||
            unknownTool
          )
        )
          continue;
        if (counted.has(call.toolCallId)) continue;
        counted.add(call.toolCallId);
        const previous = failed.get(call.toolName);
        failed.set(call.toolName, {
          tool: call.toolName,
          count: (previous?.count ?? 0) + 1,
          call: call.toolCallId,
          calls: [...(previous?.calls ?? []), call.toolCallId],
        });
      }
    }
    for (const [name, failure] of failed) if (completed.has(failure.call)) failed.delete(name);
    args.state.seenIds = [...previousIds];
    args.state.pending = undefined;
    if (
      pending &&
      fresh.length === 1 &&
      fresh[0].tool === (pending.correction?.tool ?? pending.tool) &&
      (!pending.correction || isDeepStrictEqual(fresh[0].args, pending.correction.args)) &&
      fresh[0].success &&
      failed.get(pending.tool)?.call === pending.call
    ) {
      await announce(pending, 'recovered', fresh[0].id);
      for (const id of pending.calls) completed.add(id);
      failed.delete(pending.tool);
    }
    args.state.completed = [...completed];
    const tools = { ...args.tools };
    const question = tools.ask_user;
    if (isRecord(question) && (question.inputSchema || question.parameters)) {
      const original = toStandardSchema(
        (question.inputSchema ?? question.parameters) as Parameters<typeof toStandardSchema>[0],
      );
      const schema = standardSchemaToJSONSchema(original, { io: 'input' });
      if (schema.properties?.previewId && typeof schema.properties.previewId === 'object') {
        if (previews.size) schema.properties.previewId = { ...schema.properties.previewId, enum: [...previews] };
        else delete schema.properties.previewId;
        tools.ask_user = question.inputSchema
          ? { ...question, inputSchema: withAdvertisedSchema(original, toStandardSchema(schema)) }
          : { ...question, parameters: { ...(question.parameters as object), jsonSchema: schema } };
      }
    }
    const blocked: string[] = [];
    for (const failure of failed.values()) {
      if (!announced.has(failure.call) && fresh.some(c => c.id === failure.call)) {
        await announce(failure, failure.count >= 3 ? 'exhausted' : 'retrying');
        if (failure.count < 3 && failed.size === 1 && fresh.filter(c => c.tool === failure.tool).length === 1)
          args.state.pending = {
            ...failure,
            ...(corrections.has(failure.call) && { correction: corrections.get(failure.call) }),
          };
      }
      if (failure.count >= 3) {
        delete tools[failure.tool];
        blocked.push(failure.tool);
      }
    }
    const retry = args.state.pending as Failure | undefined;
    if (retry?.tool === 'ask_user') args.requestContext?.set(questionRetryKey, { runId, failure: retry });
    if (failed.size)
      args.messageList.addSystem(
        `Failed tool calls did not commit those actions. Successful actions remain committed. Do not replay the turn or repeat successful writes. Retry only the failed action alone in the next step if still needed. Escape quotes, backslashes and newlines in JSON strings. Check array sizes. Rebuild only the failed action using its advertised schema and the exact IDs returned by successful tools. Never guess, trim, or extract an ID from malformed text. A JSON repair is not proof of valid input. For LEDGER_CONFLICT, compare the returned current entries with the intended change, preserve other confirmed information, and use their current revisions; never blindly overwrite or resend stale revisions. Each tool has at most two retries in this run. ${blocked.length ? `Retry budget exhausted for ${blocked.join(', ')}; these tools are disabled for the rest of this run. Clearly tell the user which action was not created or saved. If a question card could not be created, ask briefly in normal text and accept the user's next message.` : 'Prioritize any newer user instruction; do not retry an action the user no longer wants.'}`,
        tag,
      );
    return {
      tools,
      ...(args.activeTools ? { activeTools: args.activeTools.filter(name => !blocked.includes(name)) } : {}),
    };
  }
}

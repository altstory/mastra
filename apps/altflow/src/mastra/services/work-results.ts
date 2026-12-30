import { posix } from 'node:path';
import { isUserAuthoredMessage } from '@mastra/core/agent';
import type { MastraDBMessage } from '@mastra/core/agent';
import { isRecord } from '../tools/encoded-json';
import { fileMutation } from './turn-file-changes';

export function editSucceeded(result: unknown): result is string {
  return typeof result === 'string' && /^Replaced [1-9]\d* occurrence/.test(result);
}

export function failedResult(result: unknown, name?: string) {
  if (name && /^(?:mastra_workspace_)?edit_file$/.test(name) && typeof result === 'string')
    return !editSucceeded(result);
  return (
    result instanceof Error ||
    (isRecord(result) &&
      Boolean(
        result.isError ||
        result.error ||
        result.verified === false ||
        result.saved === false ||
        result.delivered === false ||
        result.ok === false ||
        result.success === false ||
        result.type === 'error-text' ||
        result.type === 'error-json',
      ))
  );
}

export function currentWork(messages: readonly MastraDBMessage[]) {
  const start = messages.findLastIndex(isUserAuthoredMessage);
  if (start < 0) return [];
  const calls = messages
    .slice(start + 1)
    .flatMap(message =>
      message.content.parts.flatMap(part =>
        part.type === 'tool-invocation' && part.toolInvocation.state === 'result' ? [part.toolInvocation] : [],
      ),
    );
  const answer = calls.findLastIndex(
    call =>
      call.toolName === 'ask_user' && isRecord(call.result) && 'answer' in call.result && !failedResult(call.result),
  );
  return calls.slice(answer + 1);
}

function targets(name: string, input: unknown) {
  if (!isRecord(input)) return [];
  const files = name === 'present' && Array.isArray(input.files) ? input.files : [input];
  return files.flatMap(file =>
    isRecord(file) && typeof file.path === 'string' ? [posix.resolve('/', file.path)] : [],
  );
}

function sameEdit(previous: unknown, next: unknown) {
  if (!isRecord(previous) || !isRecord(next)) return false;
  const { old_string: before, new_string: after } = previous;
  const { old_string: from, new_string: to } = next;
  if (
    typeof before !== 'string' ||
    typeof after !== 'string' ||
    typeof from !== 'string' ||
    typeof to !== 'string' ||
    !before
  )
    return false;
  const offset = from.indexOf(before);
  return offset >= 0 && from.slice(0, offset) + after + from.slice(offset + before.length) === to;
}

export function unresolvedWork(calls: ReturnType<typeof currentWork>) {
  const pending = new Map<string, { tool: string; call: number; status: string }>();
  for (const [index, call] of calls.entries()) {
    const { toolName, args, result } = call;
    if (!fileMutation.test(toolName) && toolName !== 'present') continue;
    const failed =
      failedResult(result, toolName) || ('isError' in call && call.isError) || ('errorText' in call && call.errorText);
    const invalid = isRecord(result) && isRecord(result.validation) && result.validation.valid === false;
    const paths = targets(toolName, args);
    if (!paths.length && failed) paths.push(call.toolCallId);
    for (const path of paths) {
      const detail =
        toolName.startsWith('office_') && isRecord(args)
          ? [args.format, args.sheet, args.pages, args.range]
          : undefined;
      const edit = toolName.endsWith('edit_file');
      const key = JSON.stringify([
        toolName,
        path,
        detail,
        edit && isRecord(args) ? [args.old_string, args.new_string] : null,
      ]);
      if (edit && !failed) {
        for (const [priorKey, item] of pending) {
          const prior = calls[item.call - 1]!;
          if (prior.toolName === toolName && targets(toolName, prior.args).includes(path) && sameEdit(prior.args, args))
            pending.delete(priorKey);
        }
      }
      if (failed || invalid)
        pending.set(key, {
          tool: toolName,
          call: index + 1,
          status: invalid
            ? 'saved draft with failed validation'
            : isRecord(result) && result.verified === false
              ? 'committed but readback failed'
              : 'unsuccessful or unverified',
        });
      else pending.delete(key);
    }
  }
  return [...pending.values()];
}

export const reconcileWork =
  'The following tool results (calls numbered from 1 since the latest request or answer) still need attention. Compare the latest user request with actual tool results. Never report failed actions as completed. Respect a pause, a narrower scope or a request for review only. For an unknown write outcome or a changed file, read the current file first and preserve later edits. If already applied, do not replay it. For ambiguous edits, locate unique surrounding lines. Never replace all occurrences to resolve ambiguity. Correct only missing authorized work. A saved draft with failed validation is saved but not validated. Do not rewrite user text to fix validation without permission. If blocked, state what remains and why.';

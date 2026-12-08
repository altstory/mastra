import type { CustomProviderCheckFailure, CustomProviderModelTestResult } from '@mastra/client-js';
import { Notice } from '@/ds/components/Notice';
import { Txt } from '@/ds/components/Txt';
import { t as studioT } from '@/lib/i18n';

/** The last connection test the form ran, from Test, Send test message or a refused Test & save. */
export type ConnectionOutcome =
  | { ok: true; models: string[]; latencyMs: number }
  | { ok: false; failure: CustomProviderCheckFailure; refusedSave: boolean };

/** Scrolls a result into view when it appears, since it renders below fields the user may have scrolled past. */
function revealResult(node: HTMLDivElement | null) {
  node?.scrollIntoView?.({ block: 'nearest' });
}

/** The upstream excerpt of a failure, kept verbatim in a monospace block. */
function FailureDetail({ detail }: { detail: string | undefined }) {
  if (!detail) return null;
  return (
    <Txt as="p" variant="caption" font="mono" wrap="pre">
      {detail}
    </Txt>
  );
}

/**
 * Stands in for results produced with settings the user has since changed, instead of showing them as current.
 * The form renders one, however many results are out of date.
 */
export function OutdatedResult() {
  return (
    <Notice variant="note" role="status">
      {studioT('The settings changed after the last test. Test again to check them.')}
    </Notice>
  );
}

/** The outcome of the last connection test that still matches the fields. */
export function ConnectionCheckResult({ outcome }: { outcome: ConnectionOutcome }) {
  if (outcome.ok) {
    const count = outcome.models.length;
    return (
      <div ref={revealResult}>
        <Notice variant="success" role="status">
          {studioT('Endpoint answered in')}
          {outcome.latencyMs} {studioT('ms and lists')}
          {count} {studioT('model')}
          {count === 1 ? '' : studioT('s')}
          {studioT('. This check does not call a model.')}
        </Notice>
      </div>
    );
  }
  return (
    <div ref={revealResult}>
      <Notice variant="destructive" role="alert" title={outcome.failure.message}>
        {outcome.refusedSave && (
          <span>{studioT('Nothing was saved. Fix the settings, or use Save anyway to keep them untested.')}</span>
        )}
        <FailureDetail detail={outcome.failure.detail} />
      </Notice>
    </div>
  );
}

/** The reply to the test message, or why the model call failed. */
export function ModelTestResult({ model, result }: { model: string; result: CustomProviderModelTestResult }) {
  if (!result.ok) {
    return (
      <div ref={revealResult}>
        <Notice variant="destructive" role="alert" title={result.failure.message}>
          <FailureDetail detail={result.failure.detail} />
        </Notice>
      </div>
    );
  }
  if (!result.reply) {
    const reason = result.finishReason ? ` Finish reason: ${result.finishReason}.` : '';
    return (
      <div ref={revealResult}>
        <Notice variant="warning" role="status">
          {model} {studioT('answered in')}
          {result.latencyMs} {studioT('ms with an empty reply.')}
          {reason}
        </Notice>
      </div>
    );
  }
  return (
    <div ref={revealResult}>
      <Notice
        variant="success"
        role="status"
        title={studioT('{value0} replied in {value1} ms', { value0: model, value1: result.latencyMs })}
      >
        <Txt as="p" variant="caption" font="mono" wrap="pre">
          {result.reply}
        </Txt>
      </Notice>
    </div>
  );
}

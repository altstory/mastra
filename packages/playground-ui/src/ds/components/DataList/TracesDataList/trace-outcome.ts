import { t as studioT } from '@/lib/i18n';
import type { BadgeVariant } from '@/ds/components/Badge';

export interface TraceOutcomeBadge {
  label: string;
  variant: BadgeVariant;
}

/**
 * How each outcome a runtime records (`SPAN_OUTCOMES` in `@mastra/core/observability`) reads as a badge.
 * Trace lists and the trace panel both read it, so a run shows the same way in each. A `Map`, so an
 * outcome named like an object key (`__proto__`, `toString`) finds nothing instead of an inherited value.
 */
const TRACE_OUTCOME_BADGES = new Map<string, TraceOutcomeBadge>([
  [
    'success',
    {
      get label() {
        return studioT('OK');
      },
      variant: 'success',
    },
  ],
  [
    'error',
    {
      get label() {
        return studioT('ERR');
      },
      variant: 'destructive',
    },
  ],
  [
    'abort',
    {
      get label() {
        return studioT('Abort');
      },
      variant: 'warning',
    },
  ],
  [
    'interrupted',
    {
      get label() {
        return studioT('Interrupted');
      },
      variant: 'warning',
    },
  ],
  [
    'limit',
    {
      get label() {
        return studioT('Limit');
      },
      variant: 'orange',
    },
  ],
  [
    'blocked',
    {
      get label() {
        return studioT('Blocked');
      },
      variant: 'orange',
    },
  ],
  [
    'suspend',
    {
      get label() {
        return studioT('Suspend');
      },
      variant: 'info',
    },
  ],
  [
    'unknown',
    {
      get label() {
        return studioT('Unknown');
      },
      variant: 'neutral',
    },
  ],
]);

/** The badge of a recorded outcome; one no runtime of ours records (a custom producer's) reads as itself. */
export function getTraceOutcomeBadge(outcome: string): TraceOutcomeBadge {
  return TRACE_OUTCOME_BADGES.get(outcome.toLowerCase()) ?? { label: outcome, variant: 'neutral' };
}

/** The outcomes that mean the runtime stopped the run before it finished, as what happened to it. */
const STOPPED_OUTCOMES = new Map<string, string>([
  ['blocked', 'was blocked'],
  ['limit', 'hit a limit'],
  ['abort', 'was aborted'],
  ['interrupted', 'was interrupted'],
]);

/**
 * What happened to a run its runtime stopped before it finished ("was blocked", "hit a limit"…), or
 * `undefined` for an outcome that does not stop a run.
 */
export function getStoppedOutcome(outcome: string | null | undefined): string | undefined {
  return outcome ? STOPPED_OUTCOMES.get(outcome.toLowerCase()) : undefined;
}

/** A `stopReasonContext` value as text: strings as they are, anything else as JSON. */
export function formatStopReasonContextValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** The `key: value` facts a stop reason recorded, leaving out empty ones. */
export function getStopReasonFacts(context: Record<string, unknown> | null | undefined): string[] {
  return Object.entries(context ?? {})
    .filter(([, value]) => value != null)
    .map(([key, value]) => `${key}: ${formatStopReasonContextValue(value)}`);
}

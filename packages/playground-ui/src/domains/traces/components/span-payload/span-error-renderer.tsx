import { describeSpanError } from '@mastra/core/observability';
import type { SpanRecord } from '../../types';
import { SpanPayloadJson } from './span-payload-json';
import { SpanPayloadCollapsible } from './span-payload-primitives';
import { asCoreSpan } from './span-payload-registry';
import { DataKeysAndValues } from '@/ds/components/DataKeysAndValues';
import { Notice } from '@/ds/components/Notice';
import { t as studioT, useLocale } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export interface SpanErrorRendererProps {
  span: SpanRecord;
  className?: string;
}

type SpanError = NonNullable<ReturnType<typeof describeSpanError>>;

function SpanErrorFacts({ error }: { error: SpanError }) {
  useLocale();
  const hasMeta = error.id !== undefined || error.domain !== undefined || error.category !== undefined;

  return (
    <>
      {hasMeta && (
        <DataKeysAndValues>
          {error.id !== undefined && (
            <>
              <DataKeysAndValues.Key>{studioT('Id')}</DataKeysAndValues.Key>
              <DataKeysAndValues.Value>{error.id}</DataKeysAndValues.Value>
            </>
          )}
          {error.domain !== undefined && (
            <>
              <DataKeysAndValues.Key>{studioT('Domain')}</DataKeysAndValues.Key>
              <DataKeysAndValues.Value>{error.domain}</DataKeysAndValues.Value>
            </>
          )}
          {error.category !== undefined && (
            <>
              <DataKeysAndValues.Key>{studioT('Category')}</DataKeysAndValues.Key>
              <DataKeysAndValues.Value>{error.category}</DataKeysAndValues.Value>
            </>
          )}
        </DataKeysAndValues>
      )}
      {error.details !== undefined && (
        <SpanPayloadCollapsible label={studioT('Details')}>
          <SpanPayloadJson value={error.details} />
        </SpanPayloadCollapsible>
      )}
    </>
  );
}

/** The error a span recorded, without a banner, for a notice that already says the span failed; `null` when the span succeeded. */
export function SpanErrorDetails({ span, className }: SpanErrorRendererProps) {
  const error = describeSpanError(asCoreSpan(span));
  if (!error) return null;

  return (
    <div data-slot="span-error" className={cn('grid gap-2', className)}>
      <p className="wrap-anywhere">
        {error.name && <span className="font-medium">{error.name}: </span>}
        {error.message}
      </p>
      <SpanErrorFacts error={error} />
    </div>
  );
}

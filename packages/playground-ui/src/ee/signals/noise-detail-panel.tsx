import { useState } from 'react';
import { EXAMPLES_PAGE_SIZE, ExamplesPager } from './examples-pager';
import { useNoise, useNoiseExamples } from './hooks';
import { shareSentence } from './signal-formatting';

import type { ThemeSelection, ThemeSelectionStats } from './theme-drilldown-data';
import { TraceInsightView } from './trace-insight-view';
import type { TraceSignalName } from './types';
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/ds/components/Drawer';
import { Txt } from '@/ds/components/Txt';
import { raisedSurfaceStyle } from '@/ds/primitives/raised-surface';
import { t as studioT, useLocale } from '@/lib/i18n';

import { cn } from '@/lib/utils';

interface NoiseDetailPanelProps {
  entityId: string;
  entityType: string;
  snapshotId: string;
  signalName: TraceSignalName | undefined;
  filters?: ThemeSelection[];
  filteredStats?: ThemeSelectionStats;
  onClose: () => void;
}

export function NoiseDetailPanel({
  entityId,
  entityType,
  snapshotId,
  signalName,
  filters = [],
  filteredStats,
  onClose,
}: NoiseDetailPanelProps) {
  useLocale();
  const filterKey = filters
    .map(filter => `${filter.signalName}:${filter.kind === 'theme' ? filter.themeId : 'noise'}`)
    .join(',');
  const examplesContextKey = `${snapshotId}:${signalName ?? ''}:${filterKey}`;
  const [examplesPage, setExamplesPage] = useState(() => ({ contextKey: examplesContextKey, offset: 0 }));
  const examplesOffset = examplesPage.contextKey === examplesContextKey ? examplesPage.offset : 0;
  const [insightTraceId, setInsightTraceId] = useState<string>();
  const noiseQuery = useNoise(entityId, entityType, signalName, snapshotId);
  const examplesQuery = useNoiseExamples(
    entityId,
    entityType,
    signalName,
    snapshotId,
    EXAMPLES_PAGE_SIZE,
    examplesOffset,
    filters,
  );

  return (
    <Drawer
      onOpenChange={open => {
        if (!open) {
          setExamplesPage({ contextKey: '', offset: 0 });
          setInsightTraceId(undefined);
          onClose();
        }
      }}
      open={signalName !== undefined}
      overlay="none"
      side="right"
      variant="floating"
    >
      <DrawerContent>
        <DrawerHeader divided>
          <DrawerTitle>{studioT('Noise')}</DrawerTitle>
          <DrawerDescription className="sr-only">
            {studioT('Noise details for the')}
            {signalName} {studioT('trace signal')}
          </DrawerDescription>
        </DrawerHeader>
        <DrawerBody>
          <div className="flex flex-col gap-6">
            {insightTraceId !== undefined && (
              <TraceInsightView traceId={insightTraceId} onBack={() => setInsightTraceId(undefined)} />
            )}
            {insightTraceId === undefined && (
              <>
                <section aria-labelledby="noise-summary-heading">
                  <Txt as="h2" variant="eyebrow" tone="muted" id="noise-summary-heading">
                    {studioT('Summary')}
                  </Txt>
                  <Txt tone="ink" className="mt-3">
                    {studioT(
                      'Noise contains trace signal summaries that did not consistently match a recurring theme in this snapshot.',
                    )}
                  </Txt>
                  {noiseQuery.isPending && (
                    <Txt tone="muted" className="mt-4">
                      {studioT('Loading noise details…')}
                    </Txt>
                  )}
                  {noiseQuery.isError && (
                    <Txt tone="destructive" className="mt-4">
                      {studioT('Unable to load noise details.')}
                    </Txt>
                  )}
                  {noiseQuery.data && (
                    <Txt tone="ink" numeric className="mt-4">
                      {shareSentence(
                        filteredStats?.traceCount ?? noiseQuery.data.noise.traceCount,
                        filteredStats?.stageShare ?? noiseQuery.data.noise.coverage,
                      )}
                    </Txt>
                  )}
                </section>

                <section aria-labelledby="noise-examples-heading">
                  <Txt as="h2" variant="eyebrow" tone="muted" id="noise-examples-heading">
                    {studioT('Example summaries')}
                  </Txt>
                  {examplesQuery.isPending && (
                    <Txt tone="muted" className="mt-3">
                      {studioT('Loading examples…')}
                    </Txt>
                  )}
                  {examplesQuery.isError && (
                    <Txt tone="destructive" className="mt-3">
                      {studioT('Unable to load examples.')}
                    </Txt>
                  )}
                  {examplesQuery.data && (
                    <>
                      {examplesQuery.data.examples.length === 0 ? (
                        <Txt tone="muted" className="mt-3">
                          {studioT('No noise examples in this snapshot.')}
                        </Txt>
                      ) : (
                        <ul className="mt-3 space-y-3">
                          {examplesQuery.data.examples.map(example => (
                            <li key={example.traceId}>
                              <button
                                type="button"
                                aria-label={studioT('View trace insight for {value0}', { value0: example.signalText })}
                                onClick={() => setInsightTraceId(example.traceId)}
                                className={cn(
                                  'text-foreground',
                                  raisedSurfaceStyle,
                                  'w-full cursor-pointer rounded-md state-layer p-3 text-left',
                                )}
                              >
                                <Txt as="span" variant="body" className="block">
                                  {example.signalText}
                                </Txt>
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                      {noiseQuery.data && (
                        <ExamplesPager
                          traceCount={filteredStats?.traceCount ?? noiseQuery.data.noise.traceCount}
                          offset={examplesOffset}
                          onOffsetChange={offset => setExamplesPage({ contextKey: examplesContextKey, offset })}
                        />
                      )}
                    </>
                  )}
                </section>
              </>
            )}
          </div>
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

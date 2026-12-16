'use client';

import type { CompareExperimentsResponse } from '@mastra/client-js';
import { useMemo } from 'react';
import { comparedScorerNames } from './build-comparison-rows';
import type { BuildComparisonRowsParams } from './build-comparison-rows';
import type { CompareMetricKey } from './use-compare-metric-preferences';
import { useCompareMetricPreferences } from './use-compare-metric-preferences';
import { Button } from '@/ds/components/Button';
import { DropdownMenu } from '@/ds/components/DropdownMenu';
import { IconColumns3 } from '@/ds/icons/central/IconColumns3';
import { t as studioT, useLocale } from '@/lib/i18n';

const RUN_METRICS: { key: CompareMetricKey; label: string; usage?: boolean }[] = [
  {
    key: 'cost',
    get label() {
      return studioT('Cost');
    },
    usage: true,
  },
  {
    key: 'judgeCost',
    get label() {
      return studioT('Judge cost');
    },
    usage: true,
  },
  {
    key: 'duration',
    get label() {
      return studioT('Duration');
    },
  },
  {
    key: 'average',
    get label() {
      return studioT('Avg score');
    },
  },
  {
    key: 'tokens',
    get label() {
      return studioT('Tokens');
    },
    usage: true,
  },
  {
    key: 'errors',
    get label() {
      return studioT('Errors');
    },
  },
];

export interface CompareMetricsMenuProps {
  /** The comparison shown, whose scorers can be hidden too. */
  comparison?: CompareExperimentsResponse;
  /** The compared experiments' scores, which name the scorers. Without them the menu lists scorer ids. */
  scoresById?: BuildComparisonRowsParams['scoresById'];
  /** Offers the cost and token metrics. */
  supportsMetrics: boolean;
}

/** Picks which metrics the compare page shows. The choice is kept in localStorage. */
export function CompareMetricsMenu({ comparison, scoresById, supportsMetrics }: CompareMetricsMenuProps) {
  useLocale();
  const { isHidden, toggle, reset } = useCompareMetricPreferences();

  const scorerIds = useMemo(
    () =>
      [
        ...new Set(
          (comparison?.items ?? []).flatMap(item =>
            Object.values(item.results).flatMap(result => (result ? Object.keys(result.scores) : [])),
          ),
        ),
      ].sort(),
    [comparison],
  );

  const scorerNames = useMemo(() => comparedScorerNames(scoresById), [scoresById]);

  const runMetrics = RUN_METRICS.filter(metric => supportsMetrics || !metric.usage);

  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        render={
          <Button variant="ghost" size="md" icon={<IconColumns3 aria-hidden />}>
            {studioT('Metrics')}
          </Button>
        }
      />
      <DropdownMenu.Content align="end" className="min-w-56">
        <DropdownMenu.Label>{studioT('Run metrics')}</DropdownMenu.Label>
        {runMetrics.map(metric => (
          <DropdownMenu.CheckboxItem
            key={metric.key}
            checked={!isHidden(metric.key)}
            onCheckedChange={() => toggle(metric.key)}
          >
            {metric.label}
          </DropdownMenu.CheckboxItem>
        ))}
        {scorerIds.length > 0 && (
          <>
            <DropdownMenu.Separator />
            <DropdownMenu.Label>{studioT('Scorers')}</DropdownMenu.Label>
            {scorerIds.map(scorerId => {
              const key: CompareMetricKey = `scorer:${scorerId}`;
              return (
                <DropdownMenu.CheckboxItem key={key} checked={!isHidden(key)} onCheckedChange={() => toggle(key)}>
                  {scorerNames.get(scorerId) ?? scorerId}
                </DropdownMenu.CheckboxItem>
              );
            })}
          </>
        )}
        <DropdownMenu.Separator />
        <DropdownMenu.Item onSelect={reset}>{studioT('Show all metrics')}</DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

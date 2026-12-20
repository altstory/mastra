import type { ExperimentItemUsage } from '@mastra/react/hooks/experiments';
import { formatCostValue } from './comparison/comparison-metric-format';
import { KpiCard } from '@/ds/components/KpiCard';
import { ScorersIcon } from '@/ds/icons/ScorersIcon';
import { t as studioT } from '@/lib/i18n';

/** What the run's LLM judges cost, from their usage totals. The run's own cost stays in the cost card. */
export function ExperimentKpisJudgeCost({ usage }: { usage: ExperimentItemUsage }) {
  return (
    <KpiCard
      label={studioT('Judge cost')}
      icon={<ScorersIcon />}
      value={usage.estimatedCost === undefined ? '—' : formatCostValue(usage.estimatedCost, usage.costUnit)}
    />
  );
}

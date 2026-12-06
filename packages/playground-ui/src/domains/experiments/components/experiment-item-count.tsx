import { t as studioT } from '@/lib/i18n';
('use client');

import type { DatasetExperiment } from '@mastra/client-js';
import { Metadata } from '@/ds/components/Metadata';
import { Txt } from '@/ds/components/Txt';

export function ExperimentItemCount({ experiment }: { experiment: DatasetExperiment }) {
  return (
    <Txt as="span" variant="caption" tone="muted" className="tabular-nums">
      <Metadata>
        <Metadata.Item>
          {experiment.totalItems} {experiment.totalItems === 1 ? studioT('item') : studioT('items')}
        </Metadata.Item>
        {experiment.failedCount > 0 && (
          <Metadata.Item>
            {experiment.failedCount}
            {studioT('errored')}
          </Metadata.Item>
        )}
      </Metadata>
    </Txt>
  );
}

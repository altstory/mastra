import { t as studioT } from '@/lib/i18n';
import type { DatasetExperiment } from '@mastra/client-js';
import type { MouseEvent } from 'react';
import { Button } from '@/ds/components/Button';
import { TrashIcon } from '@/ds/icons/TrashIcon';

export function ExperimentsListDeleteButton({
  experiment,
  onClick,
}: {
  experiment: DatasetExperiment;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      tooltip={studioT('Delete experiment')}
      aria-label={studioT('Delete experiment {value0}', { value0: experiment.name ?? experiment.id })}
      onClick={(event: MouseEvent) => {
        event.stopPropagation();
        onClick();
      }}
    >
      <TrashIcon />
    </Button>
  );
}

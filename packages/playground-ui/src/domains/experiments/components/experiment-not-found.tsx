import { t as studioT } from '@/lib/i18n';
import type { ExperimentNotFoundProps } from './experiment-page-error';
import { Button } from '@/ds/components/Button';
import { EmptyState } from '@/ds/components/EmptyState';
import { IconArrowLeft } from '@/ds/icons/central/IconArrowLeft';
import { useLinkComponent } from '@/lib/framework';

/** The experiment page body when no experiment has the id, or its dataset is gone. */
export function ExperimentNotFound({ experimentId, experimentsHref }: ExperimentNotFoundProps) {
  const { Link } = useLinkComponent();
  return (
    <div className="flex h-full items-center justify-center">
      <EmptyState
        titleSlot={studioT('Experiment not found')}
        descriptionSlot={studioT('No experiment with id "{value0}".', { value0: experimentId })}
        actionSlot={
          <Button render={<Link href={experimentsHref} />} icon={<IconArrowLeft />}>
            {studioT('Back to experiments')}
          </Button>
        }
      />
    </div>
  );
}

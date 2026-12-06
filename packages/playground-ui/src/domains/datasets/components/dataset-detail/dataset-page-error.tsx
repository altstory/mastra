import { t as studioT } from '@/lib/i18n';
import type { ReactNode } from 'react';
import { LoadError } from '../load-error';
import { Button } from '@/ds/components/Button';
import { EmptyState } from '@/ds/components/EmptyState';
import { IconArrowLeft } from '@/ds/icons/central/IconArrowLeft';
import { useLinkComponent } from '@/lib/framework';
import { is404NotFoundError } from '@/utils/errors';

export interface DatasetPageErrorProps {
  /** What loading the dataset failed with. */
  error: unknown;
  datasetId: string;
  /** Where "Back to datasets" goes when the dataset does not exist. */
  datasetsHref: string;
  /** Shown when the session expired, with the host's way to log in again, e.g. `SessionExpired`. */
  sessionExpired?: ReactNode;
}

/** The dataset page body when the dataset failed to load, or does not exist. */
export function DatasetPageError({ error, datasetId, datasetsHref, sessionExpired }: DatasetPageErrorProps) {
  const { Link } = useLinkComponent();

  return (
    <div className="flex h-full items-center justify-center">
      {is404NotFoundError(error) ? (
        <EmptyState
          titleSlot={studioT('Dataset not found')}
          descriptionSlot={studioT('No dataset with id "{value0}".', { value0: datasetId })}
          actionSlot={
            <Button render={<Link href={datasetsHref} />} icon={<IconArrowLeft />}>
              {studioT('Back to datasets')}
            </Button>
          }
        />
      ) : (
        <LoadError
          error={error}
          resource="datasets"
          title={studioT('Failed to load dataset')}
          sessionExpired={sessionExpired}
        />
      )}
    </div>
  );
}

'use client';

import type { NewDatasetFields, OnDatasetCopyProgress } from '../utils/dataset-item-copy';
import { NewDatasetForm } from './new-dataset-form';
import { useDatasetCopyAction } from './use-dataset-copy-action';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/ds/components/Dialog';
import { t as studioT, useLocale } from '@/lib/i18n';

import { Trans } from '@/lib/i18n/trans';
import { pluralize } from '@/lib/string';
import { toast } from '@/utils/toast';

export interface CreateDatasetFromItemsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** How many items the new dataset gets. */
  itemCount: number;
  /**
   * Creates the dataset with copies of the items (e.g. Studio's `useDatasetItemsCopy().createFromItems`), reporting its
   * progress, and resolves with it.
   */
  onCreate: (fields: NewDatasetFields, onProgress: OnDatasetCopyProgress) => Promise<{ id: string }>;
  onSuccess?: (datasetId: string) => void;
}

const reason = (error: unknown) => (error instanceof Error ? error.message : 'Unknown error');

/** Creates a dataset from items, through the host's `onCreate`. */
export function CreateDatasetFromItemsDialog({
  open,
  onOpenChange,
  itemCount,
  onCreate,
  onSuccess,
}: CreateDatasetFromItemsDialogProps) {
  const creation = useDatasetCopyAction(
    async (fields: NewDatasetFields, onProgress: OnDatasetCopyProgress) => {
      const dataset = await onCreate(fields, onProgress);
      toast.success(studioT('Dataset created with {value0}', { value0: pluralize(itemCount, 'item') }));
      onOpenChange(false);
      onSuccess?.(dataset.id);
    },
    error => toast.error(studioT('Failed to create dataset: {value0}', { value0: reason(error) })),
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange} pending={creation.isRunning}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{studioT('Create Dataset from Items')}</DialogTitle>
        </DialogHeader>
        {/* Mounted only while open, so every opening starts empty. */}
        <NewDatasetForm itemCount={itemCount} creation={creation} />
      </DialogContent>
    </Dialog>
  );
}

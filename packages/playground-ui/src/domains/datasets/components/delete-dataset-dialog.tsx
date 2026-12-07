import { t as studioT, useLocale } from '@/lib/i18n';
('use client');

import { AlertDialog } from '@/ds/components/AlertDialog';
import { Button } from '@/ds/components/Button';
import { TrashIcon } from '@/ds/icons/TrashIcon';
import { usePendingAction } from '@/hooks/use-pending-action';
import { toast } from '@/utils/toast';

export interface DeleteDatasetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  datasetName: string;
  /** Deletes the dataset. The dialog shows its progress; a rejection keeps it open and says why. */
  onDelete: () => Promise<void>;
  onSuccess?: () => void;
}

export function DeleteDatasetDialog({
  open,
  onOpenChange,
  datasetName,
  onDelete,
  onSuccess,
}: DeleteDatasetDialogProps) {
  useLocale();
  const deletion = usePendingAction(onDelete, {
    onError: error =>
      toast.error(
        studioT('Failed to delete dataset: {value0}', {
          value0: error instanceof Error ? error.message : 'Unknown error',
        }),
      ),
  });

  const handleDelete = async () => {
    if (!(await deletion.run())) return;
    toast.success(studioT('Dataset deleted successfully'));
    onOpenChange(false);
    onSuccess?.();
  };

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Content>
        <AlertDialog.Header>
          <AlertDialog.Title>{studioT('Delete Dataset')}</AlertDialog.Title>
          <AlertDialog.Description>
            {studioT('Are you sure you want to delete "')}
            {datasetName}
            {studioT(
              '"? This will permanently delete the dataset, all its items, and run history. This action cannot be undone.',
            )}
          </AlertDialog.Description>
        </AlertDialog.Header>
        <AlertDialog.Footer>
          <AlertDialog.Cancel disabled={deletion.isRunning}>{studioT('Cancel')}</AlertDialog.Cancel>
          <Button
            icon={<TrashIcon />}
            variant="primary"
            loading={deletion.isRunning}
            onClick={() => void handleDelete()}
          >
            {studioT('Delete')}
          </Button>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    </AlertDialog>
  );
}

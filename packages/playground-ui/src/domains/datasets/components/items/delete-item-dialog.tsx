import { t as studioT } from '@/lib/i18n';
('use client');

import { usePanelClose } from './dataset-item-panel-context';
import { AlertDialog } from '@/ds/components/AlertDialog';
import { Button } from '@/ds/components/Button';
import { TrashIcon } from '@/ds/icons/TrashIcon';
import { usePendingAction } from '@/hooks/use-pending-action';
import { toast } from '@/utils/toast';

export function DeleteItemDialog({ onDelete, onClose }: { onDelete: () => Promise<void>; onClose: () => void }) {
  const closePanel = usePanelClose();
  const deletion = usePendingAction(onDelete, {
    onError: error =>
      toast.error(
        studioT('Failed to delete item: {value0}', {
          value0: error instanceof Error ? error.message : 'Unknown error',
        }),
      ),
  });

  return (
    <AlertDialog
      open
      onOpenChange={open => {
        if (!open && !deletion.isRunning) onClose();
      }}
    >
      <AlertDialog.Content>
        <AlertDialog.Header>
          <AlertDialog.Title>{studioT('Delete Item')}</AlertDialog.Title>
          <AlertDialog.Description>
            {studioT('Are you sure you want to delete this item? This action cannot be undone.')}
          </AlertDialog.Description>
        </AlertDialog.Header>
        <AlertDialog.Footer>
          <AlertDialog.Cancel disabled={deletion.isRunning}>{studioT('Cancel')}</AlertDialog.Cancel>
          <Button
            icon={<TrashIcon />}
            variant="primary"
            loading={deletion.isRunning}
            onClick={async () => {
              if (!(await deletion.run())) return;
              toast.success(studioT('Item deleted successfully'));
              onClose();
              closePanel();
            }}
          >
            {studioT('Yes, delete')}
          </Button>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    </AlertDialog>
  );
}

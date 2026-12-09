import { AlertDialog } from '@/ds/components/AlertDialog';
import { t as studioT, useLocale } from '@/lib/i18n';

export interface DeleteWorkflowRunDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}

export function DeleteWorkflowRunDialog({ open, onOpenChange, onConfirm }: DeleteWorkflowRunDialogProps) {
  useLocale();
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Content>
        <AlertDialog.Header>
          <AlertDialog.Title>{studioT('Are you absolutely sure?')}</AlertDialog.Title>
          <AlertDialog.Description>
            {studioT(
              'This action cannot be undone. This will permanently delete the workflow run and remove it from our servers.',
            )}
          </AlertDialog.Description>
        </AlertDialog.Header>
        <AlertDialog.Footer>
          <AlertDialog.Cancel>{studioT('Cancel')}</AlertDialog.Cancel>
          <AlertDialog.Action onClick={onConfirm}>{studioT('Continue')}</AlertDialog.Action>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    </AlertDialog>
  );
}

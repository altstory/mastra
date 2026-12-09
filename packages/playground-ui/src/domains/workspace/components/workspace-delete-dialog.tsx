import { useState } from 'react';
import type { WorkspaceDeleteHandler, WorkspaceEntryRef } from './use-workspace-context';
import { AlertDialog } from '@/ds/components/AlertDialog';
import { Button } from '@/ds/components/Button/Button';
import { t as studioT, useLocale } from '@/lib/i18n';

export interface WorkspaceDeleteDialogProps {
  /** The entry to delete; the dialog shows while it is set. */
  entry?: WorkspaceEntryRef;
  onDelete: WorkspaceDeleteHandler;
  onClose: () => void;
}

const describeEntry = (entry: WorkspaceEntryRef) => {
  const name = entry.path.split('/').pop();
  return entry.type === 'directory'
    ? `This permanently deletes the folder "${name}" and everything inside it.`
    : `This permanently deletes "${name}".`;
};

/** Asks before deleting an entry and waits for the host; a failed delete keeps it open to retry or cancel. */
export function WorkspaceDeleteDialog({ entry, onDelete, onClose }: WorkspaceDeleteDialogProps) {
  useLocale();
  const [isDeleting, setIsDeleting] = useState(false);

  const confirm = async () => {
    if (!entry) return;
    setIsDeleting(true);
    try {
      await onDelete(entry);
    } catch {
      // The host reports the failure.
      return;
    } finally {
      setIsDeleting(false);
    }
    onClose();
  };

  return (
    <AlertDialog
      open={entry !== undefined}
      onOpenChange={open => {
        if (!open && !isDeleting) onClose();
      }}
    >
      <AlertDialog.Content>
        <AlertDialog.Header>
          <AlertDialog.Title>
            {studioT('Delete')} {entry?.type === 'directory' ? studioT('folder') : studioT('file')}?
          </AlertDialog.Title>
          <AlertDialog.Description>
            {entry ? describeEntry(entry) : null} {studioT('This action cannot be undone.')}{' '}
          </AlertDialog.Description>
        </AlertDialog.Header>
        <AlertDialog.Footer>
          <AlertDialog.Cancel disabled={isDeleting}>{studioT('Cancel')}</AlertDialog.Cancel>
          <Button variant="destructive" onClick={() => void confirm()} loading={isDeleting}>
            {studioT('Delete')}
          </Button>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    </AlertDialog>
  );
}

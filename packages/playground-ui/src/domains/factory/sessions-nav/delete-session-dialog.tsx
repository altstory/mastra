import type { ReactNode } from 'react';
import {
  Dialog,
  DialogAction,
  DialogCancel,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ds/components/Dialog';
import { t as studioT } from '@/lib/i18n';

export function DeleteSessionDialog({
  name,
  title = studioT('Delete session?'),
  ariaLabel = studioT('Delete session'),
  description,
  pending,
  onCancel,
  onConfirm,
}: {
  name: string;
  title?: string;
  ariaLabel?: string;
  /** What deleting removes; defaults to the session and its conversation. */
  description?: ReactNode;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open onOpenChange={open => !open && onCancel()} intent="destructive" pending={pending}>
      <DialogContent size="sm" aria-label={ariaLabel}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {description ?? (
              <>
                {studioT('This deletes the')}
                <span className="text-foreground">{name}</span>{' '}
                {studioT('session and its conversation. This can’t be undone.')}
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogCancel>{studioT('Cancel')}</DialogCancel>
          <DialogAction onConfirm={onConfirm}>{studioT('Delete')}</DialogAction>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

import { usePromptBlockPickerContext } from './prompt-block-picker-context';
import { PromptBlockPickerFrame } from './prompt-block-picker-frame';
import { Skeleton } from '@/ds/components/Skeleton';
import { t as studioT } from '@/lib/i18n';

/** The prompt block picker while the host loads the prompt blocks. */
export function PromptBlockPickerDialogSkeleton() {
  const { open, onOpenChange } = usePromptBlockPickerContext();

  return (
    <PromptBlockPickerFrame open={open} onOpenChange={onOpenChange}>
      <div role="status" aria-label={studioT('Loading prompt blocks')} className="flex flex-col gap-2">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-2/3" />
      </div>
    </PromptBlockPickerFrame>
  );
}

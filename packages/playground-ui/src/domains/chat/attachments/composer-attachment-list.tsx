import type { ComponentProps } from 'react';
import { ComposerAttachments } from '@/ds/components/Composer';
import { ScrollArea } from '@/ds/components/ScrollArea';
import { t as studioT, useLocale } from '@/lib/i18n';

export function ComposerAttachmentList({ className, ...props }: ComponentProps<typeof ComposerAttachments>) {
  useLocale();
  return (
    <ScrollArea orientation="horizontal" mask={false} data-slot="composer-attachment-scroll-area">
      <ComposerAttachments aria-label={studioT('Draft attachments')} className={className} {...props} />
    </ScrollArea>
  );
}

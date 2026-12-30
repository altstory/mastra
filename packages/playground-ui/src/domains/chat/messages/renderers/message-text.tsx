import { t as studioT, useLocale } from '@/lib/i18n';
import { useState } from 'react';
import type { MessageMetadata } from '../message-metadata';
import { TripwireNotice } from '../tripwire-notice';
import { MessageProse } from './message-prose';
import { errorMessage, messageTextKind } from './message-text-kind';
import { Badge } from '@/ds/components/Badge';
import { DisclosureChevron } from '@/ds/components/DisclosureChevron';
import { Notice } from '@/ds/components/Notice';
import { IconCircleCheck } from '@/ds/icons/central/IconCircleCheck';
import { Icon } from '@/ds/icons/Icon';

export interface MessageTextProps {
  text: string;
  metadata: MessageMetadata | undefined;
  streaming?: boolean;
  tableActions?: boolean;
  filePaths?: readonly string[];
}

/**
 * Part-level text renderer. Markdown for normal text, plus the legacy
 * error/completion handling previously in `ErrorAwareText` (which read part
 * metadata).
 */
export const MessageText = ({ text, metadata, streaming, tableActions, filePaths }: MessageTextProps) => {
  useLocale();
  const [collapsedCompletionCheck, setCollapsedCompletionCheck] = useState(false);

  switch (messageTextKind(text, metadata)) {
    case 'tripwire':
      return <TripwireNotice reason={text} tripwire={metadata?.tripwire} />;

    case 'warning':
      return (
        <Notice variant="warning" title={studioT('Warning')}>
          <Notice.Message>{text}</Notice.Message>
        </Notice>
      );

    case 'error':
      return (
        <Notice variant="destructive" title={studioT('Error')}>
          <Notice.Message>{errorMessage(text)}</Notice.Message>
        </Notice>
      );

    case 'completion':
      return (
        <div className="mb-2 space-y-2">
          <button
            onClick={() => setCollapsedCompletionCheck(s => !s)}
            aria-expanded={!collapsedCompletionCheck}
            className="flex items-center gap-2"
          >
            <Icon>
              <DisclosureChevron direction="right" />
            </Icon>
            <Badge variant="blue" icon={<IconCircleCheck />}>
              {collapsedCompletionCheck ? studioT('Show') : studioT('Hide')} {studioT('completion check')}
            </Badge>
          </button>
          {!collapsedCompletionCheck && (
            <Notice
              variant="info"
              title={metadata?.completionResult?.passed ? studioT('Complete') : studioT('Not Complete')}
            >
              <MessageProse text={text} />
            </Notice>
          )}
        </div>
      );

    default:
      return <MessageProse text={text} streaming={streaming} tableActions={tableActions} filePaths={filePaths} />;
  }
};

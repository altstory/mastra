import { errorMessage } from './error-message';
import { Button } from '@/ds/components/Button';
import { Notice } from '@/ds/components/Notice';
import { IconEyeOpen } from '@/ds/icons/central/IconEyeOpen';
import { IconRocket } from '@/ds/icons/central/IconRocket';
import { usePendingAction } from '@/hooks/use-pending-action';
import { t as studioT } from '@/lib/i18n';

import { toast } from '@/utils/toast';

export interface PromptBlockEditPreviousVersionNoticeProps {
  /** The version is the published one, so there is nothing to publish. */
  published: boolean;
  /** Holds publishing off, e.g. while the host is writing the block from elsewhere on the page. */
  disabled?: boolean;
  /** Goes back to the latest version. */
  onViewLatest: () => void;
  /** Publishes this version as it is. A rejection says why. */
  onPublish: () => Promise<void>;
}

/** Says the editor shows a previous version, and offers to publish it or go back to the latest. */
export function PromptBlockEditPreviousVersionNotice({
  published,
  disabled = false,
  onViewLatest,
  onPublish,
}: PromptBlockEditPreviousVersionNoticeProps) {
  const publishing = usePendingAction(
    async () => {
      await onPublish();
      toast.success(studioT('Version published'));
    },
    { onError: error => toast.error(studioT('Failed to publish version: {value0}', { value0: errorMessage(error) })) },
  );

  return (
    <Notice variant="info" title={studioT('This is a previous version')}>
      <Notice.Message>{studioT('You are seeing a specific version of the prompt block.')}</Notice.Message>
      <div className="flex gap-2">
        <Button icon={<IconEyeOpen />} type="button" variant="default" size="sm" onClick={onViewLatest}>
          {studioT('View latest version')}
        </Button>
        <Button
          icon={<IconRocket />}
          type="button"
          variant="default"
          size="sm"
          onClick={() => void publishing.run()}
          disabled={published || disabled}
          loading={publishing.isRunning}
        >
          {studioT('Publish this version')}
        </Button>
      </div>
    </Notice>
  );
}

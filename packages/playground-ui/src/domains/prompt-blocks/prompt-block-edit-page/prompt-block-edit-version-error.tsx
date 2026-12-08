import { Button } from '@/ds/components/Button';
import { EmptyState } from '@/ds/components/EmptyState';
import { IconEyeOpen } from '@/ds/icons/central/IconEyeOpen';
import { t as studioT } from '@/lib/i18n';

export interface PromptBlockEditVersionErrorProps {
  /** Goes back to the latest version. */
  onViewLatest: () => void;
}

/** Takes the editor's place when the picked version failed to load. */
export function PromptBlockEditVersionError({ onViewLatest }: PromptBlockEditVersionErrorProps) {
  return (
    <EmptyState
      variant="fill"
      tone="error"
      titleSlot={studioT("Couldn't load this version")}
      descriptionSlot={studioT('Edit the latest version instead, or pick another one.')}
      actionSlot={
        <Button icon={<IconEyeOpen />} type="button" size="sm" onClick={onViewLatest}>
          {studioT('View latest version')}
        </Button>
      }
    />
  );
}

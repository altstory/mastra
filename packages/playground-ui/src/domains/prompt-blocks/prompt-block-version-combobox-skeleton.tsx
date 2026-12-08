import type { PromptBlockVersionTriggerProps } from './prompt-block-version-trigger-props';
import { Combobox } from '@/ds/components/Combobox';
import { t as studioT } from '@/lib/i18n';

/** The version menu while the versions load. */
export function PromptBlockVersionComboboxSkeleton(trigger: PromptBlockVersionTriggerProps) {
  return (
    <Combobox
      {...trigger}
      aria-label={studioT('Version')}
      options={[]}
      placeholder={studioT('Loading versions…')}
      disabled
    />
  );
}

import { PromptBlockEditUsedBySection } from './prompt-block-edit-used-by-section';
import { Txt } from '@/ds/components/Txt';
import { t as studioT } from '@/lib/i18n';

/** The agents that use the prompt block, when the host failed to load them. */
export function PromptBlockEditUsedByError() {
  return (
    <PromptBlockEditUsedBySection>
      <Txt variant="caption" tone="destructive">
        {studioT("Couldn't load the agents that use this block.")}
      </Txt>
    </PromptBlockEditUsedBySection>
  );
}

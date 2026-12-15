import { ModelNoticeLink } from '@mastra/playground-ui/domains/llm';
import { t as studioT } from '@mastra/playground-ui/lib/i18n';
import { openModelSetupGuide } from '../model-setup';
import type { ModelSetupGuide } from '../model-setup';

/** "How to set it up?" after a model notice. It opens the setup guide. */
export function ModelSetupLink({ guide }: { guide: ModelSetupGuide }) {
  return <ModelNoticeLink onClick={() => openModelSetupGuide(guide)}>{studioT('How to set it up?')}</ModelNoticeLink>;
}

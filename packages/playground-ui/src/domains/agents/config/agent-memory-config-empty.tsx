import { Txt } from '@/ds/components/Txt';
import { t as studioT, useLocale } from '@/lib/i18n';

/** The agent has no memory configuration to show. */
export function AgentMemoryConfigEmpty() {
  useLocale();
  return (
    <Txt variant="caption" tone="muted">
      {studioT('No memory configuration available')}
    </Txt>
  );
}

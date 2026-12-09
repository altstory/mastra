import type { AgentComboboxTriggerProps } from './agent-combobox-trigger-props';
import { Combobox } from '@/ds/components/Combobox';
import { t as studioT, useLocale } from '@/lib/i18n';

/** The agent picker while the host loads the agents: it cannot be opened yet. */
export function AgentComboboxSkeleton(trigger: AgentComboboxTriggerProps) {
  useLocale();
  return <Combobox {...trigger} options={[]} placeholder={studioT('Loading agents...')} disabled />;
}

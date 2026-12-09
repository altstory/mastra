import { AgentComboboxReloadError } from './agent-combobox-reload-error';
import type { AgentComboboxTriggerProps } from './agent-combobox-trigger-props';
import { Combobox } from '@/ds/components/Combobox';
import { t as studioT, useLocale } from '@/lib/i18n';

export interface AgentComboboxErrorProps extends AgentComboboxTriggerProps {
  /** Why the host has no agents to offer. */
  error: Error;
}

/** The agent picker when the agents failed to load. It says why in a toast. */
export function AgentComboboxError({ error, ...trigger }: AgentComboboxErrorProps) {
  useLocale();
  return (
    <>
      <AgentComboboxReloadError error={error} />
      <Combobox {...trigger} options={[]} placeholder={studioT('Select an agent')} disabled />
    </>
  );
}

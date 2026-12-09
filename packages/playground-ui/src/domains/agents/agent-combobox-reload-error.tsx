import { useEffect } from 'react';
import { t as studioT, useLocale } from '@/lib/i18n';
import { toast } from '@/utils/toast';

export interface AgentComboboxReloadErrorProps {
  /** Why loading the agents failed. */
  error: Error;
}

/**
 * Says in a toast why loading the agents failed. It draws nothing, so the host can render it beside a picker that
 * keeps the agents it already has.
 */
export function AgentComboboxReloadError({ error }: AgentComboboxReloadErrorProps) {
  useLocale();
  useEffect(() => {
    toast.error(studioT('Error loading agents: {value0}', { value0: error.message }));
  }, [error]);

  return null;
}

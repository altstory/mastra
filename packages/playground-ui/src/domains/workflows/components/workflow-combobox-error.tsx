import { useEffect } from 'react';
import type { WorkflowComboboxTriggerProps } from './workflow-combobox-trigger-props';
import { Combobox } from '@/ds/components/Combobox';
import { t as studioT, useLocale } from '@/lib/i18n';
import { toast } from '@/utils/toast';

export interface WorkflowComboboxErrorProps extends WorkflowComboboxTriggerProps {
  /** Why the host has no workflows to offer. */
  error: Error;
}

/** The workflow picker when the workflows failed to load. It says why in a toast. */
export function WorkflowComboboxError({ error, ...trigger }: WorkflowComboboxErrorProps) {
  useLocale();
  useEffect(() => {
    toast.error(studioT('Error loading workflows: {value0}', { value0: error.message }));
  }, [error]);

  return <Combobox {...trigger} options={[]} placeholder={studioT('Select a workflow')} disabled />;
}

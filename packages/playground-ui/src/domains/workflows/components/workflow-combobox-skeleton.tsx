import type { WorkflowComboboxTriggerProps } from './workflow-combobox-trigger-props';
import { Combobox } from '@/ds/components/Combobox';
import { t as studioT, useLocale } from '@/lib/i18n';

/** The workflow picker while the host loads the workflows. */
export function WorkflowComboboxSkeleton(trigger: WorkflowComboboxTriggerProps) {
  useLocale();
  return <Combobox {...trigger} options={[]} placeholder={studioT('Loading workflows...')} disabled />;
}

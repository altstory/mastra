'use client';

import type { PickerTriggerProps } from './picker-trigger-props';
import { Combobox } from '@/ds/components/Combobox';
import { t as studioT } from '@/lib/i18n';

/** The version picker when the versions failed to load. */
export function DatasetVersionsError({ size = 'md', ...trigger }: PickerTriggerProps) {
  return <Combobox {...trigger} size={size} options={[]} placeholder={studioT('Versions unavailable')} disabled />;
}

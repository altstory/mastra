import { t as studioT, useLocale } from '@/lib/i18n';
import type { ReactNode } from 'react';
import { DropdownMenu } from '@/ds/components/DropdownMenu';
import { IconArrowRotateCounterClockwise } from '@/ds/icons/central/IconArrowRotateCounterClockwise';
import { IconSettingsSliderHor } from '@/ds/icons/central/IconSettingsSliderHor';

export function PropertiesMenu({
  label,
  changedCount,
  onReset,
  align = 'start',
  children,
}: {
  label: string;
  changedCount: number;
  onReset: () => void;
  align?: 'start' | 'end';
  children: ReactNode;
}) {
  useLocale();
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        variant="ghost"
        size={changedCount === 0 ? 'icon-sm' : 'sm'}
        aria-label={
          changedCount === 0 ? label : studioT('{value0}, {value1} changed', { value0: label, value1: changedCount })
        }
        tooltip={label}
      >
        <IconSettingsSliderHor aria-hidden />
        {changedCount > 0 && <span className="tabular-nums">{changedCount}</span>}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align={align}>
        {children}
        <DropdownMenu.Separator />
        <DropdownMenu.Item disabled={changedCount === 0} onClick={onReset}>
          <IconArrowRotateCounterClockwise aria-hidden />
          <span>{studioT('Reset to default')}</span>
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

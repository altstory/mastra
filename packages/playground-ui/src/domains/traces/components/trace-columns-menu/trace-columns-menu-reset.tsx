import type { TraceColumnPreferences } from '../../trace-list-columns';
import { useTraceColumnsMenu } from './trace-columns-menu-context';
import { DropdownMenu } from '@/ds/components/DropdownMenu';
import { t as studioT } from '@/lib/i18n';

/** "Reset to defaults": hands the host the list's default selection. */
export function TraceColumnsMenuReset({ defaults }: { defaults: TraceColumnPreferences }) {
  const { onChange } = useTraceColumnsMenu();
  return (
    <>
      <DropdownMenu.Separator />
      <DropdownMenu.Item onSelect={() => onChange(defaults)}>{studioT('Reset to defaults')}</DropdownMenu.Item>
    </>
  );
}

import { DropdownMenu } from '@/ds/components/DropdownMenu';
import { IconColumns3 } from '@/ds/icons/central/IconColumns3';
import { t as studioT } from '@/lib/i18n';

/** The "Columns" button in place, inert, while the host loads what the picker offers. */
export function TraceColumnsMenuSkeleton() {
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger disabled size="icon-sm" tooltip={studioT('Columns')}>
        <IconColumns3 aria-hidden />
      </DropdownMenu.Trigger>
    </DropdownMenu>
  );
}

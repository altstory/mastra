import type { ReactNode, RefObject } from 'react';
import { DropdownMenu } from '@/ds/components/DropdownMenu';
import { Sidebar } from '@/ds/components/Sidebar';

import { IconDotGrid1x3Horizontal } from '@/ds/icons/central/IconDotGrid1x3Horizontal';
import { t as studioT } from '@/lib/i18n';

export function SessionActionsMenu({
  name,
  anchor,
  disabled,
  children,
}: {
  name: string;
  anchor: RefObject<HTMLElement | null>;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger
        render={
          <Sidebar.NavAction
            aria-label={studioT('Session actions for {value0}', { value0: name })}
            disabled={disabled}
            revealOnHover
          >
            <IconDotGrid1x3Horizontal />
          </Sidebar.NavAction>
        }
      />
      <DropdownMenu.Content anchor={anchor} align="end">
        {children}
      </DropdownMenu.Content>
    </DropdownMenu>
  );
}

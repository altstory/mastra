import type { ReactNode } from 'react';
import { ChatLayoutSide } from './chat-layout-side';
import { SideDrawer } from './side-drawer';
import { t as studioT } from '@/lib/i18n';

export function ChatLayoutDetails({
  mobile,
  open,
  onOpenChange,
  children,
}: {
  mobile: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  if (mobile) {
    return (
      <SideDrawer side="right" title={studioT('Details')} open={open} onOpenChange={onOpenChange}>
        {children}
      </SideDrawer>
    );
  }
  return (
    <ChatLayoutSide side="end" open={open}>
      {children}
    </ChatLayoutSide>
  );
}

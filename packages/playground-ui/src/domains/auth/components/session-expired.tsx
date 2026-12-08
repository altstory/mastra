import { SessionExpiredLogInButton } from './session-expired-log-in-button';
import type { SessionExpiredLogInButtonProps } from './session-expired-log-in-button';
import { EmptyState } from '@/ds/components/EmptyState';
import type { EmptyStateProps } from '@/ds/components/EmptyState';
import { IconClockSnooze } from '@/ds/icons/central/IconClockSnooze';

import { t as studioT, useLocale } from '@/lib/i18n';

export type SessionExpiredProps = {
  variant?: EmptyStateProps['variant'];
  /** The host's login. Without it, the message shows no log in button. */
  onLogIn?: SessionExpiredLogInButtonProps['onLogIn'];
};

export function SessionExpired({ variant, onLogIn }: SessionExpiredProps) {
  useLocale();
  return (
    <EmptyState
      variant={variant}
      iconSlot={<IconClockSnooze />}
      titleSlot={studioT('Session Expired')}
      descriptionSlot={studioT('Your session has expired. Please log in again to continue.')}
      actionSlot={onLogIn ? <SessionExpiredLogInButton onLogIn={onLogIn} /> : undefined}
    />
  );
}

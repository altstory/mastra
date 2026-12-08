import type { AgentControllerSessionSettings } from '@mastra/client-js';
import { playDoneSound, saveDoneSound, useDoneSound } from './done-sound';
import type { DoneSound } from './done-sound';

import { SettingsSubsection } from './settings-subsection';
import { SoundPicker } from './sound-picker';
import { SegmentedControl, SegmentedControlItem } from '@/ds/components/SegmentedControl';

import { ThemeToggle } from '@/ds/components/ThemeToggle';
import { SettingsContainer, SettingsRow } from '@/ds/new/settings';
import { t as studioT, useLocale } from '@/lib/i18n';

type NotificationMode = AgentControllerSessionSettings['notifications'];

/** Completion alerts. Stored with the session settings, so the host supplies them. */
export interface PreferencesNotifications {
  mode: NotificationMode;
  disabled?: boolean;
  onChange: (mode: NotificationMode) => void;
}

export function PreferencesSettings({
  notifications,
  title = studioT('Preferences'),
  showTheme = true,
}: {
  notifications?: PreferencesNotifications;
  /** Group heading. Override when the page itself is already titled Preferences. */
  title?: string;
  /** Hide when the host already offers a theme control elsewhere. */
  showTheme?: boolean;
}) {
  useLocale();
  const doneSound = useDoneSound();
  const changeDoneSound = (next: DoneSound) => {
    saveDoneSound(next);
    playDoneSound(next);
  };
  return (
    <SettingsSubsection
      scope="personal"
      title={title}
      description={notifications ? undefined : studioT('Stored in this browser.')}
    >
      <SettingsContainer>
        {showTheme && (
          <SettingsRow label={studioT('Theme')} description={studioT('Color scheme for the interface.')}>
            <ThemeToggle />
          </SettingsRow>
        )}
        <SettingsRow label={studioT('Completion sound')} description={studioT('Played when an agent run finishes.')}>
          <SoundPicker value={doneSound} onChange={changeDoneSound} />
        </SettingsRow>
        {notifications && (
          <SettingsRow label={studioT('Notifications')} description={studioT('How completion alerts are delivered.')}>
            <SegmentedControl
              aria-label={studioT('Notifications')}
              value={notifications.mode}
              disabled={notifications.disabled}
              onValueChange={notifications.onChange}
            >
              <SegmentedControlItem value="off">{studioT('Off')}</SegmentedControlItem>
              <SegmentedControlItem value="bell">{studioT('Bell')}</SegmentedControlItem>
              <SegmentedControlItem value="system">{studioT('System')}</SegmentedControlItem>
              <SegmentedControlItem value="both">{studioT('Both')}</SegmentedControlItem>
            </SegmentedControl>
          </SettingsRow>
        )}
      </SettingsContainer>
    </SettingsSubsection>
  );
}

import { useChatRuntime } from '../../context/useChatRuntime';
import { t as studioT } from '@/lib/i18n';

/** Count of queued follow-up messages, shown only when work is pending. */
export function QueuedFollowUps() {
  const { followUpCount } = useChatRuntime();

  if ((followUpCount ?? 0) <= 0) return null;

  return (
    <span>
      {followUpCount} {studioT('queued')}
    </span>
  );
}

import { t as studioT, useLocale } from '@/lib/i18n';
import { agentGlyph } from '@/ds/components/AgentIndicator';
import { Button } from '@/ds/components/Button';
import { Txt } from '@/ds/components/Txt';
import { Icon } from '@/ds/icons/Icon';
import { overlaySurfaceStyle } from '@/ds/primitives/raised-surface';
import { cn } from '@/lib/utils';

const AgentGlyph = agentGlyph('idle');

/** Over the code while the agent works: the viewer goes where it goes, until the reader looks elsewhere. */
export function FollowPill({
  agentName = 'the agent',
  following,
  onFollowingChange,
}: {
  agentName?: string;
  following: boolean;
  onFollowingChange: (following: boolean) => void;
}) {
  useLocale();
  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-4 z-1 flex justify-center">
      <div
        className={cn(
          overlaySurfaceStyle,
          'pointer-events-auto flex h-10 max-w-full min-w-0 items-center gap-2 rounded-full ps-4 pe-1.5',
          'transition-opacity motion-reduce:transition-none starting:opacity-0',
        )}
      >
        <Icon size="sm">
          <AgentGlyph aria-hidden />
        </Icon>
        <Txt as="span" role="status" variant="body-sm" tone="ink" truncate className="min-w-0">
          {following
            ? studioT('Following {value0}', { value0: agentName })
            : studioT('{value0}{value1} is working', {
                value0: agentName.charAt(0).toUpperCase(),
                value1: agentName.slice(1),
              })}
        </Txt>
        <Button variant="ghost" size="sm" className="shrink-0" onClick={() => onFollowingChange(!following)}>
          {following ? studioT('Unfollow') : studioT('Follow')}
        </Button>
      </div>
    </div>
  );
}

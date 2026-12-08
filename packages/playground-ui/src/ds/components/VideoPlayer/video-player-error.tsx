import { failureDescriptions } from './video-failure';
import type { VideoFailure } from './video-failure';
import { Button } from '@/ds/components/Button/Button';
import { EmptyState } from '@/ds/components/EmptyState/EmptyState';
import { t as studioT } from '@/lib/i18n';

export interface VideoPlayerErrorProps {
  failure: VideoFailure;
  onRetry: () => void;
}

export function VideoPlayerError({ failure, onRetry }: VideoPlayerErrorProps) {
  return (
    <EmptyState
      tone="error"
      titleSlot={studioT('Couldn’t load the video')}
      descriptionSlot={failureDescriptions[failure]}
      actionSlot={
        <Button type="button" onClick={onRetry}>
          {studioT('Retry')}
        </Button>
      }
    />
  );
}

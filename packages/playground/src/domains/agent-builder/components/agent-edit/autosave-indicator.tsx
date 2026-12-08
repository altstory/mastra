import { Spinner } from '@mastra/playground-ui/components/Spinner';
import { Txt } from '@mastra/playground-ui/components/Txt';
import { IconCheckmark2Medium } from '@mastra/playground-ui/icons/central/IconCheckmark2Medium';

import { t as studioT, useLocale } from '@mastra/playground-ui/lib/i18n';
import { controlStateColorTransition } from '@mastra/playground-ui/primitives/transitions';
import { quietTextHover } from '@mastra/playground-ui/primitives/typography';
import { cn } from '@mastra/playground-ui/utils/cn';
import type { AutosaveStatus } from '@/domains/agent-builder/hooks/use-autosave-agent';

interface AutosaveIndicatorProps {
  status: AutosaveStatus;
  lastError: Error | null;
  onRetry: () => void;
}

export const AutosaveIndicator = ({ status, lastError, onRetry }: AutosaveIndicatorProps) => {
  useLocale();
  if (status === 'saving') {
    return (
      <span className="flex items-center gap-1.5" data-testid="agent-builder-autosave-saving">
        <Spinner size="sm" />
        <Txt as="span" variant="caption" tone="muted">
          {studioT('Saving…')}
        </Txt>
      </span>
    );
  }

  if (status === 'saved') {
    return (
      <span className="flex items-center gap-1.5" data-testid="agent-builder-autosave-saved">
        <IconCheckmark2Medium tone="muted" className="size-icon-sm" />
        <Txt as="span" variant="caption" tone="muted">
          {studioT('Saved')}
        </Txt>
      </span>
    );
  }

  if (status === 'error') {
    return (
      <span className="flex items-center gap-1.5 text-muted-foreground" data-testid="agent-builder-autosave-error">
        <Txt aria-label={lastError?.message} as="span" variant="caption">
          {studioT('Failed to save')}
        </Txt>
        <button
          type="button"
          onClick={onRetry}
          data-testid="agent-builder-autosave-retry"
          className={cn('underline underline-offset-2', quietTextHover, controlStateColorTransition)}
        >
          <Txt as="span" variant="caption">
            {studioT('Retry')}
          </Txt>
        </button>
      </span>
    );
  }

  return null;
};

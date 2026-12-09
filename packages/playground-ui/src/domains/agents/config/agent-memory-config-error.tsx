import { useState } from 'react';
import { Button } from '@/ds/components/Button';
import { Txt } from '@/ds/components/Txt';
import { t as studioT, useLocale } from '@/lib/i18n';

export interface AgentMemoryConfigErrorProps {
  /** Loads the configuration again. The button spins until the returned promise settles. */
  onRetry: () => Promise<unknown>;
}

/** The memory settings failed to load; the user can try again. */
export function AgentMemoryConfigError({ onRetry }: AgentMemoryConfigErrorProps) {
  useLocale();
  const [retrying, setRetrying] = useState(false);

  const retry = async () => {
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div role="alert" className="flex flex-col items-start gap-2">
      <Txt variant="caption" tone="muted">
        {studioT('Unable to load memory configuration')}
      </Txt>
      <Button size="sm" loading={retrying} onClick={() => void retry()}>
        {studioT('Retry')}
      </Button>
    </div>
  );
}

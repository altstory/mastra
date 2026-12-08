import { RefBlockFrame } from './ref-block-frame';
import type { RefInstructionBlock } from './types';
import { Txt } from '@/ds/components/Txt';
import { t as studioT } from '@/lib/i18n';

export interface AgentCMSRefBlockErrorProps {
  block: RefInstructionBlock;
}

/** A reference to a shared prompt that failed to load. */
export function AgentCMSRefBlockError({ block }: AgentCMSRefBlockErrorProps) {
  return (
    <RefBlockFrame block={block}>
      <Txt variant="caption" tone="destructive">
        {studioT("Couldn't load this prompt block.")}
      </Txt>
    </RefBlockFrame>
  );
}

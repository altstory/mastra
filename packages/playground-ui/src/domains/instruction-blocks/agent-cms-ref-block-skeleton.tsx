import { RefBlockFrame } from './ref-block-frame';
import type { RefInstructionBlock } from './types';
import { Skeleton } from '@/ds/components/Skeleton';
import { t as studioT } from '@/lib/i18n';

export interface AgentCMSRefBlockSkeletonProps {
  block: RefInstructionBlock;
}

/** A reference to a shared prompt while the host loads the prompt. */
export function AgentCMSRefBlockSkeleton({ block }: AgentCMSRefBlockSkeletonProps) {
  return (
    <RefBlockFrame block={block}>
      <div role="status" aria-label={studioT('Loading prompt block')} className="flex flex-col gap-2 py-1">
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-4 w-full" />
      </div>
    </RefBlockFrame>
  );
}

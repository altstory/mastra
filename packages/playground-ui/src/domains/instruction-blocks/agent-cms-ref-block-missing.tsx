import { useAgentCMSBlocksContext } from './agent-cms-blocks-context';
import { blockIndex, blockLabel, removeBlock } from './instruction-block-list';
import { RefBlockFrame } from './ref-block-frame';
import type { RefInstructionBlock } from './types';
import { Button } from '@/ds/components/Button';
import { Txt } from '@/ds/components/Txt';
import { IconCrossMedium } from '@/ds/icons/central/IconCrossMedium';
import { t as studioT } from '@/lib/i18n';

export interface AgentCMSRefBlockMissingProps {
  block: RefInstructionBlock;
}

/** A reference to a shared prompt that no longer exists. It can still be taken out of the instructions. */
export function AgentCMSRefBlockMissing({ block }: AgentCMSRefBlockMissingProps) {
  const { items, onChange, readOnly } = useAgentCMSBlocksContext();
  const label = blockLabel(blockIndex(items, block.id));

  return (
    <RefBlockFrame
      block={block}
      actions={
        !readOnly && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={studioT('Remove {value0} from instructions', { value0: label })}
            tooltip={studioT('Remove from instructions')}
            onClick={() => onChange(removeBlock(items, block.id))}
          >
            <IconCrossMedium />
          </Button>
        )
      }
    >
      <Txt variant="caption" tone="warning">
        {studioT('Prompt block not found (ID:')}
        {block.promptBlockId})
      </Txt>
    </RefBlockFrame>
  );
}

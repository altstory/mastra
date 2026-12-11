import { UNSET_THINKING_LEVEL_LABEL } from '../../services/thinkingLevels';
import { useSessionThinking } from './useSessionThinking';
import { ThinkingLevelRamp } from '@/ds/components/ThinkingLevel';
import { t as studioT } from '@/lib/i18n';

interface SessionThinkingSettingsProps {
  modelId: string | undefined;
  switchingModel: boolean;
}

/** The thinking level inside the model picker, under the model list. Same size while loading or unavailable. */
export function SessionThinkingSettings({ modelId, switchingModel }: SessionThinkingSettingsProps) {
  const thinking = useSessionThinking(modelId, switchingModel);
  if (!thinking) return null;
  const { options, state, summary, setLevel, resetLevel } = thinking;

  if ('unavailableReason' in state) {
    return (
      <div
        role="group"
        aria-label={
          state.waiting
            ? studioT('Thinking: loading')
            : studioT('Thinking: unavailable. {value0}', { value0: state.unavailableReason })
        }
      >
        <ThinkingLevelRamp
          options={options}
          value={undefined}
          label={studioT('Thinking')}
          loading={state.waiting}
          unavailableReason={state.waiting ? undefined : state.unavailableReason}
          onChange={setLevel}
        />
      </div>
    );
  }

  return (
    <div role="group" aria-label={studioT('Thinking: {value0} ({value1})', { value0: summary, value1: state.source })}>
      <ThinkingLevelRamp
        options={options}
        value={state.effective.level}
        label={studioT('Thinking')}
        unsetLabel={`${UNSET_THINKING_LEVEL_LABEL} (${state.source})`}
        onChange={setLevel}
        reset={state.resettable ? { label: studioT('Use default'), onClick: resetLevel } : undefined}
      />
    </div>
  );
}

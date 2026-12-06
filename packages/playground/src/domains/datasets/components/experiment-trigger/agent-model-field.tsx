import { Badge } from '@mastra/playground-ui/components/Badge';
import { Fieldset, FieldsetLegend } from '@mastra/playground-ui/components/Field';
import { IconLock } from '@mastra/playground-ui/icons/central/IconLock';

import { t as studioT, useLocale } from '@mastra/playground-ui/lib/i18n';
import type { AgentModel } from './experiment-trigger-options';
import { useBuilderModelPolicy } from '@/domains/agent-builder';
import { ModelField } from '@/domains/llm';

export interface AgentModelFieldProps {
  value: AgentModel;
  /** The agent's own model, marked "Default" in the list. */
  agentModel?: AgentModel;
  canReset: boolean;
  onValueChange: (value: AgentModel) => void;
  onReset: () => void;
}

/**
 * The model the agent runs on, starting from its own. Another pick applies to this experiment only, using the
 * same model picker as the composer.
 */
export function AgentModelField({ value, agentModel, canReset, onValueChange, onReset }: AgentModelFieldProps) {
  useLocale();
  const policy = useBuilderModelPolicy();

  if (policy.active && policy.pickerVisible === false) {
    return (
      <Fieldset className="gap-2">
        <FieldsetLegend>{studioT('Model')}</FieldsetLegend>
        <div>
          <Badge icon={<IconLock />}>{studioT('Locked by admin')}</Badge>
        </div>
      </Fieldset>
    );
  }

  return (
    <Fieldset className="min-w-0 gap-2">
      <FieldsetLegend>{studioT('Model')}</FieldsetLegend>
      <ModelField
        value={{ provider: value.provider, model: value.modelId }}
        defaultModel={agentModel && { provider: agentModel.provider, model: agentModel.modelId }}
        onValueChange={({ provider, model }) => onValueChange({ provider, modelId: model })}
        reset={
          canReset
            ? {
                get label() {
                  return studioT("Use the agent's model");
                },
                onClick: onReset,
              }
            : undefined
        }
        triggerClassName="w-60"
        // The field sits in the dialog's right column: the list opens toward the dialog, not past its edge.
        align="end"
      />
    </Fieldset>
  );
}

import { PromptBlockVariableField } from './prompt-block-variable-field';
import { useJSONSchemaForm } from '@/ds/components/JSONSchemaForm';
import { SettingsContainer } from '@/ds/new/settings';
import { t as studioT } from '@/lib/i18n';

/** One inset row per variable; nothing until the first one is added. Render inside `JSONSchemaForm.Root`. */
export function PromptBlockVariableList() {
  const { fields } = useJSONSchemaForm();
  if (fields.length === 0) return null;
  return (
    <SettingsContainer aria-label={studioT('Variables')}>
      {/* Each variable is a row of the card, so the card spaces them and draws the hairlines between them. */}
      {fields.map(field => (
        <PromptBlockVariableField key={field.id} field={field} parentPath={[]} depth={0} />
      ))}
    </SettingsContainer>
  );
}

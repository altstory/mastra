import { useId } from 'react';
import { Field, FieldLabel } from '@/ds/components/Field';
import { Input } from '@/ds/components/Input';
import { MarkdownEditor } from '@/ds/components/MarkdownEditor';
import { MarkdownRenderer } from '@/ds/components/MarkdownRenderer';
import { Txt } from '@/ds/components/Txt';
import { t as studioT, useLocale } from '@/lib/i18n';

export interface SkillSimpleFormProps {
  name: string;
  onNameChange: (name: string) => void;
  description: string;
  onDescriptionChange: (description: string) => void;
  instructions: string;
  onInstructionsChange: (instructions: string) => void;
  readOnly?: boolean;
  /** Locks only the name, for skills whose name is their identity. */
  nameReadOnly?: boolean;
  /** The skill's own file paths, such as `examples/table.md`: typing `@` in the instructions suggests them. */
  files?: readonly string[];
}

/** A value the user can't change: plain text, so it never looks like a field to fill in. */
function LockedValue({ label, value }: { label: string; value: string }) {
  useLocale();
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={labelId} className="grid min-w-0 gap-2">
      <Txt as="span" id={labelId} variant="label" tone="muted">
        {label}
      </Txt>
      <Txt as="p" variant="body" tone={value ? 'ink' : 'muted'} className="break-words">
        {value || studioT('None')}
      </Txt>
    </div>
  );
}

export function SkillSimpleForm({
  name,
  onNameChange,
  description,
  onDescriptionChange,
  instructions,
  onInstructionsChange,
  readOnly,
  nameReadOnly,
  files,
}: SkillSimpleFormProps) {
  useLocale();
  return (
    <div className="flex h-full flex-col gap-4">
      {readOnly || nameReadOnly ? (
        <LockedValue label={studioT('Name')} value={name} />
      ) : (
        <Field>
          <FieldLabel>{studioT('Name')}</FieldLabel>
          <Input value={name} onChange={e => onNameChange(e.target.value)} placeholder={studioT('Skill name')} />
        </Field>
      )}

      {readOnly ? (
        <LockedValue label={studioT('Description')} value={description} />
      ) : (
        <Field>
          <FieldLabel>{studioT('Description')}</FieldLabel>
          <Input
            value={description}
            onChange={e => onDescriptionChange(e.target.value)}
            placeholder={studioT('Brief description of the skill')}
          />
        </Field>
      )}

      <Field className="flex min-h-0 flex-1 flex-col gap-1.5">
        <FieldLabel>{studioT('Instructions')}</FieldLabel>

        {readOnly ? (
          <div className="min-h-0 flex-1 overflow-y-auto rounded-lg bg-nested p-4">
            {instructions ? (
              <MarkdownRenderer>{instructions}</MarkdownRenderer>
            ) : (
              <Txt variant="caption" tone="muted" className="italic">
                {studioT('No instructions provided.')}
              </Txt>
            )}
          </div>
        ) : (
          <MarkdownEditor
            value={instructions}
            onChange={onInstructionsChange}
            placeholder="Write the instructions agents follow"
            files={files}
          />
        )}
      </Field>
    </div>
  );
}

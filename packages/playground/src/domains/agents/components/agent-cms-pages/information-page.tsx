import { Field, FieldError, FieldLabel } from '@mastra/playground-ui/components/Field';
import { Input } from '@mastra/playground-ui/components/Input';
import { ScrollArea } from '@mastra/playground-ui/components/ScrollArea';
import { SectionRoot, SubSectionRoot } from '@mastra/playground-ui/components/Section';
import { Textarea } from '@mastra/playground-ui/components/Textarea';

import { t as studioT, useLocale } from '@mastra/playground-ui/lib/i18n';
import { useWatch } from 'react-hook-form';

import { useAgentEditFormContext } from '../../context/agent-edit-form-context';
import { SectionHeader } from '@/domains/cms';
import { SubSectionHeader } from '@/domains/cms/components/section/section-header';
import { ModelField } from '@/domains/llm';

export function InformationPage() {
  useLocale();
  const { form, readOnly } = useAgentEditFormContext();
  const {
    register,
    control,
    formState: { errors },
  } = form;
  const provider = useWatch({ control, name: 'model.provider' });
  const model = useWatch({ control, name: 'model.name' });

  return (
    <ScrollArea className="h-full">
      <SectionRoot>
        <SectionHeader
          title={studioT('Identity')}
          subtitle={studioT("Define your agent's name, description, and model.")}
        />

        <Field invalid={Boolean(errors.name)} disabled={readOnly}>
          <FieldLabel required>{studioT('Name')}</FieldLabel>
          <Input placeholder={studioT('My Agent')} required {...register('name')} />
          <FieldError>{errors.name?.message}</FieldError>
        </Field>

        <Field invalid={Boolean(errors.description)} disabled={readOnly} className="mb-8">
          <FieldLabel>{studioT('Description')}</FieldLabel>
          <Textarea placeholder={studioT('Describe what this agent does')} {...register('description')} />
          <FieldError>{errors.description?.message}</FieldError>
        </Field>

        <div className="border-t border-border pt-8">
          <SubSectionRoot>
            <SubSectionHeader title={studioT('Model Configuration')} />
            <Field invalid={Boolean(errors.model?.provider?.message || errors.model?.name?.message)}>
              <FieldLabel required>{studioT('Model')}</FieldLabel>
              <ModelField
                readOnly={readOnly}
                value={{ provider: provider ?? '', model: model ?? '' }}
                onValueChange={next => {
                  form.setValue('model.provider', next.provider, { shouldDirty: true, shouldValidate: true });
                  form.setValue('model.name', next.model, { shouldDirty: true, shouldValidate: true });
                }}
              />
              <FieldError>{errors.model?.provider?.message ?? errors.model?.name?.message}</FieldError>
            </Field>
          </SubSectionRoot>
        </div>
      </SectionRoot>
    </ScrollArea>
  );
}

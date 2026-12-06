import { t as studioT } from '@/lib/i18n';
('use client');

import { useForm } from 'react-hook-form';
import { createNameSuffix } from '../utils/default-names';
import { DialogAction, DialogBody, DialogCancel, DialogFooter } from '@/ds/components/Dialog';
import { Field, FieldLabel } from '@/ds/components/Field';
import { Form } from '@/ds/components/Form';
import { Input } from '@/ds/components/Input';
import { toast } from '@/utils/toast';

export interface CreateDatasetFormValues {
  name: string;
}

export function CreateDatasetDialogForm({ onSubmit }: { onSubmit: (name: string) => Promise<unknown> }) {
  const { register, handleSubmit, watch } = useForm<CreateDatasetFormValues>({
    defaultValues: { name: `Dataset ${createNameSuffix()}` },
  });
  const name = watch('name');

  const submit = handleSubmit(async values => {
    if (!values.name.trim()) {
      toast.error(studioT('Dataset name is required'));
      return;
    }
    await onSubmit(values.name.trim());
  });

  return (
    <Form onSubmit={submit} className="min-h-0 flex-1">
      <DialogBody>
        <Field>
          <FieldLabel required>{studioT('Name')}</FieldLabel>
          <Input required {...register('name')} placeholder={studioT('Enter dataset name')} autoFocus />
        </Field>
      </DialogBody>
      <DialogFooter>
        <DialogCancel>{studioT('Cancel')}</DialogCancel>
        <DialogAction type="submit" disabled={!name.trim()}>
          {studioT('Create dataset')}
        </DialogAction>
      </DialogFooter>
    </Form>
  );
}

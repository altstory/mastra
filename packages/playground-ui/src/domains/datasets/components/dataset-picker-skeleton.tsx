'use client';

import { Field, FieldLabel } from '@/ds/components/Field';
import { Select, SelectTrigger, SelectValue } from '@/ds/components/Select';
import { t as studioT } from '@/lib/i18n';

/** The dataset field while the host loads the datasets. */
export function DatasetPickerSkeleton() {
  return (
    <Field>
      <FieldLabel required>{studioT('Dataset')}</FieldLabel>
      <Select value={null} disabled>
        <SelectTrigger>
          <SelectValue placeholder={studioT('Loading datasets...')} />
        </SelectTrigger>
      </Select>
    </Field>
  );
}

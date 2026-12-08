import type { ParsedField } from '@autoform/core';
import type { AutoFormFieldProps } from '@autoform/react';
import { CustomAutoFormField } from './custom-auto-form-field';
import { Txt } from '@/ds/components/Txt';
import { t as studioT, useLocale } from '@/lib/i18n';

export const UnionField: React.FC<AutoFormFieldProps> = ({ field, inputProps }) => {
  useLocale();
  const path = inputProps.name?.split('.') ?? [];
  return field.schema?.map((schema: ParsedField, index: number) => {
    return (
      <div key={schema.key}>
        <CustomAutoFormField key={path.join('.')} field={schema} path={path} />
        {index < (field.schema?.length ?? 0) - 1 && (
          <Txt variant="meta" align="center">
            {studioT('OR')}
          </Txt>
        )}
      </div>
    );
  });
};

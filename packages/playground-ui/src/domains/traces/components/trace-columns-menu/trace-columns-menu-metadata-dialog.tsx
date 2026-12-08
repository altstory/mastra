import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { addTraceMetadataColumn } from '../../trace-list-columns';
import { useTraceColumnsMenu } from './trace-columns-menu-context';
import { Combobox } from '@/ds/components/Combobox';
import {
  Dialog,
  DialogAction,
  DialogBody,
  DialogCancel,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/ds/components/Dialog';
import { Field, FieldError, FieldLabel } from '@/ds/components/Field';
import { Form } from '@/ds/components/Form';
import { t as studioT } from '@/lib/i18n';

export type TraceColumnsMenuMetadataDialogProps = {
  /**
   * Top-level metadata keys observed on traces in the list's window, offered as options. Keep it stable:
   * the options' combobox loops on a new array every render.
   */
  keys: readonly string[];
};

/** "Add metadata column": pick an observed key, or type one. Pass it as `TraceColumnsMenu`'s `dialog`. */
export function TraceColumnsMenuMetadataDialog({ keys }: TraceColumnsMenuMetadataDialogProps) {
  const { value, onChange, isMetadataDialogOpen, setMetadataDialogOpen } = useTraceColumnsMenu();
  const [metadataKey, setMetadataKey] = useState('');
  const [metadataError, setMetadataError] = useState<string>();

  // Memoized for correctness: the combobox loops when handed a new options array every render.
  const options = useMemo(() => {
    const offered = keys.filter(key => !value.metadataKeys.includes(key));
    if (metadataKey && !offered.includes(metadataKey)) offered.push(metadataKey);
    return offered.map(key => ({ label: key, value: key }));
  }, [keys, value.metadataKeys, metadataKey]);

  // Dismissing the dialog forgets what was picked and what was wrong with it.
  const changeOpen = (open: boolean) => {
    setMetadataDialogOpen(open);
    if (open) return;
    setMetadataKey('');
    setMetadataError(undefined);
  };

  const addColumn = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const key = metadataKey.trim();
    if (!key) {
      setMetadataError('Enter a metadata key.');
      return;
    }
    if (value.metadataKeys.includes(key)) {
      setMetadataError('That metadata column is already visible.');
      return;
    }
    onChange(addTraceMetadataColumn(value, key));
    changeOpen(false);
  };

  return (
    <Dialog open={isMetadataDialogOpen} onOpenChange={changeOpen}>
      <DialogContent>
        <Form onSubmit={addColumn}>
          <DialogHeader>
            <DialogTitle>{studioT('Add metadata column')}</DialogTitle>
            <DialogDescription>
              {studioT(
                'Pick a top-level trace metadata key observed in the current time range, or type one. Only the key is saved, never its values.',
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <Field invalid={Boolean(metadataError)}>
              <FieldLabel>{studioT('Metadata key')}</FieldLabel>
              <Combobox
                options={options}
                value={metadataKey}
                onValueChange={key => {
                  setMetadataKey(key);
                  setMetadataError(undefined);
                }}
                allowCustomValue
                placeholder={studioT('Select a metadata key')}
                searchPlaceholder={studioT('Search metadata keys')}
                emptyText={studioT('No metadata keys observed. Type one to add it.')}
              />
              <FieldError>{metadataError}</FieldError>
            </Field>
          </DialogBody>
          <DialogFooter>
            <DialogCancel>{studioT('Cancel')}</DialogCancel>
            <DialogAction type="submit">{studioT('Add column')}</DialogAction>
          </DialogFooter>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

import { CsvImportStepFrame } from './csv-import-step-frame';
import { DialogAction } from '@/ds/components/Dialog';
import { Txt } from '@/ds/components/Txt';
import { t as studioT } from '@/lib/i18n';

import { pluralize } from '@/lib/string';

export interface CsvImportCompleteProps {
  imported: number;
  onDone: () => void;
}

/** Step 5: how many items made it. */
export function CsvImportComplete({ imported, onDone }: CsvImportCompleteProps) {
  return (
    <CsvImportStepFrame
      title={studioT('Import Complete')}
      footer={<DialogAction onConfirm={onDone}>{studioT('Done')}</DialogAction>}
    >
      <div className="flex flex-col items-center gap-4 py-6">
        <Txt as="p" variant="display">
          ✓
        </Txt>
        <div className="text-center">
          <Txt as="p" variant="heading" tone="faint">
            {studioT('Import Complete')}
          </Txt>
          <Txt as="p" variant="body" tone="muted" className="mt-1">
            {pluralize(imported, 'item')}
            {studioT('imported')}
          </Txt>
        </div>
      </div>
    </CsvImportStepFrame>
  );
}

import { toggleTraceColumn } from '../../trace-list-columns';
import type { TraceOptionalColumn } from '../../trace-list-columns';
import { COLUMN_LABELS } from './column-labels';
import { useTraceColumnsMenu } from './trace-columns-menu-context';
import { DropdownMenu } from '@/ds/components/DropdownMenu';
import { t as studioT } from '@/lib/i18n';

/** The list's standard columns, each ticked while it shows. */
export function TraceColumnsMenuStandard({ columns }: { columns: readonly TraceOptionalColumn[] }) {
  const { value, onChange } = useTraceColumnsMenu();
  return (
    <>
      <DropdownMenu.Label>{studioT('Standard columns')}</DropdownMenu.Label>
      {columns.map(column => (
        <DropdownMenu.CheckboxItem
          key={column}
          checked={value.visibleColumns.includes(column)}
          onCheckedChange={() => onChange(toggleTraceColumn(value, column))}
        >
          {COLUMN_LABELS[column]}
        </DropdownMenu.CheckboxItem>
      ))}
    </>
  );
}

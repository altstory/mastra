import { t as studioT } from '@/lib/i18n';
import { Txt } from '@/ds/components/Txt';

export function AllRowsValidNotice({ totalRows }: { totalRows: number }) {
  return (
    <div className="rounded-md border border-success-edge bg-success-subtle p-3">
      <div className="flex items-center gap-2 text-success-subtle-foreground">
        <Txt as="span" variant="heading">
          ✓
        </Txt>
        <Txt as="span" variant="label" className="block">
          {studioT('All')}
          {totalRows}
          {studioT('row')}
          {totalRows === 1 ? studioT('is') : studioT('s are')}
          {studioT('valid')}
        </Txt>
      </div>
    </div>
  );
}

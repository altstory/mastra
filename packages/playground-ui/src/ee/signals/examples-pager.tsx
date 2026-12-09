import { TablePagination } from '@/ds/components/Table/table-pagination';
import { t as studioT, useLocale } from '@/lib/i18n';

export const EXAMPLES_PAGE_SIZE = 5;

/** The standard pager over a detail panel's examples, which page by offset; the page count derives from the trace count. */
export function ExamplesPager({
  traceCount,
  offset,
  onOffsetChange,
}: {
  traceCount: number;
  offset: number;
  onOffsetChange: (offset: number) => void;
}) {
  useLocale();
  const pageCount = Math.ceil(traceCount / EXAMPLES_PAGE_SIZE);

  return (
    <TablePagination
      aria-label={studioT('Example pages')}
      numbers={false}
      align="start"
      className="mt-3"
      page={Math.floor(offset / EXAMPLES_PAGE_SIZE)}
      pageCount={pageCount}
      onPageChange={page => onOffsetChange(page * EXAMPLES_PAGE_SIZE)}
    />
  );
}

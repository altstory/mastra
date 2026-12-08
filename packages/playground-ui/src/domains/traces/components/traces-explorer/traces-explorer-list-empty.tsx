import { TracesListEmpty } from '../traces-list/traces-list-empty';
import { useTracesFilters } from './traces-explorer-context';
import { t as studioT } from '@/lib/i18n';

/** Says no trace is listed, naming the filters when they narrow the list. */
export function TracesExplorerListEmpty() {
  const { filtersApplied } = useTracesFilters();
  return (
    <TracesListEmpty
      message={filtersApplied ? studioT('No traces found for applied filters') : studioT('No traces found yet')}
    />
  );
}

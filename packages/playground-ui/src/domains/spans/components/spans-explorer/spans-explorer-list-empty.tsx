import { TracesListEmpty } from '../../../traces/components/traces-list/traces-list-empty';
import { useSpansExplorer } from './spans-explorer-context';
import { t as studioT } from '@/lib/i18n';

/** Says no span is listed, naming the filters when they narrow the list. */
export function SpansExplorerListEmpty() {
  const { filters } = useSpansExplorer();
  return (
    <TracesListEmpty
      message={filters.filtersApplied ? studioT('No spans found for applied filters') : studioT('No spans found yet')}
    />
  );
}

import { useThreadsExplorer } from './threads-explorer-context';
import { TracesListEmpty } from '@/domains/traces/components/traces-list/traces-list-empty';
import { t as studioT } from '@/lib/i18n';

/** Says no thread is listed, naming the filters when they narrow the list. */
export function ThreadsExplorerListEmpty() {
  const { filters } = useThreadsExplorer();
  return (
    <TracesListEmpty
      message={
        filters.filtersApplied ? studioT('No threads found for applied filters') : studioT('No threads found yet')
      }
    />
  );
}

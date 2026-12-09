import { useWorkflowsList } from './workflows-list-context';
import { DataList } from '@/ds/components/DataList';
import { t as studioT, useLocale } from '@/lib/i18n';

/** Says the search matched no workflow. It shows only while a search leaves the list empty. */
export function WorkflowsListNoMatch() {
  useLocale();
  const { rows, isSearching } = useWorkflowsList();

  if (!isSearching || rows.length > 0) return null;
  return <DataList.NoMatch message={studioT('No Workflows match your search')} />;
}

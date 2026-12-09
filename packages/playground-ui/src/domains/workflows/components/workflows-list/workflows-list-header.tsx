import { WorkflowsListSortHeader } from './workflows-list-sort-header';
import { DataList } from '@/ds/components/DataList';
import { t as studioT, useLocale } from '@/lib/i18n';

/** The column headers. Name, Running, Pending input and Number of steps sort when the host passes `onSortChange`. */
export function WorkflowsListHeader() {
  useLocale();
  return (
    <DataList.Top>
      <DataList.TopCell>
        <span className="sr-only">{studioT('Expand')}</span>
      </DataList.TopCell>
      <WorkflowsListSortHeader sortKey="name">{studioT('Name')}</WorkflowsListSortHeader>
      <DataList.TopCell>{studioT('Description')}</DataList.TopCell>
      <WorkflowsListSortHeader sortKey="running" align="center">
        {studioT('Running')}
      </WorkflowsListSortHeader>
      <WorkflowsListSortHeader sortKey="suspended" align="center">
        {studioT('Pending input')}
      </WorkflowsListSortHeader>
      <WorkflowsListSortHeader sortKey="steps" align="center">
        {studioT('Number of steps')}
      </WorkflowsListSortHeader>
    </DataList.Top>
  );
}

import { t as studioT } from '@/lib/i18n';
import { SortableHeaderCell } from './sortable-header-cell';
import { DataList } from '@/ds/components/DataList';

/** The column headers. Name and Last Updated sort the list when the host passes `onSortChange`. */
export function DatasetsListHeader() {
  return (
    <DataList.Top>
      <SortableHeaderCell sortKey="name">{studioT('Name')}</SortableHeaderCell>
      <DataList.TopCell>{studioT('Tags')}</DataList.TopCell>
      <DataList.TopCell>{studioT('Version')}</DataList.TopCell>
      <SortableHeaderCell sortKey="updatedAt">{studioT('Last Updated')}</SortableHeaderCell>
      <DataList.TopCell>{studioT('Experiments')}</DataList.TopCell>
    </DataList.Top>
  );
}

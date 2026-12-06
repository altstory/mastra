import { t as studioT } from '@/lib/i18n';
import { DataList } from '@/ds/components/DataList';

/** Under the header when a search matches no item. */
export function DatasetItemsNoMatch() {
  return <DataList.NoMatch message={studioT('No items match your search')} />;
}

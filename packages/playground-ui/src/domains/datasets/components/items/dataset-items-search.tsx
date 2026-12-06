import { t as studioT } from '@/lib/i18n';
import { SearchInput, listSearchProps } from '@/ds/components/SearchInput';

export interface DatasetItemsSearchProps {
  /** The text typed so far; the host debounces it into its items request. */
  value: string;
  onChange: (query: string) => void;
}

/** Searches the items. */
export function DatasetItemsSearch({ value, onChange }: DatasetItemsSearchProps) {
  return (
    <div className="max-w-120 flex-1">
      <SearchInput
        {...listSearchProps}
        label={studioT('Search items')}
        placeholder={studioT('Search items')}
        value={value}
        onValueChange={onChange}
      />
    </div>
  );
}

import { LoadRetryNotice } from './load-retry-notice';
import { t as studioT } from '@/lib/i18n';

export interface DatasetPickerIncompleteProps {
  /** Asks for the datasets again (e.g. the list's `refetch`). */
  onRetry: () => void;
}

/**
 * Under the dataset picker when only some of the datasets loaded: the listed ones stay pickable, and it offers
 * to load the others again.
 */
export function DatasetPickerIncomplete({ onRetry }: DatasetPickerIncompleteProps) {
  return <LoadRetryNotice message={studioT('Some datasets could not be loaded.')} onRetry={onRetry} />;
}

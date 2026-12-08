import { TracesListLoadMoreError } from '../../../traces/components/traces-list/traces-list-load-more-error';
import { t as studioT } from '@/lib/i18n';

/** Under the rows when the next page failed: the loaded spans stay, and "Try again" asks for the page again. */
export function SpansExplorerLoadMoreError({ onRetry }: { onRetry: () => void }) {
  return <TracesListLoadMoreError label={studioT('Could not load more spans.')} onRetry={onRetry} />;
}

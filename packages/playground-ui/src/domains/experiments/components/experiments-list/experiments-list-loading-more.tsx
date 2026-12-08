import { TracesListLoadingMore } from '@/domains/traces/components/traces-list/traces-list-loading-more';
import { t as studioT } from '@/lib/i18n';

/** Under the rows while the host loads the next page. */
export function ExperimentsListLoadingMore() {
  return <TracesListLoadingMore label={studioT('Loading more experiments')} />;
}

import { TracesListLoadMoreError } from '@/domains/traces/components/traces-list/traces-list-load-more-error';
import { t as studioT } from '@/lib/i18n';

export interface ExperimentResultsListErrorProps {
  /** Loads the results again (e.g. the results query's `refetch`). */
  onRetry: () => void;
}

/**
 * In the list's place when the host could not load its first page, so a failed load never reads as a run without
 * results. When a later page fails, keep the loaded rows instead.
 */
export function ExperimentResultsListError({ onRetry }: ExperimentResultsListErrorProps) {
  return <TracesListLoadMoreError label={studioT('Could not load the results.')} onRetry={onRetry} />;
}

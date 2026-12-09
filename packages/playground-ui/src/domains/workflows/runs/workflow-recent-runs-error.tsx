import { WorkflowRecentRunsMessage } from './workflow-recent-runs-message';
import { t as studioT, useLocale } from '@/lib/i18n';

export function WorkflowRecentRunsError() {
  useLocale();
  return <WorkflowRecentRunsMessage>{studioT('Unable to load workflow runs.')}</WorkflowRecentRunsMessage>;
}

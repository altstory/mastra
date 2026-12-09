import { WorkflowRecentRunsMessage } from './workflow-recent-runs-message';
import { t as studioT, useLocale } from '@/lib/i18n';

export function WorkflowRecentRunsEmpty() {
  useLocale();
  return (
    <WorkflowRecentRunsMessage>
      {studioT('Your run history will appear here once you run the workflow')}
    </WorkflowRecentRunsMessage>
  );
}

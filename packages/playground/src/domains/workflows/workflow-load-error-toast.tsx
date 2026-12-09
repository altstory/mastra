import { t as studioT, useLocale } from '@mastra/playground-ui/lib/i18n';
import { toast } from '@mastra/playground-ui/utils/toast';
import { useEffect } from 'react';

/** Says the workflow failed to load when the page shows without it. Renders nothing. */
export function WorkflowLoadErrorToast({ error }: { error: Error }) {
  useLocale();
  useEffect(() => {
    toast.error(studioT('Error loading workflow: {value0}', { value0: error.message }));
  }, [error]);

  return null;
}

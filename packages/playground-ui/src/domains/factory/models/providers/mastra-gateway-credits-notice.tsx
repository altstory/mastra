import type { MastraGatewayCredits } from '@mastra/client-js';
import { ASK_ADMIN_FOR_CREDITS } from '../../session/thread/chat/services/mastra-gateway-credits';
import { Notice } from '@/ds/components/Notice';

import { t as studioT } from '@/lib/i18n';

/**
 * Warns when Mastra Gateway has no credits left. Credits are bought on Mastra in a new tab, so the host reads the
 * balance again when the user comes back (`useMastraGatewayCreditsQuery` does).
 */
export function MastraGatewayCreditsNotice({ credits }: { credits: MastraGatewayCredits }) {
  if (credits.unlimited || credits.remaining !== 0) return null;
  return (
    <Notice
      variant="warning"
      title={studioT('No gateway credits left')}
      actionPlacement={credits.canAddCredits ? 'end' : 'below'}
      action={
        credits.canAddCredits && (
          <Notice.Button render={<a href={credits.addCreditsUrl} target="_blank" rel="noreferrer" />}>
            {studioT('Add credits')}
          </Notice.Button>
        )
      }
    >
      {!credits.canAddCredits && ASK_ADMIN_FOR_CREDITS}
    </Notice>
  );
}

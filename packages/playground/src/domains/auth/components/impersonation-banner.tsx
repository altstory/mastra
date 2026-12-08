import { Notice } from '@mastra/playground-ui/components/Notice';
import { IconEyeOpen } from '@mastra/playground-ui/icons/central/IconEyeOpen';
import { t as studioT, useLocale } from '@mastra/playground-ui/lib/i18n';
import { Trans } from '@mastra/playground-ui/lib/i18n/trans';

import { useRoleImpersonation } from '../hooks/use-role-impersonation';

/**
 * Banner shown when an admin is previewing the Studio as another role.
 * This is a UI-only preview — server calls still use real admin permissions.
 */
export function ImpersonationBanner() {
  useLocale();
  const { isImpersonating, impersonatedRole, stopImpersonation } = useRoleImpersonation();

  if (!isImpersonating || !impersonatedRole) return null;

  return (
    <Notice
      variant="info"
      icon={<IconEyeOpen />}
      className="mx-3 mb-2"
      action={<Notice.Button onClick={stopImpersonation}>{studioT('Exit role preview')}</Notice.Button>}
    >
      <Notice.Message>
        <Trans
          id="Previewing {part0} experience"
          values={{ part0: <span className="font-medium capitalize">{impersonatedRole.name}</span> }}
        />
      </Notice.Message>
    </Notice>
  );
}

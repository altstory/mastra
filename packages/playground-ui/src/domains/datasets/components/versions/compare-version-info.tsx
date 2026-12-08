import { versionInfoConfig } from './version-info-config';
import type { VersionInfoVariant } from './version-info-config';
import { Badge } from '@/ds/components/Badge';
import { Txt } from '@/ds/components/Txt';
import { t as studioT } from '@/lib/i18n';

export function CompareVersionInfo({ variant, version }: { variant?: VersionInfoVariant; version?: number }) {
  if (!variant) {
    return (
      <Txt as="span" tone="muted">
        {studioT('v.')}
        {version}
      </Txt>
    );
  }
  const { badgeVariant, icon, tooltip } = versionInfoConfig[variant];
  return (
    <div className="grid grid-cols-[1fr_auto]">
      {version !== undefined && (
        <Txt as="span" tone="muted" align="end" className="mr-3 min-w-13">
          {studioT('v.')}
          {version}
        </Txt>
      )}
      <span className="inline-flex" role="img" aria-label={tooltip}>
        <Badge variant={badgeVariant} size="xs" icon={icon} />
      </span>
    </div>
  );
}

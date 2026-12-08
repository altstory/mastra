import type { ReactNode } from 'react';
import { DEFAULTS_BODY_CLASS, DEFAULTS_HEADER_CLASS, DefaultsIdentity } from './defaults-card';

import { ModelPackListSkeleton } from './model-pack-list-skeleton';
import type { ModelDefaults } from './model-routes';
import { Skeleton } from '@/ds/components/Skeleton';
import { SettingsContainer } from '@/ds/new/settings';
import { t as studioT, useLocale } from '@/lib/i18n';

const DEFAULTS: ModelDefaults[] = ['personal', 'factory'];

export function ModelRoutingSkeleton({ providers }: { providers?: ReactNode }) {
  useLocale();
  return (
    <div role="status" aria-label={studioT('Loading model defaults')} className="flex flex-col gap-3">
      {DEFAULTS.map(defaults => (
        <SettingsContainer key={defaults} aria-hidden>
          <section>
            <header className={DEFAULTS_HEADER_CLASS}>
              <DefaultsIdentity defaults={defaults} />
              <Skeleton className="ml-auto h-6 w-28" />
            </header>
            {/* pt-3 matches the card's CollapsibleContent gap="list". */}
            <div className="pt-3">
              <div className={DEFAULTS_BODY_CLASS}>
                <ModelPackListSkeleton label={studioT('Loading model packs')} />
                {providers && (
                  <>
                    <hr className="h-px border-0 bg-border" />
                    {providers}
                  </>
                )}
              </div>
            </div>
          </section>
        </SettingsContainer>
      ))}
    </div>
  );
}

import { PromptBlockEditVariablesSection } from './prompt-block-edit-variables-section';
import { Skeleton } from '@/ds/components/Skeleton';
import { t as studioT } from '@/lib/i18n';

/** The block's variables while the host loads them. */
export function PromptBlockEditVariablesSkeleton() {
  return (
    <PromptBlockEditVariablesSection>
      <div role="status" aria-label={studioT('Loading variables')}>
        <Skeleton shape="pill" className="h-control-md w-32" />
      </div>
    </PromptBlockEditVariablesSection>
  );
}

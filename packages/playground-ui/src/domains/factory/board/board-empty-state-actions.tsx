import type { IntakeSetup } from './board-column-empty-state';
import { useBoardNavigation } from './board-navigation';
import { Button, buttonVariants } from '@/ds/components/Button';

import { t as studioT } from '@/lib/i18n';

export function BoardEmptyStateActions({
  boardId,
  intakeSetup,
  onCreate,
  onClearFilters,
}: {
  boardId: string;
  intakeSetup?: IntakeSetup;
  onCreate?: () => void;
  onClearFilters?: () => void;
}) {
  const { LinkComponent: Link, intakeSettingsHref, newIntakeRuleHref } = useBoardNavigation();
  if (onClearFilters) {
    return (
      <Button size="sm" onClick={onClearFilters}>
        {studioT('Clear filters')}
      </Button>
    );
  }

  return (
    <>
      {onCreate && (
        <Button size="sm" onClick={onCreate}>
          {studioT('Create card')}
        </Button>
      )}
      {intakeSetup === 'source' && (
        <Link href={intakeSettingsHref()} className={buttonVariants({ size: 'sm' })}>
          {studioT('Connect issue source')}
        </Link>
      )}
      {intakeSetup === 'route' && (
        <Link href={newIntakeRuleHref(boardId)} className={buttonVariants({ size: 'sm' })}>
          {studioT('Add intake rule')}
        </Link>
      )}
    </>
  );
}

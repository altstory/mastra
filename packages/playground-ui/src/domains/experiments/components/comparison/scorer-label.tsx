import { t as studioT } from '@/lib/i18n';
('use client');

import { useLinkComponent } from '@/lib/framework';

/** Scorer key: links out to the scorer page. */
export function ScorerLabel({ scorerId }: { scorerId: string }) {
  const { Link, paths } = useLinkComponent();
  return (
    <Link
      href={paths.scorerLink(scorerId)}
      aria-label={studioT('Open {value0}', { value0: scorerId })}
      className="min-w-0 truncate hover:text-foreground hover:underline"
    >
      {scorerId}
    </Link>
  );
}

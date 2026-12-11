'use client';

import { useLinkComponent } from '@/lib/framework';
import { t as studioT } from '@/lib/i18n';

/** Scorer key: links out to the scorer page. Shows the id when the name isn't known. */
export function ScorerLabel({ scorerId, scorerName = scorerId }: { scorerId: string; scorerName?: string }) {
  const { Link, paths } = useLinkComponent();
  return (
    <Link
      href={paths.scorerLink(scorerId)}
      aria-label={studioT('Open {value0}', { value0: scorerName })}
      className="min-w-0 truncate hover:text-foreground hover:underline"
    >
      {scorerName}
    </Link>
  );
}

import { useState } from 'react';
import type { ReactNode } from 'react';
import { Button } from '@/ds/components/Button';
import { DisclosureChevron } from '@/ds/components/DisclosureChevron';
import { t as studioT } from '@/lib/i18n';

const SHOWN_ROWS = 4;

export function CappedRows<T>({ items, render }: { items: readonly T[]; render: (item: T) => ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  // One row over the cap shows outright: a button to reveal a single row would take that row's space.
  const capped = items.length > SHOWN_ROWS + 1;
  const shown = capped && !expanded ? items.slice(0, SHOWN_ROWS) : items;
  return (
    <>
      {shown.map(render)}
      {capped ? (
        <Button
          variant="ghost"
          size="sm"
          align="start"
          className="w-full"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <DisclosureChevron />
          {expanded ? studioT('Show less') : studioT('Show {value0} more', { value0: items.length - SHOWN_ROWS })}
        </Button>
      ) : null}
    </>
  );
}

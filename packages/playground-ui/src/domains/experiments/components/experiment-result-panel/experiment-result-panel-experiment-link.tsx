import { t as studioT } from '@/lib/i18n';
('use client');

import { Button } from '@/ds/components/Button';
import { IconLab } from '@/ds/icons/central/IconLab';
import { useLinkComponent } from '@/lib/framework';

/** Links to the experiment that produced the result. */
export function ExperimentResultPanelExperimentLink({ href }: { href: string }) {
  const { Link } = useLinkComponent();
  return (
    <Button
      size="icon-sm"
      variant="ghost"
      render={<Link href={href} />}
      tooltip={studioT('See experiment')}
      aria-label={studioT('See experiment')}
    >
      <IconLab />
    </Button>
  );
}

import { GitFork } from 'lucide-react';
import { Button } from '@/ds/components/Button';
import { t as studioT } from '@/lib/i18n';

export const BranchFromMessageAction = ({ onBranch, disabled }: { onBranch: () => void; disabled?: boolean }) => (
  <Button
    variant="ghost"
    size="icon-sm"
    tooltip={studioT('Branch from here')}
    aria-label={studioT('Branch from here')}
    onClick={onBranch}
    disabled={disabled}
  >
    <GitFork />
  </Button>
);

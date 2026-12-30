import { t as studioT } from '@/lib/i18n';
import type { WorkspaceChangeStatus } from '@mastra/client-js';
import type { LucideIcon } from 'lucide-react';

import { IconArrowRightSquare } from '@/ds/icons/central/IconArrowRightSquare';
import { IconChanges } from '@/ds/icons/central/IconChanges';
import { IconExclamationTriangle } from '@/ds/icons/central/IconExclamationTriangle';
import { IconSquareMinus } from '@/ds/icons/central/IconSquareMinus';
import { IconSquarePlus } from '@/ds/icons/central/IconSquarePlus';

export const CHANGE_STATUSES: Record<WorkspaceChangeStatus, { Icon: LucideIcon; label: string; className: string }> = {
  modified: {
    Icon: IconChanges,
    get label() {
      return studioT('Modified');
    },
    className: 'text-warning-indicator',
  },
  added: {
    Icon: IconSquarePlus,
    get label() {
      return studioT('Added');
    },
    className: 'text-success-indicator',
  },
  untracked: {
    Icon: IconSquarePlus,
    get label() {
      return studioT('Untracked');
    },
    className: 'text-success-indicator',
  },
  copied: {
    Icon: IconSquarePlus,
    get label() {
      return studioT('Copied');
    },
    className: 'text-success-indicator',
  },
  deleted: {
    Icon: IconSquareMinus,
    get label() {
      return studioT('Deleted');
    },
    className: 'text-destructive-indicator',
  },
  renamed: {
    Icon: IconArrowRightSquare,
    get label() {
      return studioT('Renamed');
    },
    className: 'text-info-indicator',
  },
  conflicted: {
    Icon: IconExclamationTriangle,
    get label() {
      return studioT('Conflict');
    },
    className: 'text-destructive-indicator',
  },
};

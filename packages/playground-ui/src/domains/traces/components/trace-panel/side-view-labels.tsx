import type { ReactNode } from 'react';
import type { TraceSideView } from './trace-panel-context';
import { IconChatBubble7 } from '@/ds/icons/central/IconChatBubble7';
import { IconChatBubble7Plus } from '@/ds/icons/central/IconChatBubble7Plus';
import { IconChecklist } from '@/ds/icons/central/IconChecklist';
import { ScorersIcon } from '@/ds/icons/ScorersIcon';
import { t as studioT } from '@/lib/i18n';

/** Each side view's label and icon, and whether it brings its own padding. */
export const SIDE_VIEW_LABELS: Record<TraceSideView, { label: string; icon: ReactNode; flush: boolean }> = {
  messages: { label: studioT('Messages'), icon: <IconChatBubble7 />, flush: true },
  review: { label: studioT('Review'), icon: <IconChecklist />, flush: false },
  feedback: { label: studioT('Feedback'), icon: <IconChatBubble7Plus />, flush: false },
  scores: { label: studioT('Scores'), icon: <ScorersIcon />, flush: false },
};

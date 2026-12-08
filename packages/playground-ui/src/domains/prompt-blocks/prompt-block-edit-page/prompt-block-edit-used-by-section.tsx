import type { ReactNode } from 'react';
import { PromptBlockEditSection } from './prompt-block-edit-section';
import { t as studioT } from '@/lib/i18n';

/** The Used by section around the agents, their skeleton or their error. */
export function PromptBlockEditUsedBySection({ children }: { children: ReactNode }) {
  return (
    <PromptBlockEditSection title={studioT('Used by')} subtitle={studioT('Agents that reference this prompt block.')}>
      {children}
    </PromptBlockEditSection>
  );
}

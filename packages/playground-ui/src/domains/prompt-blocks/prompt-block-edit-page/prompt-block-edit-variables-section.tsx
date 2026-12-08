import type { ReactNode } from 'react';
import { PromptBlockEditSection } from './prompt-block-edit-section';
import { InlineCode } from '@/ds/components/InlineCode';
import { t as studioT } from '@/lib/i18n';

/** The Variables section around the editor or its skeleton. */
export function PromptBlockEditVariablesSection({ children }: { children: ReactNode }) {
  return (
    <PromptBlockEditSection
      title={studioT('Variables')}
      subtitle={
        <>
          {studioT('Define variables for this prompt block. Use')}{' '}
          <InlineCode size="label" tone="ink">
            {'{{variableName}}'}
          </InlineCode>{' '}
          {studioT('syntax in your content.')}
        </>
      }
    >
      {children}
    </PromptBlockEditSection>
  );
}

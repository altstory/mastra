import type { ReactNode } from 'react';
import { SectionLabel } from '../../components/section-label';
import { t as studioT } from '@/lib/i18n';

export interface ToolResumeRootProps {
  /** The tool waiting for an answer. */
  tool: string;
  children?: ReactNode;
}

/** A suspended tool call's question and answer, inside its card. */
export function ToolResumeRoot({ tool, children }: ToolResumeRootProps) {
  return (
    <section aria-label={studioT('Answer {value0}', { value0: tool })} data-testid="tool-resume" className="space-y-2">
      <SectionLabel>
        {tool} {studioT('is waiting for input')}
      </SectionLabel>
      {children}
    </section>
  );
}

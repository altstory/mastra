import type { ReactNode } from 'react';
import { useWorkspaceAddSkillContext } from './workspace-add-skill-context';
import { SkillHeader } from './workspace-add-skill-header';
import { EmptyState } from '@/ds/components/EmptyState';
import { IconPackage } from '@/ds/icons/central/IconPackage';
import { t as studioT, useLocale } from '@/lib/i18n';

/** The picked skill and the host's preview of it; asks for a skill until one is picked. */
export function PreviewPane({ preview }: { preview: ReactNode }) {
  useLocale();
  const { selectedSkill } = useWorkspaceAddSkillContext();
  if (!selectedSkill) {
    return <EmptyState variant="fill" iconSlot={<IconPackage />} titleSlot={studioT('Select a skill to preview')} />;
  }
  return (
    <>
      <SkillHeader skill={selectedSkill} />
      {preview}
    </>
  );
}

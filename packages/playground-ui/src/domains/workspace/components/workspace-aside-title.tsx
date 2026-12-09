import { Metadata } from '@/ds/components/Metadata';
import { Txt } from '@/ds/components/Txt';
import { t as studioT, useLocale } from '@/lib/i18n';

export interface WorkspaceAsideTitleProps {
  /** Total files, shown as `N Files`. Omit to show a plain `Files`. */
  fileCount?: number;
  /** Total skills, shown as `N Skills` next to the files. Omit to leave it out. */
  skillCount?: number;
}

const countLabel = (count: number, noun: 'File' | 'Skill') =>
  `${count} ${studioT(noun)}${count === 1 ? '' : studioT('English plural suffix')}`;

export function WorkspaceAsideTitle({ fileCount, skillCount }: WorkspaceAsideTitleProps) {
  useLocale();
  return (
    <Txt as="span" variant="label" tone="muted" className="block min-w-0">
      <Metadata singleLine>
        <Metadata.Item>{fileCount === undefined ? studioT('Files') : countLabel(fileCount, 'File')}</Metadata.Item>
        {skillCount === undefined ? null : <Metadata.Item>{countLabel(skillCount, 'Skill')}</Metadata.Item>}
      </Metadata>
    </Txt>
  );
}

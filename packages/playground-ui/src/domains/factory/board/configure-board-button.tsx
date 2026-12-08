import { useBoardNavigation } from './board-navigation';
import { Button } from '@/ds/components/Button';
import { IconSettingsSliderHor } from '@/ds/icons/central/IconSettingsSliderHor';
import { t as studioT } from '@/lib/i18n';

/** Opens the board's configuration: its phases and, on built-in boards, the factory's automation. */
export function ConfigureBoardButton({ boardId }: { boardId: string }) {
  const { LinkComponent: Link, boardConfigHref } = useBoardNavigation();
  return (
    <Button
      variant="default"
      size="icon-sm"
      aria-label={studioT('Configure board')}
      tooltip={studioT('Configure board')}
      render={<Link href={boardConfigHref(boardId)} />}
    >
      <IconSettingsSliderHor aria-hidden />
    </Button>
  );
}

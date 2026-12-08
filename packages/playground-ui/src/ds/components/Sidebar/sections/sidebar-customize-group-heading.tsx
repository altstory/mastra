import type { SidebarLayoutGroup } from './sidebar-layout';
import { Button } from '@/ds/components/Button';
import { Input } from '@/ds/components/Input';
import { Txt } from '@/ds/components/Txt';
import { IconChevronDownMedium } from '@/ds/icons/central/IconChevronDownMedium';
import { IconChevronTopMedium } from '@/ds/icons/central/IconChevronTopMedium';
import { IconCrossMedium } from '@/ds/icons/central/IconCrossMedium';
import { t as studioT } from '@/lib/i18n';

/** A group's name, editable for groups people added, and its controls when the sidebar can be rearranged. */
export function SidebarCustomizeGroupHeading({
  group,
  label,
  reorderable,
  isFirst,
  isLast,
  focusName,
  onRename,
  onMove,
  onRemove,
}: {
  group: SidebarLayoutGroup;
  label: string;
  reorderable: boolean;
  isFirst: boolean;
  isLast: boolean;
  /** Just added, so its name is ready to type. */
  focusName: boolean;
  onRename: (title: string) => void;
  onMove: (offset: -1 | 1) => void;
  onRemove: () => void;
}) {
  return (
    <div data-customize-group-heading className="flex min-h-8 items-center gap-2">
      {group.custom ? (
        <Input
          size="sm"
          aria-label={studioT('Group name')}
          placeholder={studioT('Untitled group')}
          defaultValue={group.title}
          autoFocus={focusName}
          onFocus={event => {
            if (focusName) event.currentTarget.select();
          }}
          onChange={event => onRename(event.target.value)}
          className="max-w-60"
        />
      ) : (
        <Txt as="h3" variant="label" tone="muted" className="flex-1">
          {label}
        </Txt>
      )}
      {reorderable ? (
        <span className="ml-auto flex shrink-0 items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={studioT('Move {value0} up', { value0: label })}
            disabled={isFirst}
            onClick={() => onMove(-1)}
          >
            <IconChevronTopMedium />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={studioT('Move {value0} down', { value0: label })}
            disabled={isLast}
            onClick={() => onMove(1)}
          >
            <IconChevronDownMedium />
          </Button>
          {group.custom ? (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={studioT('Delete {value0}', { value0: label })}
              tooltip={
                group.links.length
                  ? studioT('Delete group; its links go back to their groups')
                  : studioT('Delete group')
              }
              onClick={onRemove}
            >
              <IconCrossMedium />
            </Button>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

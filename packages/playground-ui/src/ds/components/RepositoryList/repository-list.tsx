import { useId, useState } from 'react';
import type { HTMLAttributes, ReactNode } from 'react';
import { Badge } from '@/ds/components/Badge';

import { Button, buttonVariants } from '@/ds/components/Button';
import { CommittedInput } from '@/ds/components/CommittedInput';
import { ContentBlock, ContentBlocks } from '@/ds/components/ContentBlocks';
import { DisclosureChevron } from '@/ds/components/DisclosureChevron';
import { Notice } from '@/ds/components/Notice';
import { Switch } from '@/ds/components/Switch';
import { InfoTooltip, Tooltip, TooltipContent, TooltipTrigger } from '@/ds/components/Tooltip';
import { Txt } from '@/ds/components/Txt';
import { IconBrokenChainLink3 } from '@/ds/icons/central/IconBrokenChainLink3';
import { IconDotGrid2x3 } from '@/ds/icons/central/IconDotGrid2x3';
import { GithubIcon } from '@/ds/icons/GithubIcon';
import { GitlabIcon } from '@/ds/icons/GitlabIcon';
import { TrashIcon } from '@/ds/icons/TrashIcon';
import { SettingsItem, SettingsItemIcon, SettingsRow } from '@/ds/new/settings';
import { focusRing } from '@/ds/primitives/transitions';
import { t as studioT, useLocale } from '@/lib/i18n';
import { cn } from '@/lib/utils';

export type RepositoryProvider = 'github' | 'gitlab';

export interface RepositoryListItem {
  id: string;
  /** `owner/name`; `null` when the repository is no longer reachable. */
  label: string | null;
  provider?: RepositoryProvider;
  /** Whether the repository is cloned before sessions start. */
  preClone: boolean;
  defaultBranch?: string | null;
  setupCommand?: string | null;
  teardownCommand?: string | null;
  lastBuildFailed?: boolean;
  lastBuildError?: string | null;
  /** Shown under the last build's error, e.g. a link to the build's log. */
  lastBuildErrorLink?: ReactNode;
}

export type RepositoryCommands = { setupCommand?: string | null; teardownCommand?: string | null };

export interface RepositoryListProps {
  /** In clone order. */
  repositories: RepositoryListItem[];
  disabled?: boolean;
  /** Hides the Teardown row for hosts that never retire a checkout. */
  teardown?: boolean;
  /** Receives every id in the new clone order: reachable repositories first, unavailable ones last. */
  onReorder: (ids: string[]) => void;
  onPreCloneChange: (id: string, preClone: boolean) => void;
  onCommandsChange: (id: string, commands: RepositoryCommands) => Promise<unknown>;
  onRemove: (id: string) => void;
  removingId?: string;
  removeError?: { id: string; message: string };
}

const UNAVAILABLE_LABEL = 'Unavailable repository';

/** A linked repository list: drag to set clone order, expand a row for pre-clone, branch, and setup/teardown commands. */
export function RepositoryList({
  repositories,
  disabled = false,
  teardown = true,
  onReorder,
  onPreCloneChange,
  onCommandsChange,
  onRemove,
  removingId,
  removeError,
}: RepositoryListProps) {
  useLocale();
  const live = repositories.filter(repository => repository.label !== null);
  const dead = repositories.filter(repository => repository.label === null);
  const errorFor = (id: string) => (removeError?.id === id ? removeError.message : undefined);

  return (
    <>
      {live.length > 0 && (
        <ContentBlocks
          items={live}
          onChange={next => {
            const order = (list: RepositoryListItem[]) => list.map(repository => repository.id).join('\n');
            if (disabled || order(next) === order(live)) return;
            onReorder([...next, ...dead].map(repository => repository.id));
          }}
          className="min-w-0 divide-y divide-border *:py-3 *:first:pt-0 *:last:pb-0"
        >
          {live.map((repository, index) => (
            <ContentBlock key={repository.id} draggableId={repository.id} index={index}>
              {dragHandleProps => (
                <RepositoryRow
                  repository={repository}
                  position={index + 1}
                  disabled={disabled}
                  teardown={teardown}
                  dragHandleProps={dragHandleProps}
                  onPreCloneChange={preClone => onPreCloneChange(repository.id, preClone)}
                  onCommandsChange={commands => onCommandsChange(repository.id, commands)}
                  onRemove={() => onRemove(repository.id)}
                  removing={removingId === repository.id}
                  removeError={errorFor(repository.id)}
                />
              )}
            </ContentBlock>
          ))}
        </ContentBlocks>
      )}
      {dead.map(repository => (
        <DeadRepositoryRow
          key={repository.id}
          disabled={disabled}
          onRemove={() => onRemove(repository.id)}
          removing={removingId === repository.id}
          removeError={errorFor(repository.id)}
        />
      ))}
    </>
  );
}

/** The provider's mark, sized for a settings list row. */
export function RepositoryProviderIcon({ provider, className }: { provider: RepositoryProvider; className?: string }) {
  useLocale();
  const Icon = provider === 'gitlab' ? GitlabIcon : GithubIcon;
  return <Icon aria-hidden="true" focusable="false" className={cn('size-4 shrink-0', className)} />;
}

function DeadRepositoryRow({
  disabled,
  onRemove,
  removing,
  removeError,
}: {
  disabled: boolean;
  onRemove: () => void;
  removing: boolean;
  removeError?: string;
}) {
  useLocale();
  return (
    <div role="group" aria-label={UNAVAILABLE_LABEL} className="flex flex-col gap-2">
      <SettingsItem
        media={
          <SettingsItemIcon>
            <IconBrokenChainLink3 />
          </SettingsItemIcon>
        }
        title={
          <Txt as="span" variant="caption" tone="muted">
            {UNAVAILABLE_LABEL}
          </Txt>
        }
      >
        <Button
          variant="ghost"
          size="sm"
          icon={<TrashIcon />}
          aria-label={studioT('Remove {value0}', { value0: UNAVAILABLE_LABEL })}
          disabled={disabled}
          onClick={onRemove}
          loading={removing}
        >
          {studioT('Remove')}
        </Button>
      </SettingsItem>
      {removeError && <Notice variant="destructive">{removeError}</Notice>}
    </div>
  );
}

function RepositoryRow({
  repository,
  position,
  disabled,
  teardown,
  dragHandleProps,
  onPreCloneChange,
  onCommandsChange,
  onRemove,
  removing,
  removeError,
}: {
  repository: RepositoryListItem;
  position: number;
  disabled: boolean;
  teardown: boolean;
  dragHandleProps: HTMLAttributes<HTMLElement> | null;
  onPreCloneChange: (preClone: boolean) => void;
  onCommandsChange: (commands: RepositoryCommands) => Promise<unknown>;
  onRemove: () => void;
  removing: boolean;
  removeError?: string;
}) {
  useLocale();
  const label = repository.label ?? '';
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();

  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      <SettingsItem
        media={
          <>
            {/* Native buttons block @hello-pangea/dnd drags. */}
            <Tooltip disableHoverablePopup>
              <TooltipTrigger
                render={
                  <span
                    {...dragHandleProps}
                    className={cn(
                      buttonVariants({ variant: 'ghost', size: 'icon-sm' }),
                      '-mr-2 shrink-0',
                      disabled && 'pointer-events-none',
                    )}
                    aria-label={studioT('Drag {value0}', { value0: label })}
                    aria-disabled={disabled}
                    tabIndex={disabled ? -1 : dragHandleProps?.tabIndex}
                  >
                    <IconDotGrid2x3 className="size-icon-md shrink-0" aria-hidden />
                  </span>
                }
              />
              <TooltipContent>
                {studioT('Clone order:')} {position}
                {studioT('. Drag to reorder.')}
              </TooltipContent>
            </Tooltip>
            <SettingsItemIcon>
              <RepositoryProviderIcon provider={repository.provider ?? 'github'} />
            </SettingsItemIcon>
          </>
        }
        title={
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={detailsId}
            aria-label={studioT('{value0} settings for {value1}', {
              value0: expanded ? 'Hide' : 'Show',
              value1: label,
            })}
            onClick={() => setExpanded(value => !value)}
            className={cn(
              'flex max-w-full items-center gap-1.5 rounded-sm text-left',
              !repository.preClone && 'text-muted-foreground',
              focusRing,
            )}
          >
            <span className="min-w-0 truncate" title={label}>
              {label}
            </span>
            <DisclosureChevron open={expanded} className="size-icon-md" />
          </button>
        }
        description={repository.preClone ? undefined : studioT('Skipped')}
      >
        {repository.lastBuildFailed && (
          <Badge size="sm" variant="destructive">
            {studioT('Last build failed')}
          </Badge>
        )}
        <Button
          variant="ghost"
          size="sm"
          icon={<TrashIcon />}
          aria-label={studioT('Remove {value0}', { value0: label })}
          disabled={disabled}
          onClick={onRemove}
          loading={removing}
        >
          {studioT('Remove')}
        </Button>
      </SettingsItem>
      {removeError && <Notice variant="destructive">{removeError}</Notice>}
      {expanded && (
        <div
          id={detailsId}
          className="mt-1 flex flex-col divide-y divide-border border-t border-border *:py-3 *:last:pb-0"
        >
          <SettingsRow
            label={
              <span className="inline-flex items-center gap-1">
                {studioT('Pre-clone')}{' '}
                <InfoTooltip aria-label={studioT('About pre-clone')}>
                  {studioT(
                    'Clone this repository into the sandbox before new sessions start. Turning this off keeps it linked,\n                  but skips automatic cloning.',
                  )}
                </InfoTooltip>
              </span>
            }
          >
            <Switch
              aria-label={studioT('Clone {value0} into every session', { value0: label })}
              checked={repository.preClone}
              disabled={disabled}
              onCheckedChange={onPreCloneChange}
            />
          </SettingsRow>
          <SettingsRow label={studioT('Default branch')} viewOnly>
            {repository.defaultBranch ?? studioT('Unknown')}
          </SettingsRow>
          {repository.lastBuildFailed && repository.lastBuildError && (
            <Notice variant="destructive" action={repository.lastBuildErrorLink}>
              <pre className="wrap-anywhere whitespace-pre-wrap">{repository.lastBuildError}</pre>
            </Notice>
          )}
          <SettingsRow
            label={studioT('Setup')}
            description={studioT('Runs in this checkout after it is cloned, before the agent starts.')}
          >
            <CommittedInput
              label={studioT('Setup command for {value0}', { value0: label })}
              value={repository.setupCommand ?? ''}
              placeholder={studioT('e.g. pnpm i && pnpm build')}
              disabled={disabled}
              onCommit={value => onCommandsChange({ setupCommand: value || null })}
            />
          </SettingsRow>
          {teardown && (
            <SettingsRow
              label={studioT('Teardown')}
              description={studioT('Runs when the session is retired, and again if setup fails.')}
            >
              <CommittedInput
                label={studioT('Teardown command for {value0}', { value0: label })}
                value={repository.teardownCommand ?? ''}
                placeholder={studioT('e.g. docker compose down')}
                disabled={disabled}
                onCommit={value => onCommandsChange({ teardownCommand: value || null })}
              />
            </SettingsRow>
          )}
        </div>
      )}
    </div>
  );
}

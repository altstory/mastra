import { Avatar } from '@mastra/playground-ui/components/Avatar';
import { Badge } from '@mastra/playground-ui/components/Badge';
import { Metadata } from '@mastra/playground-ui/components/Metadata';
import { Txt } from '@mastra/playground-ui/components/Txt';
import { t as studioT, useLocale } from '@mastra/playground-ui/lib/i18n';

import type { ConnectionItem, GroupedConnections } from '../types';

function authorLabel(connection: ConnectionItem): string | undefined {
  return connection.author?.name || connection.author?.email || connection.authorId;
}

/** Owner label per group; owners sharing a name also get their email (or ID) so admins can tell them apart. */
function groupOwnerLabels(groups: GroupedConnections): Map<string, string> {
  const names = new Map(groups.map(([authorKey, rows]) => [authorKey, (rows[0] && authorLabel(rows[0])) || authorKey]));
  const counts = new Map<string, number>();
  for (const name of names.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  return new Map(
    groups.map(([authorKey, rows]) => {
      const name = names.get(authorKey)!;
      if (counts.get(name)! < 2) return [authorKey, name];
      const detail = rows[0]?.author?.email && rows[0].author.email !== name ? rows[0].author.email : authorKey;
      return [authorKey, `${name} (${detail})`];
    }),
  );
}

function ConnectionRow({
  connection,
  isAdmin,
  ownerLabel,
  disconnectPending,
  onDisconnect,
}: {
  connection: ConnectionItem;
  isAdmin: boolean;
  ownerLabel?: string;
  disconnectPending: boolean;
  onDisconnect: () => void;
}) {
  useLocale();
  const author = isAdmin ? (ownerLabel ?? authorLabel(connection)) : undefined;

  return (
    <li className="flex items-center justify-between gap-4 border-b py-2">
      <div className="flex min-w-0 flex-col gap-2">
        <Txt as="p" variant="caption" font="mono" wrap="anywhere">
          {connection.connectionId}
        </Txt>
        <Metadata>
          <Metadata.Item>
            <Txt as="span" variant="caption">
              {connection.label ?? studioT('(no label)')}
            </Txt>
          </Metadata.Item>
          <Metadata.Item>
            <Badge size="xs" emphasis="subtle">
              {connection.status}
            </Badge>
          </Metadata.Item>
        </Metadata>
        {(connection.scope || author) && (
          <dl className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {connection.scope && (
              <div className="flex min-w-0 items-baseline gap-1">
                <dt>
                  <Txt as="span" variant="caption" tone="faint">
                    {studioT('Scope')}
                  </Txt>
                </dt>
                <dd className="min-w-0">
                  <Txt as="span" variant="caption" tone="muted">
                    {connection.scope}
                  </Txt>
                </dd>
              </div>
            )}
            {author && (
              <div className="flex min-w-0 items-center gap-1">
                <dt>
                  <Txt as="span" variant="caption" tone="faint">
                    {studioT('Author')}
                  </Txt>
                </dt>
                <dd className="flex min-w-0 items-center gap-1 wrap-anywhere">
                  <Avatar name={author} src={connection.author?.avatarUrl} size="inline" />
                  <Txt as="span" variant="caption" tone="muted">
                    {author}
                  </Txt>
                </dd>
              </div>
            )}
          </dl>
        )}
      </div>
      <button
        type="button"
        className="shrink-0 text-destructive-foreground underline disabled:opacity-50"
        onClick={onDisconnect}
        disabled={disconnectPending}
      >
        {studioT('Disconnect')}
      </button>
    </li>
  );
}

function ConnectionList({
  connections,
  isAdmin,
  ownerLabel,
  disconnectPending,
  onDisconnect,
}: {
  connections: ConnectionItem[];
  isAdmin: boolean;
  ownerLabel?: string;
  disconnectPending: boolean;
  onDisconnect: (connectionId: string) => void;
}) {
  return (
    <ul className="space-y-1">
      {connections.map(connection => (
        <ConnectionRow
          key={connection.connectionId}
          connection={connection}
          isAdmin={isAdmin}
          ownerLabel={ownerLabel}
          disconnectPending={disconnectPending}
          onDisconnect={() => onDisconnect(connection.connectionId)}
        />
      ))}
    </ul>
  );
}

function ConnectionGroups({
  groups,
  isAdmin,
  disconnectPending,
  onDisconnect,
}: {
  groups: GroupedConnections;
  isAdmin: boolean;
  disconnectPending: boolean;
  onDisconnect: (connectionId: string) => void;
}) {
  useLocale();
  const ownerLabels = groupOwnerLabels(groups);
  return (
    <div className="space-y-4">
      {groups.map(([authorKey, rows]) => (
        <div key={authorKey}>
          <Txt as="h3" variant="subheading" tone="ink" data-testid={`integration-author-group-${authorKey}`}>
            {authorKey === 'shared'
              ? studioT('Shared')
              : studioT('Owned by {value0}', { value0: String(ownerLabels.get(authorKey)) })}
          </Txt>
          <ConnectionList
            connections={rows}
            isAdmin={isAdmin}
            ownerLabel={authorKey === 'shared' ? undefined : ownerLabels.get(authorKey)}
            disconnectPending={disconnectPending}
            onDisconnect={onDisconnect}
          />
        </div>
      ))}
    </div>
  );
}

interface ExistingConnectionsPanelProps {
  providerId: string;
  toolkit: string;
  connections: ConnectionItem[];
  groupedByAuthor: GroupedConnections | null;
  isAdmin: boolean;
  isLoading: boolean;
  error: unknown;
  disconnectPending: boolean;
  disconnectError: unknown;
  onDisconnect: (connectionId: string) => void;
}

export function ExistingConnectionsPanel({
  providerId,
  toolkit,
  connections,
  groupedByAuthor,
  isAdmin,
  isLoading,
  error,
  disconnectPending,
  disconnectError,
  onDisconnect,
}: ExistingConnectionsPanelProps) {
  useLocale();
  return (
    <div className="space-y-2 rounded border p-4">
      <Txt as="h2" variant="heading">
        {studioT('Existing connections')}
      </Txt>
      {!providerId || !toolkit ? (
        <p className="text-muted-foreground">{studioT('Pick a provider and toolkit to list connections.')}</p>
      ) : isLoading ? (
        <p className="text-muted-foreground">{studioT('Loading…')}</p>
      ) : error ? (
        <p className="text-destructive-foreground">{String(error)}</p>
      ) : connections.length === 0 ? (
        <p className="text-muted-foreground">{studioT('No connections.')}</p>
      ) : groupedByAuthor ? (
        <ConnectionGroups
          groups={groupedByAuthor}
          isAdmin={isAdmin}
          disconnectPending={disconnectPending}
          onDisconnect={onDisconnect}
        />
      ) : (
        <ConnectionList
          connections={connections}
          isAdmin={isAdmin}
          disconnectPending={disconnectPending}
          onDisconnect={onDisconnect}
        />
      )}
      {disconnectError ? <p className="text-destructive-foreground">{String(disconnectError)}</p> : null}
    </div>
  );
}

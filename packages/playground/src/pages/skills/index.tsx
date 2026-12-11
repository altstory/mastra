import { EmptyState } from '@mastra/playground-ui/components/EmptyState';
import { PageLayout } from '@mastra/playground-ui/components/PageLayout';
import { SkeletonText } from '@mastra/playground-ui/components/Skeleton';
import { Table } from '@mastra/playground-ui/components/Table';
import { Txt } from '@mastra/playground-ui/components/Txt';
import { PermissionDenied } from '@mastra/playground-ui/domains/auth/components/permission-denied';
import { SessionExpired } from '@mastra/playground-ui/domains/auth/components/session-expired';
import { t as studioT, useLocale } from '@mastra/playground-ui/lib/i18n';
import { is401UnauthorizedError, is403ForbiddenError } from '@mastra/playground-ui/utils/errors';
import { useWorkspaces, useWorkspaceSkills } from '@mastra/react/hooks/workspace';
import type { WorkspaceItem } from '@mastra/react/hooks/workspace';
import { Link } from 'react-router';
import { PageBreadcrumbs } from '@/components/ui/page-breadcrumbs';
import { useAccount } from '@/domains/account/account-context';
import { navCrumb } from '@/domains/navigation/crumbs';

const crumbs = [navCrumb('/skills')];

function Shell({ children }: { children: React.ReactNode }) {
  useLocale();
  return (
    <PageLayout variant="page" breadcrumbs={<PageBreadcrumbs crumbs={crumbs} />}>
      <h1 className="sr-only">{studioT('Skills')}</h1>
      {children}
    </PageLayout>
  );
}

function skillHref(workspaceId: string, skillName: string) {
  return `/workspaces/${encodeURIComponent(workspaceId)}/skills/${encodeURIComponent(skillName)}`;
}

function WorkspaceSkillsTable({ workspace }: { workspace: WorkspaceItem }) {
  useLocale();
  const { data, isLoading, error } = useWorkspaceSkills({ workspaceId: workspace.id });
  const skills = data?.skills ?? [];

  return (
    <section className="flex flex-col gap-3">
      <Txt as="h2" variant="header-md">
        {workspace.name}
      </Txt>
      {error ? (
        <EmptyState
          tone="error"
          variant="fill"
          titleSlot={studioT('Failed to load skills')}
          descriptionSlot={error.message}
        />
      ) : (
        <Table variant="inset" aria-label={workspace.name} aria-busy={isLoading || undefined}>
          <Table.Header>
            <Table.Row>
              <Table.Head>{studioT('Name')}</Table.Head>
              <Table.Head>{studioT('Description')}</Table.Head>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {isLoading ? (
              [0, 1, 2].map(row => (
                <Table.Row key={row}>
                  <Table.Cell>
                    <SkeletonText className="w-40" />
                  </Table.Cell>
                  <Table.Cell>
                    <SkeletonText className="w-96" />
                  </Table.Cell>
                </Table.Row>
              ))
            ) : skills.length === 0 ? (
              <Table.Row>
                <Table.Cell colSpan={2}>
                  <Txt as="span" variant="body-sm" tone="muted">
                    {studioT('No skills yet')}
                  </Txt>
                </Table.Cell>
              </Table.Row>
            ) : (
              skills.map(skill => (
                <Table.Row key={skill.name}>
                  <Table.Cell>
                    <Link to={skillHref(workspace.id, skill.name)}>
                      <Txt as="span" variant="body-sm">
                        {skill.name}
                      </Txt>
                    </Link>
                  </Table.Cell>
                  <Table.Cell>
                    <Txt as="span" variant="body-sm" tone="muted" className="truncate">
                      {skill.description}
                    </Txt>
                  </Table.Cell>
                </Table.Row>
              ))
            )}
          </Table.Body>
        </Table>
      )}
    </section>
  );
}

export default function Skills() {
  useLocale();
  const account = useAccount();
  const { data, error, isLoading } = useWorkspaces();

  if (isLoading) {
    return (
      <Shell>
        <SkeletonText className="w-40" />
      </Shell>
    );
  }

  if (account && account.user.role !== 'admin') {
    return (
      <Shell>
        <PermissionDenied variant="fill" resource="skills" />
      </Shell>
    );
  }

  if (error && is401UnauthorizedError(error)) {
    return (
      <Shell>
        <SessionExpired variant="fill" />
      </Shell>
    );
  }

  if (error && is403ForbiddenError(error)) {
    return (
      <Shell>
        <PermissionDenied variant="fill" resource="skills" />
      </Shell>
    );
  }

  if (error) {
    return (
      <Shell>
        <EmptyState
          tone="error"
          variant="fill"
          titleSlot={studioT('Failed to load skills')}
          descriptionSlot={error.message}
        />
      </Shell>
    );
  }

  const workspaces = (data?.workspaces ?? []).filter(workspace => workspace.capabilities.hasSkills);

  if (workspaces.length === 0) {
    return (
      <Shell>
        <EmptyState variant="fill" titleSlot={studioT('No skills yet')} />
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="flex flex-col gap-8">
        {workspaces.map(workspace => (
          <WorkspaceSkillsTable key={workspace.id} workspace={workspace} />
        ))}
      </div>
    </Shell>
  );
}

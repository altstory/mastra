import type { GetAgentResponse } from '@mastra/client-js';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mastra/playground-ui/components/Collapsible';
import { DisclosureChevron } from '@mastra/playground-ui/components/DisclosureChevron';
import { Txt } from '@mastra/playground-ui/components/Txt';
import { useEntityRequestContext } from '@mastra/playground-ui/domains/request-context/hooks/use-entity-request-context';
import { IconMaintenance } from '@mastra/playground-ui/icons/central/IconMaintenance';
import { IconSettingsSliderHor } from '@mastra/playground-ui/icons/central/IconSettingsSliderHor';
import { IconSquareArrowTopRight } from '@mastra/playground-ui/icons/central/IconSquareArrowTopRight';
import { WorkflowIcon } from '@mastra/playground-ui/icons/WorkflowIcon';

import { t as studioT, useLocale } from '@mastra/playground-ui/lib/i18n';
import { controlStateColorTransition, focusRing, focusRingInset } from '@mastra/playground-ui/primitives/transitions';
import { quietTextHover } from '@mastra/playground-ui/primitives/typography';

import { cn } from '@mastra/playground-ui/utils/cn';
import { useAgent } from '@mastra/react/hooks/agents';
import type { ReactNode } from 'react';
import { useState } from 'react';

type CapabilityTone = 'purple' | 'amber' | 'emerald' | 'sky' | 'cyan' | 'orange';

type CapabilityCollection =
  | NonNullable<GetAgentResponse['tools']>
  | NonNullable<GetAgentResponse['workflows']>
  | NonNullable<GetAgentResponse['agents']>;

const toneClassName: Record<CapabilityTone, { icon: string }> = {
  purple: {
    icon: 'text-badge-purple-indicator',
  },
  amber: {
    icon: 'text-badge-amber-indicator',
  },
  emerald: {
    icon: 'text-badge-green-indicator',
  },
  sky: {
    icon: 'text-badge-blue-indicator',
  },
  cyan: {
    icon: 'text-badge-cyan-indicator',
  },
  orange: {
    icon: 'text-badge-orange-indicator',
  },
};

// Shared derivations over the (React Query deduped) agent/memory data, so the
// per-capability components and the summary count cannot drift apart.
const getRecordCount = (value?: CapabilityCollection) => {
  return value ? Object.keys(value).length : 0;
};

const countStatus = (count: number) => (count > 0 ? String(count) : 'Off');

const getProcessorCount = (agent: GetAgentResponse | null | undefined) =>
  (agent?.inputProcessors?.length ?? 0) + (agent?.outputProcessors?.length ?? 0);

type CapabilityView = 'chip' | 'row';

type AgentCapabilityProps = {
  agentId: string;
  view: CapabilityView;
};

type CapabilityItemProps = {
  view: CapabilityView;
  label: string;
  status: string;
  description: string;
  docsHref: string;
  enabled: boolean;
  tone: CapabilityTone;
  icon: ReactNode;
};

function CapabilityItem({ view, label, status, description, docsHref, enabled, tone, icon }: CapabilityItemProps) {
  const toneIcon = toneClassName[tone].icon;

  if (view === 'chip') {
    return (
      <span
        aria-label={`${label}: ${status}`}
        className={cn(
          'pointer-events-none inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-muted-foreground',
          enabled ? toneIcon : undefined,
        )}
      >
        <span className="size-icon-xs shrink-0 [&>svg]:size-icon-xs">{icon}</span>
      </span>
    );
  }

  return (
    <a
      aria-label={`${label}: ${status}`}
      href={docsHref}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        'group/capability-row flex min-w-0 items-start gap-2 rounded-md px-2 py-1.5',
        'hover:bg-fill-subtle',
        focusRing,
        quietTextHover,
        controlStateColorTransition,
      )}
    >
      <span
        className={cn(
          'mt-0.5 size-icon-sm shrink-0 text-muted-foreground [&>svg]:size-icon-sm',
          controlStateColorTransition,
          enabled ? toneIcon : 'group-hover/capability-row:text-foreground',
        )}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <Txt as="span" variant="meta" tone="ink" truncate className="min-w-0">
            {label}
          </Txt>
          <Txt as="span" variant="meta" tone="muted" numeric className="shrink-0">
            {status}
          </Txt>
        </span>
        <Txt as="span" variant="meta" tone="muted" className="mt-0.5 block">
          {description}
        </Txt>
      </span>
      {/* No ink of its own: it takes the row's, quiet at rest and full on hover. */}
      <IconSquareArrowTopRight className="mt-0.5 size-icon-xs shrink-0" />
    </a>
  );
}

// Each capability component owns its data and loading state; React Query
// dedupes the underlying requests across instances — see client-request-dedupe.
function ToolsCapability({ agentId, view }: AgentCapabilityProps) {
  useLocale();
  const { data: agent, isLoading } = useAgent({
    agentId: agentId,
    requestContext: useEntityRequestContext('agent', agentId)[0],
    queryOptions: { enabled: Boolean(agentId) },
  });
  const count = getRecordCount(agent?.tools);

  return (
    <CapabilityItem
      view={view}
      label={studioT('Tools')}
      status={isLoading ? 'Checking' : countStatus(count)}
      description={
        count > 0
          ? studioT('{value0} tool{value1} available.', { value0: count, value1: count === 1 ? '' : 's' })
          : studioT('No tools are configured.')
      }
      docsHref="https://mastra.ai/docs/agents/using-tools-and-mcp"
      enabled={count > 0}
      tone="emerald"
      icon={<IconMaintenance />}
    />
  );
}

function WorkflowsCapability({ agentId, view }: AgentCapabilityProps) {
  useLocale();
  const { data: agent, isLoading } = useAgent({
    agentId: agentId,
    requestContext: useEntityRequestContext('agent', agentId)[0],
    queryOptions: { enabled: Boolean(agentId) },
  });
  const count = getRecordCount(agent?.workflows);

  return (
    <CapabilityItem
      view={view}
      label={studioT('Workflows')}
      status={isLoading ? 'Checking' : countStatus(count)}
      description={
        count > 0
          ? studioT('{value0} workflow{value1} available.', { value0: count, value1: count === 1 ? '' : 's' })
          : studioT('No workflows are attached to this agent.')
      }
      docsHref="https://mastra.ai/docs/workflows/overview"
      enabled={count > 0}
      tone="sky"
      icon={<WorkflowIcon />}
    />
  );
}

function ProcessorsCapability({ agentId, view }: AgentCapabilityProps) {
  useLocale();
  const { data: agent, isLoading } = useAgent({
    agentId: agentId,
    requestContext: useEntityRequestContext('agent', agentId)[0],
    queryOptions: { enabled: Boolean(agentId) },
  });
  const count = getProcessorCount(agent);

  return (
    <CapabilityItem
      view={view}
      label={studioT('Processors')}
      status={isLoading ? 'Checking' : countStatus(count)}
      description={
        count > 0
          ? studioT('{value0} input/output processor{value1} configured.', {
              value0: count,
              value1: count === 1 ? '' : 's',
            })
          : studioT('No input or output processors are configured.')
      }
      docsHref="https://mastra.ai/docs/agents/processors"
      enabled={count > 0}
      tone="orange"
      icon={<IconSettingsSliderHor />}
    />
  );
}

function CapabilitiesSummary({ agentId }: { agentId: string }) {
  const { data: agent } = useAgent({
    agentId: agentId,
    requestContext: useEntityRequestContext('agent', agentId)[0],
    queryOptions: { enabled: Boolean(agentId) },
  });

  const enabledFlags = [
    getRecordCount(agent?.tools) > 0,
    getRecordCount(agent?.workflows) > 0,
    getProcessorCount(agent) > 0,
  ];
  const enabledCount = enabledFlags.filter(Boolean).length;

  return (
    <Txt as="span" variant="meta" tone="muted" className="shrink-0">
      {enabledCount}/{enabledFlags.length}
    </Txt>
  );
}

export function AgentCapabilitiesFooter({ agentId }: { agentId: string }) {
  useLocale();
  const [isExpanded, setIsExpanded] = useState(false);

  return (
    <Collapsible open={isExpanded} onOpenChange={setIsExpanded}>
      <div className="shrink-0 border-t border-border">
        <CollapsibleTrigger
          asChild
          aria-label={isExpanded ? studioT('Hide capability details') : studioT('Show capability details')}
        >
          <button
            type="button"
            data-testid="agent-capabilities-footer"
            className={cn(
              'flex w-full cursor-pointer items-center gap-1.5 px-2 py-2 text-left hover:bg-fill-subtle focus-visible:bg-fill-subtle active:bg-fill aria-expanded:bg-fill-hover data-[panel-open]:bg-fill-hover',
              focusRingInset,
              quietTextHover,
              controlStateColorTransition,
            )}
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
              <ToolsCapability agentId={agentId} view="chip" />
              <WorkflowsCapability agentId={agentId} view="chip" />
              <ProcessorsCapability agentId={agentId} view="chip" />
            </div>
            <CapabilitiesSummary agentId={agentId} />
            <DisclosureChevron direction="right" className="size-3.5" />
          </button>
        </CollapsibleTrigger>

        <CollapsibleContent>
          <div className="grid gap-1 px-2 pb-2">
            <MemoryCapability agentId={agentId} view="row" />
            <EditorCapability agentId={agentId} view="row" />
            <ToolsCapability agentId={agentId} view="row" />
            <WorkflowsCapability agentId={agentId} view="row" />
            <ProcessorsCapability agentId={agentId} view="row" />
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}

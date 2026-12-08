import type { ReactNode } from 'react';
import { Skeleton } from '@/ds/components/Skeleton';
import { Tab, TabList, Tabs } from '@/ds/components/Tabs';
import { Txt } from '@/ds/components/Txt';
import { IconChatBubbles } from '@/ds/icons/central/IconChatBubbles';
import { IconGanttChart } from '@/ds/icons/central/IconGanttChart';
import { Icon } from '@/ds/icons/Icon';
import { TraceIcon } from '@/ds/icons/TraceIcon';
import { t as studioT, useLocale } from '@/lib/i18n';

export type ObservabilityView = 'traces' | 'spans' | 'threads';

const DEFAULT_VIEWS: ObservabilityView[] = ['traces', 'spans'];

const VIEW_TABS: Record<ObservabilityView, { icon: ReactNode; label: string }> = {
  traces: {
    icon: <TraceIcon />,
    get label() {
      return studioT('Traces');
    },
  },
  spans: {
    icon: <IconGanttChart />,
    get label() {
      return studioT('Spans');
    },
  },
  threads: {
    icon: <IconChatBubbles />,
    get label() {
      return studioT('Threads');
    },
  },
};

export interface TracesSpansSwitchProps {
  current: ObservabilityView;
  /** The views to offer, in order. Defaults to traces and spans. */
  views?: ObservabilityView[];
  onViewChange: (view: ObservabilityView) => void;
}

/** Page tabs between the observability lists. The host decides what switching a view does. */
export function TracesSpansSwitch({ current, views = DEFAULT_VIEWS, onViewChange }: TracesSpansSwitchProps) {
  useLocale();
  return (
    <nav aria-label={studioT('Observability views')}>
      <Tabs value={current} defaultTab={current} onValueChange={onViewChange}>
        <TabList variant="pill-ghost">
          {views.map(view => (
            <Tab key={view} value={view}>
              <Icon size="xs">{VIEW_TABS[view].icon}</Icon>
              <Txt variant="caption">{VIEW_TABS[view].label}</Txt>
            </Tab>
          ))}
        </TabList>
      </Tabs>
    </nav>
  );
}

/** Holds the tabs' place while the store capabilities that decide whether they show are loading. */
export function TracesSpansSwitchSkeleton() {
  useLocale();
  return (
    <div role="status" aria-label={studioT('Loading views')} className="flex min-h-control-md items-center gap-0.5">
      <Skeleton shape="pill" className="h-control-md w-20" />
      <Skeleton shape="pill" className="h-control-md w-20" />
    </div>
  );
}

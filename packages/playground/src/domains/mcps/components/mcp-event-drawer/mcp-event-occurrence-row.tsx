import type { McpServerEventOccurrence } from '@mastra/client-js';
import { Badge } from '@mastra/playground-ui/components/Badge';
import { Card } from '@mastra/playground-ui/components/Card';
import { CodeEditor } from '@mastra/playground-ui/components/CodeEditor';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mastra/playground-ui/components/Collapsible';
import { DisclosureChevron } from '@mastra/playground-ui/components/DisclosureChevron';
import { Txt } from '@mastra/playground-ui/components/Txt';
import { t as studioT, useLocale } from '@mastra/playground-ui/lib/i18n';

/** Prefix the server stamps on occurrences sent with "Send test event". */
export const TEST_EVENT_ID_PREFIX = 'mastra-test-';

/** One occurrence: id, time and a test badge; its data expands below. */
export function McpEventOccurrenceRow({ occurrence }: { occurrence: McpServerEventOccurrence }) {
  useLocale();
  return (
    <Card>
      <Collapsible>
        <CollapsibleTrigger inset="sm">
          <DisclosureChevron direction="right" className="size-4 shrink-0" />
          <Txt as="span" variant="caption" font="mono" truncate className="min-w-0 flex-1">
            {occurrence.eventId}
          </Txt>
          {occurrence.eventId.startsWith(TEST_EVENT_ID_PREFIX) && (
            <Badge size="xs" variant="amber" emphasis="subtle">
              {studioT('test')}
            </Badge>
          )}
          <Txt as="span" variant="caption" font="mono" tone="muted" className="shrink-0">
            {occurrence.timestamp}
          </Txt>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="px-3 pb-3">
            <CodeEditor
              value={JSON.stringify(occurrence.data, null, 2)}
              language="json"
              editable={false}
              lineNumbers={false}
              showCopyButton={false}
              variant="embedded"
              aria-label={studioT('Event {value0} data', { value0: occurrence.eventId })}
            />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}

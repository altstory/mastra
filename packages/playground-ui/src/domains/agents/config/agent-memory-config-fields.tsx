import type { MemoryConfigSection } from './agent-memory-config-sections';
import { Badge } from '@/ds/components/Badge';
import { KeyValueList } from '@/ds/components/KeyValueList';
import { Txt } from '@/ds/components/Txt';
import { t as studioT, useLocale } from '@/lib/i18n';

function formatMemoryValue(value: string | number | boolean) {
  if (typeof value === 'boolean') return value ? studioT('Enabled') : studioT('Disabled');
  return value;
}

/** One section's settings, each with its value as a badge. */
export function AgentMemoryConfigFields({ items }: Pick<MemoryConfigSection, 'items'>) {
  useLocale();
  return (
    <KeyValueList
      columns="even"
      data={items.map(item => ({
        key: item.label,
        label: (
          <Txt as="span" variant="body-sm">
            {item.label}
          </Txt>
        ),
        value: (
          <Badge
            variant={item.value === true ? 'success' : 'neutral'}
            indicator={typeof item.value === 'boolean' ? 'dot' : undefined}
            wrap
            className="min-w-0"
          >
            {formatMemoryValue(item.value)}
          </Badge>
        ),
      }))}
    />
  );
}

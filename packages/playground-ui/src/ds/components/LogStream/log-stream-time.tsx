import { TimestampZones } from '@/ds/components/RelativeTimestamp/timestamp-zones';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/ds/components/Tooltip';
import { t as studioT, useLocale } from '@/lib/i18n';
import { formatLogLineTimestamp, toDate } from '@/utils/date-format';
import type { FractionDigits } from '@/utils/date-format';

export interface LogStreamTimeProps {
  timestamp: Date | string;
  fractionDigits?: FractionDigits;
  /** Shows the time as seconds since this moment, like `4.3s`; the tooltip keeps the full date and time. */
  since?: Date;
}

export function LogStreamTime({ timestamp, fractionDigits = 2, since }: LogStreamTimeProps) {
  useLocale();
  const date = toDate(timestamp);
  const parts = formatLogLineTimestamp(timestamp, { fractionDigits });
  if (!date || !parts) return <time>{String(timestamp)}</time>;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <time dateTime={date.toISOString()}>
            {since ? (
              studioT('{value0}s', { value0: ((date.getTime() - since.getTime()) / 1000).toFixed(1) })
            ) : (
              <>
                {parts.day} <span className="text-foreground">{parts.time}</span>
                {parts.fraction}
              </>
            )}
          </time>
        }
      />
      <TooltipContent side="top" align="start">
        <TimestampZones date={date} fractionDigits={fractionDigits} />
      </TooltipContent>
    </Tooltip>
  );
}

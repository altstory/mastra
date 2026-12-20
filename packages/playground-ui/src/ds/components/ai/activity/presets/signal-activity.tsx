import { ToolCallOutput } from '../../tool-call/tool-call-output';
import { ActivityItem } from '../activity';
import type { ActivityAppearance } from '../activity';
import { messagePreview, messagePreviewShowsAll } from './message-preview';
import { SignalLine } from './signal-line';
import { agentGlyph } from '@/ds/components/AgentIndicator';
import { Badge } from '@/ds/components/Badge';
import { Txt } from '@/ds/components/Txt';

import { t as studioT, useLocale } from '@/lib/i18n';
import { humanize } from '@/lib/string';

export interface SignalActivityProps {
  kind: 'state' | 'reactive' | 'reminder';
  label: string;
  message: string;
  detail?: string;
  mode?: string;
  defaultOpen?: boolean;
  /** `inline` reads like the agent's own lines: their glyph, type and weight, the message as prose. */
  appearance?: ActivityAppearance;
  /** The opened activity shows the message with a copy button. */
  copyable?: boolean;
}

const signalKinds = {
  state: {
    Icon: agentGlyph('context'),
    accent: 'text-badge-purple-indicator',
    body: { variant: 'caption' },
  },
  reactive: {
    Icon: agentGlyph('notice'),
    accent: undefined,
    body: { variant: 'caption' },
  },
  reminder: {
    Icon: agentGlyph('notice'),
    accent: 'text-info-indicator',
    body: { variant: 'meta', font: 'mono' },
  },
} as const;

function InlineSignalActivity({ kind, label, message, detail, mode, defaultOpen, copyable }: SignalActivityProps) {
  useLocale();
  const { Icon } = signalKinds[kind];
  const name = humanize(label);
  const hasMessage = message.trim() !== '';
  const lineHoldsMessage = detail === undefined && messagePreviewShowsAll(message);
  const folds = hasMessage && !lineHoldsMessage;

  return (
    <SignalLine
      icon={<Icon aria-hidden />}
      label={name}
      notes={mode ? [mode] : undefined}
      detail={lineHoldsMessage ? (hasMessage ? message : undefined) : detail}
      // A message keeps its paths as written; only an explicit detail reads relative to the working directory.
      verbatimDetail={lineHoldsMessage}
      defaultOpen={defaultOpen}
      data-signal-kind={kind}
      aria-label={studioT('Signal: {value0}', { value0: name })}
    >
      {folds ? <SignalBody detail={detail} message={message} copyable={copyable} /> : undefined}
    </SignalLine>
  );
}

export function SignalActivity({ appearance = 'row', ...signal }: SignalActivityProps) {
  useLocale();
  if (appearance === 'inline') return <InlineSignalActivity {...signal} />;
  const { kind, label, message, detail, mode, defaultOpen, copyable } = signal;
  const { Icon, accent, body } = signalKinds[kind];
  const name = humanize(label);
  const lineHoldsMessage = detail === undefined && messagePreviewShowsAll(message);

  return (
    <ActivityItem
      icon={<Icon className={accent} aria-hidden />}
      label={name}
      detail={detail ?? messagePreview(message)}
      verbatimDetail={detail === undefined}
      badges={mode ? <Badge size="xs">{mode}</Badge> : undefined}
      defaultOpen={defaultOpen}
      data-signal-kind={kind}
      aria-label={studioT('Signal: {value0}', { value0: name })}
    >
      {message && !lineHoldsMessage && (
        <>
          {detail && (
            <Txt variant="meta" font="mono" tone="muted" className="break-all">
              {detail}
            </Txt>
          )}
          {copyable ? (
            <ToolCallOutput text={message.trim()} />
          ) : (
            <Txt {...body} className="break-words whitespace-pre-wrap">
              {message}
            </Txt>
          )}
        </>
      )}
    </ActivityItem>
  );
}
/** The detail the line may cut, read whole, then the message. */
function SignalBody({ detail, message, copyable }: { detail?: string; message: string; copyable?: boolean }) {
  return (
    <>
      {detail && (
        <Txt variant="meta" font="mono" tone="muted" className="break-all">
          {detail}
        </Txt>
      )}
      {copyable ? (
        <ToolCallOutput text={message.trim()} />
      ) : (
        <Txt tone="muted" className="break-words whitespace-pre-wrap">
          {message}
        </Txt>
      )}
    </>
  );
}

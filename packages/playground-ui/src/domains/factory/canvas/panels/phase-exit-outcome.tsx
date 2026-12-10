import { PanelRow } from '../panel-parts';
import type { PanelPhase, PanelPhaseOutcome } from './types';
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/ds/components/Select';
import { t as studioT, useLocale } from '@/lib/i18n';

const UNSET = '__unset__';

/**
 * The outcome one result of a phase's exit tool reports. Either may stay unset: an unset approval leaves the outcome to
 * the call (a tool like factory_self_review names it) or to the agent once the call is approved, and an unset refusal
 * keeps the card in the phase while the agent revises.
 */
export function PhaseExitOutcome({
  result,
  phaseName,
  exitToolId,
  outcome,
  outcomes,
  phases,
  disabled,
  onChange,
}: {
  result: 'approved' | 'refused';
  phaseName: string;
  exitToolId: string;
  /** Unset on the default. */
  outcome: string | undefined;
  /** The outcomes the phase reports. */
  outcomes: readonly PanelPhaseOutcome[];
  phases: readonly PanelPhase[];
  disabled: boolean;
  onChange: (outcome: string | undefined) => void;
}) {
  useLocale();
  const nameOf = (key: string) => phases.find(phase => phase.key === key)?.name ?? key;
  const describe = (candidate: PanelPhaseOutcome) => `${candidate.label} → ${nameOf(candidate.to)}`;
  const unsetLabel = result === 'refused' ? studioT('Stays, agent revises') : studioT('Call or agent names it');
  const options = [
    { value: UNSET, label: unsetLabel },
    ...outcomes.map(candidate => ({ value: candidate.key, label: describe(candidate) })),
    // An outcome the phase no longer reports stays shown, so the picker says what the exit tool names.
    ...(outcome !== undefined && !outcomes.some(candidate => candidate.key === outcome)
      ? [{ value: outcome, label: outcome }]
      : []),
  ];
  const picked = outcome ?? UNSET;

  return (
    <PanelRow label={result === 'approved' ? studioT('Approved →') : studioT('Refused →')}>
      <Select
        value={picked}
        disabled={disabled}
        onValueChange={value => {
          // The select repeats its value as its items change under it: only a different pick is a change.
          if (value === picked || !options.some(option => option.value === value)) return;
          onChange(value === UNSET ? undefined : value);
        }}
      >
        <SelectTrigger
          size="sm"
          variant="ghost"
          aria-label={studioT('{value0}: outcome a {value1} {value2} reports', {
            value0: phaseName,
            value1: result === 'approved' ? studioT('Approved') : studioT('Refused'),
            value2: exitToolId,
          })}
          className="w-auto min-w-0"
        >
          <span className="min-w-0 flex-1">{options.find(option => option.value === picked)?.label}</span>
        </SelectTrigger>
        <SelectContent align="end">
          {options.map(option => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </PanelRow>
  );
}

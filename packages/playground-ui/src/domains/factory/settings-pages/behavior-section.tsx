import type {
  AgentControllerSessionSettings,
  PermissionPolicy,
  PermissionRules,
  ToolCategory,
} from '@mastra/client-js';
import { SettingsSubsection } from '../preferences/settings-subsection';
import { useFactorySettingsSlice } from './factory-settings-host';

import { SegmentedControl, SegmentedControlItem } from '@/ds/components/SegmentedControl';

import { Switch } from '@/ds/components/Switch';

import { SettingsContainer, SettingsRow } from '@/ds/new/settings';
import { t as studioT } from '@/lib/i18n';

/** What the Behavior section reads: session settings (notifications live in Preferences) and tool permissions, plus how to change them. */
export interface FactorySettingsBehavior {
  settings: AgentControllerSessionSettings | null;
  onBehaviorChange: (updates: Partial<AgentControllerSessionSettings>) => Promise<unknown>;
  permissions: PermissionRules | null;
  setPermissionForCategory: (category: ToolCategory, policy: PermissionPolicy) => Promise<void>;
}

export function BehaviorSection() {
  const { settings, onBehaviorChange, permissions, setPermissionForCategory } = useFactorySettingsSlice('behavior');
  return (
    <>
      <SettingsSubsection
        scope="factory"
        title={studioT('General')}
        description={studioT(
          'Shared by everyone working in this Factory. Auto-approve and smart editing reset when the server restarts.',
        )}
      >
        <SettingsContainer>
          <SettingsRow label={studioT('Auto-approve tools')} description={studioT('Run tool calls without asking.')}>
            <Toggle
              ariaLabel={studioT('Auto-approve tools')}
              checked={!!settings?.yolo}
              disabled={!settings}
              onChange={v => onBehaviorChange({ yolo: v })}
            />
          </SettingsRow>
          <SettingsRow label={studioT('Smart editing')} description={studioT('Use AST-aware edits when available.')}>
            <Toggle
              ariaLabel={studioT('Smart editing')}
              checked={!!settings?.smartEditing}
              disabled={!settings}
              onChange={v => onBehaviorChange({ smartEditing: v })}
            />
          </SettingsRow>
        </SettingsContainer>
      </SettingsSubsection>
      <PermissionsSection permissions={permissions} setPermissionForCategory={setPermissionForCategory} />
    </>
  );
}

const TOOL_CATEGORIES: { value: ToolCategory; label: string; hint: string }[] = [
  { value: 'read', label: studioT('Read'), hint: 'View files and inspect the workspace.' },
  { value: 'edit', label: studioT('Edit'), hint: 'Create, change or delete files.' },
  { value: 'execute', label: studioT('Execute'), hint: 'Run shell commands.' },
  { value: 'mcp', label: 'MCP', hint: 'Call tools from MCP servers.' },
  { value: 'other', label: studioT('Other'), hint: 'Anything not covered above.' },
];
function PermissionsSection({
  permissions,
  setPermissionForCategory,
}: Pick<FactorySettingsBehavior, 'permissions' | 'setPermissionForCategory'>) {
  return (
    <SettingsSubsection
      scope="factory"
      title={studioT('Tool permissions')}
      description={studioT(
        'Whether agents run each kind of tool without asking, ask first, or never run it. Auto-approve sets them all to Allow. Shared by everyone in this Factory, and reset when the server restarts.',
      )}
    >
      <SettingsContainer>
        {TOOL_CATEGORIES.map(({ value, label, hint }) => (
          <SettingsRow key={value} label={label} description={hint}>
            <PermissionPolicyControl
              category={label}
              policy={permissions?.categories?.[value] ?? 'ask'}
              disabled={!permissions}
              onChange={policy => void setPermissionForCategory(value, policy)}
            />
          </SettingsRow>
        ))}
      </SettingsContainer>
    </SettingsSubsection>
  );
}

function PermissionPolicyControl({
  category,
  policy,
  disabled,
  onChange,
}: {
  category: string;
  policy: PermissionPolicy;
  disabled: boolean;
  onChange: (policy: PermissionPolicy) => void;
}) {
  return (
    <SegmentedControl
      aria-label={studioT('{value0} permission', { value0: category })}
      value={policy}
      disabled={disabled}
      onValueChange={onChange}
    >
      <SegmentedControlItem value="allow">{studioT('Allow')}</SegmentedControlItem>
      <SegmentedControlItem value="ask">{studioT('Ask')}</SegmentedControlItem>
      <SegmentedControlItem value="deny">{studioT('Deny')}</SegmentedControlItem>
    </SegmentedControl>
  );
}

function Toggle({
  checked,
  ariaLabel,
  disabled,
  onChange,
}: {
  checked: boolean;
  ariaLabel: string;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <Switch aria-label={ariaLabel} checked={checked} disabled={disabled} onCheckedChange={value => onChange(value)} />
  );
}

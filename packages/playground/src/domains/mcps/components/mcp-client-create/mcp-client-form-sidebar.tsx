import { Button } from '@mastra/playground-ui/components/Button';
import { Field, FieldError, FieldLabel, Fieldset, FieldsetLegend } from '@mastra/playground-ui/components/Field';
import { Input } from '@mastra/playground-ui/components/Input';
import { ScrollArea } from '@mastra/playground-ui/components/ScrollArea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@mastra/playground-ui/components/Select';
import { Textarea } from '@mastra/playground-ui/components/Textarea';
import { IconCheckmark2Medium } from '@mastra/playground-ui/icons/central/IconCheckmark2Medium';
import { IconCrossMedium } from '@mastra/playground-ui/icons/central/IconCrossMedium';
import { IconPlusMedium } from '@mastra/playground-ui/icons/central/IconPlusMedium';
import { t as studioT, useLocale } from '@mastra/playground-ui/lib/i18n';
import { Controller, useWatch } from 'react-hook-form';
import type { UseFormReturn } from 'react-hook-form';
import { MCPServerCombobox } from '../mcp-server-combobox';
import type { MCPClientFormValues } from './use-mcp-client-form';
import { SectionHeader } from '@/domains/cms';

interface MCPClientFormSidebarProps {
  form: UseFormReturn<MCPClientFormValues>;
  onPublish: () => void;
  isSubmitting: boolean;
  onPreFillFromServer: (serverId: string) => void;
  containerRef?: React.RefObject<HTMLElement | null>;
  readOnly?: boolean;
  showSubmit?: boolean;
  submitLabel?: string;
  onTryConnect?: () => void;
  isTryingConnect?: boolean;
}

export function MCPClientFormSidebar({
  form,
  onPublish,
  isSubmitting,
  onPreFillFromServer,
  containerRef,
  readOnly,
  showSubmit,
  submitLabel = studioT('Create MCP Client'),
  onTryConnect,
  isTryingConnect,
}: MCPClientFormSidebarProps) {
  useLocale();
  const {
    register,
    control,
    formState: { errors },
    setValue,
    getValues,
  } = form;

  const serverType = useWatch({ control, name: 'serverType' });
  const url = useWatch({ control, name: 'url' });
  const env = useWatch({ control, name: 'env' });

  const addEnvVar = () => {
    const current = getValues('env');
    setValue('env', [...current, { key: '', value: '' }]);
  };

  const removeEnvVar = (index: number) => {
    const current = getValues('env');
    setValue(
      'env',
      current.filter((_, i) => i !== index),
    );
  };

  return (
    <div className="flex h-full flex-col">
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-4 p-4">
          <SectionHeader
            title={studioT('Identity')}
            subtitle={studioT('Define the MCP client name and description.')}
          />

          <Field invalid={Boolean(errors.name)} disabled={readOnly}>
            <FieldLabel required>{studioT('Name')}</FieldLabel>
            <Input placeholder={studioT('My MCP Client')} {...register('name')} />
            <FieldError>{errors.name?.message}</FieldError>
          </Field>

          <Field disabled={readOnly}>
            <FieldLabel>{studioT('Description')}</FieldLabel>
            <Textarea placeholder={studioT('Describe what this MCP client connects to')} {...register('description')} />
          </Field>

          {!readOnly && (
            <>
              <SectionHeader
                title={studioT('Pre-fill from server')}
                subtitle={studioT('Select an existing MCP server to pre-fill settings.')}
              />

              <div className="flex flex-col gap-1.5">
                <MCPServerCombobox
                  onValueChange={onPreFillFromServer}
                  placeholder={studioT('Select a server')}
                  searchPlaceholder={studioT('Search servers')}
                  emptyText={studioT('No servers found')}
                  container={containerRef}
                />
              </div>
            </>
          )}

          <SectionHeader
            title={studioT('Server Configuration')}
            subtitle={studioT('Configure the MCP server connection details.')}
          />

          <Field invalid={Boolean(errors.serverName)} disabled={readOnly}>
            <FieldLabel required>{studioT('Server Name')}</FieldLabel>
            <Input placeholder={studioT('default')} {...register('serverName')} />
            <FieldError>{errors.serverName?.message}</FieldError>
          </Field>

          <Field disabled={readOnly}>
            <FieldLabel>{studioT('Server Type')}</FieldLabel>
            <Controller
              name="serverType"
              control={control}
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="http">{studioT('HTTP')}</SelectItem>
                    <SelectItem value="stdio">{studioT('Stdio')}</SelectItem>
                  </SelectContent>
                </Select>
              )}
            />
          </Field>

          {serverType === 'http' && (
            <>
              <Field invalid={Boolean(errors.url)} disabled={readOnly}>
                <FieldLabel required>URL</FieldLabel>
                <Input placeholder="http://localhost:4111/api/mcp/server/mcp" {...register('url')} />
                <FieldError>{errors.url?.message}</FieldError>
              </Field>

              <Field disabled={readOnly}>
                <FieldLabel>{studioT('Timeout (ms)')}</FieldLabel>
                <Input type="number" placeholder="30000" {...register('timeout', { valueAsNumber: true })} />
              </Field>
            </>
          )}

          {serverType === 'stdio' && (
            <>
              <Field invalid={Boolean(errors.command)} disabled={readOnly}>
                <FieldLabel required>{studioT('Command')}</FieldLabel>
                <Input placeholder="npx" {...register('command')} />
                <FieldError>{errors.command?.message}</FieldError>
              </Field>

              <Field disabled={readOnly}>
                <FieldLabel>{studioT('Arguments (one per line)')}</FieldLabel>
                <Textarea placeholder={studioT('-y @modelcontextprotocol/server')} {...register('args')} />
              </Field>

              <Fieldset disabled={readOnly}>
                <FieldsetLegend>{studioT('Environment Variables')}</FieldsetLegend>
                <div className="flex flex-col gap-2">
                  {env.map((_, index) => (
                    <div key={index} className="flex items-center gap-2">
                      <Input
                        placeholder={studioT('KEY')}
                        className="flex-1"
                        disabled={readOnly}
                        {...register(`env.${index}.key`)}
                      />
                      <Input
                        placeholder={studioT('VALUE')}
                        className="flex-1"
                        disabled={readOnly}
                        {...register(`env.${index}.value`)}
                      />
                      {!readOnly && (
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          aria-label={studioT('Remove variable')}
                          onClick={() => removeEnvVar(index)}
                        >
                          <IconCrossMedium />
                        </Button>
                      )}
                    </div>
                  ))}
                  {!readOnly && (
                    <Button size="sm" onClick={addEnvVar} className="w-fit" icon={<IconPlusMedium />}>
                      {studioT('Add variable')}
                    </Button>
                  )}
                </div>
              </Fieldset>
            </>
          )}
        </div>
      </ScrollArea>

      {(showSubmit ?? !readOnly) && (
        <div className="flex shrink-0 flex-col gap-2 p-4">
          {!readOnly &&
            (() => {
              const isDisabled = serverType !== 'http' || !url.trim() || isTryingConnect;
              const tooltipContent =
                serverType !== 'http'
                  ? 'Only available for HTTP servers'
                  : !url.trim()
                    ? 'Enter a URL first'
                    : undefined;

              return tooltipContent ? (
                <Button
                  onClick={onTryConnect}
                  disabled={isDisabled}
                  className="w-full"
                  tooltip={tooltipContent}
                  loading={isTryingConnect}
                >
                  {studioT('Try to connect')}
                </Button>
              ) : (
                <Button onClick={onTryConnect} disabled={isDisabled} className="w-full" loading={isTryingConnect}>
                  {studioT('Try to connect')}
                </Button>
              );
            })()}
          <Button
            variant="primary"
            onClick={onPublish}
            className="w-full"
            icon={<IconCheckmark2Medium />}
            loading={isSubmitting}
          >
            {submitLabel}
          </Button>
        </div>
      )}
    </div>
  );
}

// @vitest-environment jsdom
import type { ListAgentsModelProvidersResponse } from '@mastra/client-js';
import { TooltipProvider } from '@mastra/playground-ui/components/Tooltip';
import { MastraReactProvider } from '@mastra/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';

import { useAgentSettings } from '../../context/agent-context';
import { ThreadPreferencesProvider } from '../../context/thread-preferences-provider';
import { ComposerModelSwitcher, ComposerModelWarning } from '../composer-model-switcher';
import {
  gatewayByokAtZeroProviders,
  gatewayOutOfCreditsProviders,
  gatewayProviders,
  missingKeyProviders,
  openAiProviders,
  severalKeysProviders,
} from './fixtures/composer-model-switcher';
import { threadPreferenceHandlers } from './fixtures/thread-preferences';
import { ModelSetupGuide } from '@/domains/llm/components/model-setup-guide';
import { closeModelSetupGuide } from '@/domains/llm/model-setup';
import { server } from '@/test/msw-server';

const BASE_URL = 'http://localhost:4111';

const createGate = () => {
  let release = () => {};
  const promise = new Promise<void>(resolve => {
    release = resolve;
  });

  return { promise, release };
};

const mockProviderRequests = (
  providersGate: Promise<void>,
  providers: ListAgentsModelProvidersResponse = { providers: [] },
) => {
  server.use(
    ...threadPreferenceHandlers(BASE_URL),
    http.get(`${BASE_URL}/api/agents/providers`, async () => {
      await providersGate;
      return HttpResponse.json(providers);
    }),
    http.get(`${BASE_URL}/api/auth/capabilities`, () => HttpResponse.json({ enabled: false, login: null })),
    http.get(`${BASE_URL}/api/editor/builder/settings`, () =>
      HttpResponse.json({ enabled: false, modelPolicy: { active: false } }),
    ),
    http.get(`${BASE_URL}/api/editor/builder/models/available`, () => HttpResponse.json({ providers: [] })),
  );
};

function SettingsProbe() {
  const { settings } = useAgentSettings();
  return <pre data-testid="settings">{JSON.stringify(settings)}</pre>;
}

const renderSwitcher = (agentModel?: { provider: string; model: string }) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

  return render(
    <MastraReactProvider baseUrl={BASE_URL}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <TooltipProvider>
            <ThreadPreferencesProvider
              agentId="test-agent"
              threadId="test-thread"
              defaultProvider={agentModel?.provider ?? ''}
              defaultModel={agentModel?.model ?? ''}
            >
              <ComposerModelSwitcher />
              <SettingsProbe />
              <ComposerModelWarning />
            </ThreadPreferencesProvider>
            {/* Studio's layout mounts the guide once for every picker. */}
            <ModelSetupGuide />
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </MastraReactProvider>,
  );
};

afterEach(() => {
  cleanup();
  localStorage.clear();
  closeModelSetupGuide();
  window.MASTRA_CLOUD_API_ENDPOINT = '';
  window.MASTRA_ORGANIZATION_ID = undefined;
  window.MASTRA_PLATFORM_PROJECT_ID = undefined;
});

describe('ComposerModelSwitcher', () => {
  describe('when agent teamwork is enabled', () => {
    it('restores the team selection after reopening the conversation', async () => {
      mockProviderRequests(Promise.resolve(), openAiProviders);
      renderSwitcher({ provider: 'openai', model: 'gpt-4o-mini' });
      fireEvent.click(await screen.findByRole('button', { name: /Model:.*GPT-4o Mini/ }));
      fireEvent.click(screen.getByRole('button', { name: /Agent teamwork/ }));
      expect(
        screen.getByText(
          'Enable shared tasks and coordination instructions. Sub-agents remain available when disabled.',
        ),
      ).not.toBeNull();
      fireEvent.click(screen.getByRole('switch', { name: 'Enable agent teamwork' }));
      await waitFor(() => expect(screen.getByTestId('settings').textContent).toContain('"teamwork":true'));
      cleanup();
      renderSwitcher({ provider: 'openai', model: 'gpt-4o-mini' });
      await waitFor(() => expect(screen.getByTestId('settings').textContent).toContain('"teamwork":true'));
    });
  });

  describe('when the providers request is still in flight', () => {
    it('reserves the picker footprint with a skeleton until providers resolve', async () => {
      const providersGate = createGate();
      mockProviderRequests(providersGate.promise);
      renderSwitcher();

      expect(await screen.findByTestId('composer-model-switcher-skeleton')).not.toBeNull();
      expect(screen.queryByText('Select model')).toBeNull();

      providersGate.release();

      await waitFor(() => expect(screen.getByText('Select model')).not.toBeNull());
      expect(screen.queryByTestId('composer-model-switcher-skeleton')).toBeNull();
    });
  });

  describe('when the agent runs on a model from the catalog', () => {
    const openPicker = async () => {
      mockProviderRequests(Promise.resolve(), openAiProviders);
      renderSwitcher({ provider: 'openai', model: 'gpt-4o-mini' });
      fireEvent.click(await screen.findByRole('button', { name: /Model:.*GPT-4o Mini/ }));
      fireEvent.click(await screen.findByRole('button', { name: /^Model (?!settings)/ }));
      return screen.findByRole('listbox');
    };

    it("marks the agent's model as the default", async () => {
      const list = await openPicker();

      const option = within(list).getByRole('option', { name: /GPT-4o Mini/ });
      expect(within(option).getByText('Default')).not.toBeNull();
    });

    it("offers no reset while the agent's model is picked", async () => {
      await openPicker();

      expect(screen.queryByRole('option', { name: /Reset to the agent's model/ })).toBeNull();
    });

    it("resets to the agent's model after another one is picked", async () => {
      const list = await openPicker();
      fireEvent.click(within(list).getByRole('option', { name: /GPT-5/ }));
      await screen.findByRole('button', { name: /Model:.*GPT-5/ });

      fireEvent.click(screen.getByRole('button', { name: /Model:.*GPT-5/ }));
      fireEvent.click(await screen.findByRole('button', { name: /^Model (?!settings)/ }));
      fireEvent.click(await screen.findByRole('option', { name: /Reset to the agent's model/ }));

      expect(await screen.findByRole('button', { name: /Model:.*GPT-4o Mini/ })).not.toBeNull();
    });
  });
  describe('when the agent runs on a gateway provider stored without its gateway prefix', () => {
    const openPicker = async () => {
      mockProviderRequests(Promise.resolve(), gatewayProviders);
      renderSwitcher({ provider: 'custom', model: 'custom-small' });
      fireEvent.click(await screen.findByRole('button', { name: /Model:.*Custom Small/ }));
      fireEvent.click(await screen.findByRole('button', { name: /^Model (?!settings)/ }));
      return screen.findByRole('listbox');
    };

    it("marks the agent's model as the default", async () => {
      const list = await openPicker();

      const option = within(list).getByRole('option', { name: /Custom Small/ });
      expect(within(option).getByText('Default')).not.toBeNull();
    });

    it("resets to the agent's model after another one is picked", async () => {
      const list = await openPicker();
      fireEvent.click(within(list).getByRole('option', { name: /Custom Large/ }));
      await screen.findByRole('button', { name: /Model:.*Custom Large/ });

      fireEvent.click(screen.getByRole('button', { name: /Model:.*Custom Large/ }));
      fireEvent.click(await screen.findByRole('button', { name: /^Model (?!settings)/ }));
      fireEvent.click(await screen.findByRole('option', { name: /Reset to the agent's model/ }));

      expect(await screen.findByRole('button', { name: /Model:.*Custom Small/ })).not.toBeNull();
    });
  });

  describe("when the picked model's provider has no key", () => {
    const renderAnthropic = async () => {
      mockProviderRequests(Promise.resolve(), missingKeyProviders);
      renderSwitcher({ provider: 'anthropic', model: 'claude-sonnet-4-5' });
      return screen.findByRole('button', { name: 'Model: Claude Sonnet 4.5' });
    };

    it('says which key to set under the chat, and the guide shows the .env line', async () => {
      await renderAnthropic();
      const notice = await screen.findByRole('status');
      expect(notice.textContent).toContain('Set ANTHROPIC_API_KEY to use Anthropic');

      fireEvent.click(within(notice).getByRole('button', { name: 'How to set it up?' }));

      const guide = await screen.findByRole('dialog', { name: 'Use your Anthropic key' });
      expect(
        within(guide)
          .getByRole('link', { name: /Open Anthropic/ })
          .getAttribute('href'),
      ).toBe('https://console.anthropic.com/settings/keys');
      expect(within(guide).getByText('ANTHROPIC_API_KEY')).toBeTruthy();
      expect(within(guide).getByRole('button', { name: 'Set it up' })).toBeTruthy();
    });

    it('lists the Mastra Gateway first, recommended, and its guide stops at the key', async () => {
      fireEvent.click(await renderAnthropic());
      fireEvent.click(await screen.findByRole('button', { name: /^Model (?!settings)/ }));
      const list = await screen.findByRole('listbox');
      // It opens filtered to the picked model's provider; "All" heads each provider's group.
      fireEvent.click(screen.getByRole('button', { name: 'All' }));
      expect(within(list).getByText('Recommended')).toBeTruthy();
      const pills = within(screen.getByRole('group', { name: 'Filter by provider' })).getAllByRole('button');
      expect(pills[1]?.getAttribute('aria-label')).toMatch(/^Mastra Gateway/);

      fireEvent.click(pills[1]);
      const notice = within(screen.getByRole('dialog')).getAllByRole('status')[0];
      expect(notice.textContent).toContain('Set MASTRA_GATEWAY_API_KEY to use the Gateway');
      fireEvent.click(within(notice).getByRole('button', { name: 'How to set it up?' }));

      const guide = await screen.findByRole('dialog', { name: 'Set up Mastra Gateway' });
      expect(
        within(guide)
          .getByRole('link', { name: /Open Mastra/ })
          .getAttribute('href'),
      ).toBe('https://projects.mastra.ai');
      expect(within(guide).queryByRole('button', { name: 'Set it up' })).toBeNull();
    });

    it('opens the guide from the notice while an admin has locked the picker', async () => {
      mockProviderRequests(Promise.resolve(), missingKeyProviders);
      server.use(
        http.get(`${BASE_URL}/api/editor/builder/settings`, () =>
          HttpResponse.json({ enabled: true, modelPolicy: { active: true, pickerVisible: false } }),
        ),
      );
      renderSwitcher({ provider: 'anthropic', model: 'claude-sonnet-4-5' });
      fireEvent.click(await screen.findByRole('button', { name: 'Model: Claude Sonnet 4.5' }));
      expect((await screen.findByRole('button', { name: 'Model Claude Sonnet 4.5' })).hasAttribute('disabled')).toBe(
        true,
      );

      fireEvent.click(within(await screen.findByRole('status')).getByRole('button', { name: 'How to set it up?' }));

      expect(await screen.findByRole('dialog', { name: 'Use your Anthropic key' })).toBeTruthy();
    });

    it("on Mastra Platform, links to the project's environment variables instead of .env", async () => {
      window.MASTRA_CLOUD_API_ENDPOINT = 'https://cloud.mastra.ai';
      window.MASTRA_ORGANIZATION_ID = 'org_1';
      window.MASTRA_PLATFORM_PROJECT_ID = 'proj_1';
      await renderAnthropic();

      fireEvent.click(within(await screen.findByRole('status')).getByRole('button', { name: 'How to set it up?' }));

      const guide = await screen.findByRole('dialog', { name: 'Use your Anthropic key' });
      expect(
        within(guide)
          .getByRole('link', { name: /Open environment variables/ })
          .getAttribute('href'),
      ).toBe('https://projects.mastra.ai/orgs/org_1/projects/proj_1/settings/environment-variables');
      expect(within(guide).queryByText('ANTHROPIC_API_KEY=')).toBeNull();
    });

    it('on Mastra Platform without a project to link to, the notice and the guide both stay on .env', async () => {
      window.MASTRA_CLOUD_API_ENDPOINT = 'https://cloud.mastra.ai';
      mockProviderRequests(Promise.resolve(), missingKeyProviders);
      renderSwitcher({ provider: 'mastra', model: 'openai/gpt-5-mini' });

      const notice = await screen.findByRole('status');
      expect(notice.textContent).toContain('Set MASTRA_GATEWAY_API_KEY to use the Gateway');
      fireEvent.click(within(notice).getByRole('button', { name: 'How to set it up?' }));

      const guide = await screen.findByRole('dialog', { name: 'Set up Mastra Gateway' });
      expect(within(guide).getByText('Add the key to .env')).toBeTruthy();
    });

    it('on Mastra Platform, names each variable a provider reads', async () => {
      window.MASTRA_CLOUD_API_ENDPOINT = 'https://cloud.mastra.ai';
      window.MASTRA_ORGANIZATION_ID = 'org_1';
      window.MASTRA_PLATFORM_PROJECT_ID = 'proj_1';
      mockProviderRequests(Promise.resolve(), severalKeysProviders);
      renderSwitcher({ provider: 'google', model: 'gemini-2.5-flash' });

      fireEvent.click(within(await screen.findByRole('status')).getByRole('button', { name: 'How to set it up?' }));

      const guide = await screen.findByRole('dialog', { name: 'Use your Google key' });
      expect(within(guide).getByText('GOOGLE_API_KEY')).toBeTruthy();
      expect(within(guide).getByText('GOOGLE_GENERATIVE_AI_API_KEY')).toBeTruthy();
    });
  });

  describe('Mastra Gateway credits', () => {
    const openPicker = async () => {
      renderSwitcher({ provider: 'mastra', model: 'openai/gpt-5-mini' });
      fireEvent.click(await screen.findByRole('button', { name: /^Model:/ }));
      return screen.findByRole('dialog');
    };

    it("warns in the picker that the Gateway has no credits left, linking to the gateway's add-credits page for the key's organization", async () => {
      mockProviderRequests(Promise.resolve(), gatewayOutOfCreditsProviders);

      const picker = await openPicker();

      expect(await within(picker).findByText('No Gateway credits left')).toBeTruthy();
      expect(within(picker).getByRole('link', { name: 'Add credits' }).getAttribute('href')).toBe(
        'https://projects.mastra.ai/add-credits/org_1',
      );
    });

    it("doesn't warn at $0 when the key runs on the organization's own provider keys", async () => {
      mockProviderRequests(Promise.resolve(), gatewayByokAtZeroProviders);

      const picker = await openPicker();

      await within(picker).findByRole('listbox');
      expect(within(picker).queryByText('No Gateway credits left')).toBeNull();
    });
  });
});

describe('when the ModelHub catalog defines reasoning levels', () => {
  it('uses catalog names without logos and persists the selected effort, resetting it when changing models', async () => {
    mockProviderRequests(Promise.resolve(), {
      providers: [
        {
          id: 'altflow',
          name: 'ModelHub',
          connected: true,
          envVar: 'TEST_KEY',
          models: ['seed-turbo', 'deepseek'],
          modelNames: { 'seed-turbo': '豆包 Seed 2.1 Turbo', deepseek: 'DeepSeek V4 Pro' },
          modelReasoning: {
            'seed-turbo': { defaultLevel: 'off', levels: ['off', 'low', 'medium', 'high'] },
            deepseek: { defaultLevel: 'high', levels: ['high'] },
          },
        },
      ],
    });
    renderSwitcher({ provider: 'altflow', model: 'seed-turbo' });
    const trigger = await screen.findByRole('button', { name: /Model:.*豆包 Seed 2.1 Turbo/ });
    expect(trigger.querySelector('img')).toBeNull();
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('button', { name: /Reasoning level/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'High' }));
    await waitFor(() =>
      expect(JSON.parse(screen.getByTestId('settings').textContent ?? '{}').modelSettings.providerOptions).toEqual({
        altflow: { reasoningLevel: 'high' },
      }),
    );
    cleanup();
    renderSwitcher({ provider: 'altflow', model: 'seed-turbo' });
    await waitFor(() => expect(screen.getByTestId('settings').textContent).toContain('\"reasoningLevel\":\"high\"'));
    fireEvent.click(screen.getByRole('button', { name: /Model:.*豆包 Seed 2.1 Turbo/ }));
    fireEvent.click(await screen.findByRole('button', { name: /^Model (?!settings)/ }));
    fireEvent.change(await screen.findByRole('combobox'), { target: { value: 'DeepSeek' } });
    const option = await screen.findByRole('option', { name: /DeepSeek V4 Pro/ });
    expect(option.querySelector('img')).toBeNull();
    fireEvent.click(option);
    fireEvent.click(await screen.findByRole('button', { name: /Model:.*DeepSeek V4 Pro/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Reasoning level/ }));
    expect(screen.queryByRole('option', { name: 'Off' })).toBeNull();
    expect(screen.getByRole('option', { name: 'High' }).getAttribute('aria-selected')).toBe('true');
  });
});

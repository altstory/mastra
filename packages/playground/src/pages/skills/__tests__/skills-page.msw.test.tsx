import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import Skills from '..';
import { skillsList, workspaceId, workspacesList } from './fixtures/skills-page';
import { adminSession, creatorSession } from '@/domains/account/__tests__/fixtures/session';
import { AccountContext } from '@/domains/account/account-context';
import type { AccountSession } from '@/domains/account/account-api';
import { server } from '@/test/msw-server';
import { renderWithProviders, TEST_BASE_URL } from '@/test/render';

const api = `${TEST_BASE_URL}/api/workspaces`;

const renderPage = (session: AccountSession) =>
  renderWithProviders(
    <AccountContext.Provider value={session}>
      <Skills />
    </AccountContext.Provider>,
    { router: true },
  );

describe('Skills page', () => {
  it('lists the skills of each workspace for an admin', async () => {
    server.use(
      http.get(api, () => HttpResponse.json(workspacesList)),
      http.get(`${api}/${workspaceId}/skills`, () => HttpResponse.json(skillsList)),
    );
    const { findByText, getByRole } = renderPage(adminSession);

    expect(await findByText('audience-analysis')).not.toBeNull();
    expect(await findByText('Write a live-action episode')).not.toBeNull();
    expect(getByRole('link', { name: 'mina-live-script' }).getAttribute('href')).toBe(
      `/workspaces/${workspaceId}/skills/mina-live-script`,
    );
  });

  it('denies non-admin accounts without requesting skills', async () => {
    let requested = false;
    server.use(
      http.get(api, () => HttpResponse.json(workspacesList)),
      http.get(`${api}/${workspaceId}/skills`, () => {
        requested = true;
        return HttpResponse.json(skillsList);
      }),
    );
    const { findByText } = renderPage(creatorSession);

    expect(await findByText(/permission to access skills/i)).not.toBeNull();
    expect(requested).toBe(false);
  });
});

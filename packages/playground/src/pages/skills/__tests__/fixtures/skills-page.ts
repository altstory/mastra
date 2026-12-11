import type { ListSkillsResponse, ListWorkspacesResponse } from '@mastra/client-js';

export const workspaceId = 'creator-workspace';

export const workspacesList: ListWorkspacesResponse = {
  workspaces: [
    {
      id: workspaceId,
      name: 'Creator workspace',
      status: 'ready',
      source: 'mastra',
      capabilities: {
        hasFilesystem: false,
        hasSandbox: false,
        canBM25: false,
        canVector: false,
        canHybrid: false,
        hasSkills: true,
      },
      safety: { readOnly: true },
    },
  ],
};

export const skillsList: ListSkillsResponse = {
  skills: [
    { name: 'audience-analysis', description: 'Analyze the audience', path: 'audience-analysis' },
    { name: 'mina-live-script', description: 'Write a live-action episode', path: 'mina-live-script' },
  ],
  isSkillsConfigured: true,
};

export const emptySkillsList: ListSkillsResponse = { skills: [], isSkillsConfigured: true };

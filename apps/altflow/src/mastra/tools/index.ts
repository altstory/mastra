import {
  createTavilyProvider,
  createDeepSeekSearchProvider,
  createWebSearchTool,
  createSessionSearchTool,
  createPresentTool,
} from '@mastra/altflow-tools';
import type { DeliveryService, SessionSearchService } from '@mastra/altflow-tools';
import {
  webFetchTool,
  submitPlanTool,
  taskWriteTool,
  taskUpdateTool,
  taskCompleteTool,
  taskCheckTool,
} from '@mastra/core/tools';
import type { ToolAction } from '@mastra/core/tools';
import type { ConversationFiles } from '../services/conversation-files';
import type { StoryLedgerStore } from '../services/story-ledger';
import { createBranchGraphTool } from './branch-graph';
import { creativeBriefTool } from './creative-brief';
import { createCreativeWorkTool } from './creative-work';
import { createCreatorQuestionTool } from './creator-question';
import { createDeliverInteractiveScriptTool } from './deliver-interactive-script';
import { createProjectStatusTool } from './project-status';
import type { ProjectFiles } from './project-status';
import { createSaveProjectDocumentTool } from './save-project-document';
import { createScriptGraphTool } from './script-analysis';
import { createStoryLedgerTools } from './story-ledger';
import { suggestRepliesTool } from './suggest-replies';
import { createValidateScriptFormatTool } from './validate-script-format';

export function createCreatorTools(options: {
  countText: ToolAction<any, any>;
  sessionSearch: SessionSearchService;
  delivery: DeliveryService;
  projectFiles: ProjectFiles &
    Pick<ConversationFiles, 'saveProjectDocument' | 'read' | 'snapshot' | 'remove'> &
    Partial<Pick<ConversationFiles, 'setPurpose'>>;
  storyLedger: StoryLedgerStore;
  env?: Record<string, string | undefined>;
}) {
  const env = options.env ?? process.env;
  const providerName = env.ALTFLOW_SEARCH_PROVIDER ?? 'tavily';
  const provider =
    providerName === 'tavily' && env.TAVILY_API_KEY
      ? createTavilyProvider({ apiKey: env.TAVILY_API_KEY, baseURL: env.TAVILY_SEARCH_URL })
      : providerName === 'deepseek' && env.DEEPSEEK_SEARCH_API_KEY
        ? createDeepSeekSearchProvider({ apiKey: env.DEEPSEEK_SEARCH_API_KEY, baseURL: env.DEEPSEEK_SEARCH_URL })
        : undefined;
  const tools = {
    countText: options.countText,
    web_fetch: webFetchTool,
    ask_user: createCreatorQuestionTool(options.projectFiles),
    suggest_replies: suggestRepliesTool,
    show_creative_brief: creativeBriefTool,
    show_creative_work: createCreativeWorkTool(options.projectFiles),
    submit_plan: submitPlanTool,
    task_write: taskWriteTool,
    task_update: taskUpdateTool,
    task_complete: taskCompleteTool,
    task_check: taskCheckTool,
    session_search: createSessionSearchTool({ service: options.sessionSearch }),
    present: createPresentTool({ service: options.delivery }),
    validate_script_format: createValidateScriptFormatTool(),
    project_status: createProjectStatusTool({ files: options.projectFiles, ledger: options.storyLedger }),
    save_project_document: createSaveProjectDocumentTool(options.projectFiles),
    analyze_script_graph: createScriptGraphTool(),
    show_branch_graph: createBranchGraphTool(),
    deliver_interactive_script: createDeliverInteractiveScriptTool(options.projectFiles),
    ...createStoryLedgerTools({ store: options.storyLedger, files: options.projectFiles }),
    ...(provider ? { web_search: createWebSearchTool({ provider }) } : {}),
  };
  return { tools, providerConfigured: Boolean(provider), providerName };
}

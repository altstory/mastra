/** Product models exposed by this Altflow deployment. */
export const conversationModels = ['qwen3.8-flash', 'qwen3.8-max', 'deepseek-v4.1-flash'] as const;
export const conversationModelRoutes = conversationModels.map(model => `altflow/${model}`);
export const defaultConversationModel = 'altflow/deepseek-v4.1-flash';
export const defaultReasoningLevel = 'medium';
export const defaultReasoningLevels: Record<string, string> = { 'deepseek-v4.1-flash': 'high' };

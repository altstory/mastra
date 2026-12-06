/** Every product model published by the ModelHub catalog is exposed; these patterns only bound the identifier shape. */
export const productModelId = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
export const productModelRoute = /^altflow\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
export const defaultConversationModel = 'altflow/deepseek-v4.1-flash';
export const defaultReasoningLevel = 'medium';
export const defaultReasoningLevels: Record<string, string> = { 'deepseek-v4.1-flash': 'high' };

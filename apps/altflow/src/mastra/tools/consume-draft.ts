import { applicationLogger } from '../application-log';
import type { ConversationFiles } from '../services/conversation-files';
import { filePath } from '../user-storage';

/**
 * After a draft has been saved into the project, remove the consumed copy so the file list shows one script.
 * Only files under /drafts/ are ever touched, and a failure never fails the calling tool.
 */
export async function consumeDraft(files: Pick<ConversationFiles, 'remove'>, owner: string, sourcePath?: string) {
  if (sourcePath === undefined) return;
  try {
    const path = filePath(sourcePath);
    if (!path.startsWith('/drafts/')) return;
    await files.remove(owner, path);
  } catch (error) {
    applicationLogger.warn('draft.cleanup.failed', {
      event: 'draft.cleanup.failed',
      outcome: 'failure',
      error_code: 'DRAFT_CLEANUP_FAILED',
      error_type: 'StorageError',
      error,
    });
  }
}

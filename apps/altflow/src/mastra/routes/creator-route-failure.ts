import { logRouteFailure } from '../application-log';
import { FileStorageError } from '../file-storage-error';

/** Maps a creator route failure to its response. Failures the client cannot explain itself
 * (storage 5xx and unexpected exceptions) get one log line with the error class, never file content. */
export function creatorRouteFailure(route: string, error: unknown, aborted = false) {
  if (error instanceof FileStorageError) {
    // Unreadable documents are logged too: they are rare and their cause names the converter's verdict.
    if (error.status >= 500 || error.code === 'DOCUMENT_UNREADABLE')
      logRouteFailure(route, error.status, error, error.code ?? 'FILE_STORAGE_FAILED');
    return {
      status: error.status,
      body: { error: 'File unavailable', message: error.message, ...(error.code ? { code: error.code } : {}) },
    };
  }
  if (!aborted) logRouteFailure(route, 503, error, 'CREATOR_ROUTE_FAILED');
  return { status: 503 as const, body: { error: 'Creator service unavailable' } };
}

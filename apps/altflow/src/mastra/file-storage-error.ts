/** Codes the web translates into its own wording; a message without a code stays a generic failure there. */
export type FileStorageErrorCode =
  | 'STORAGE_QUOTA_EXCEEDED'
  | 'DOCUMENT_UNREADABLE'
  | 'DOCUMENT_NO_TEXT'
  | 'DOCUMENT_BUSY';

export class FileStorageError extends Error {
  status: 400 | 404 | 409 | 413 | 503;
  constructor(
    message: string,
    status: 400 | 404 | 409 | 413 | 503 = 400,
    readonly code?: FileStorageErrorCode,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.status = status;
  }
}

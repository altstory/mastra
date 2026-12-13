import { FileStorageError } from '../file-storage-error';

/** Maps a creator route failure to its response. Failures the client cannot explain itself
 * (storage 5xx and unexpected exceptions) get one log line with the error class, never file content. */
export function creatorRouteFailure(route: string, error: unknown, aborted = false) {
  if (error instanceof FileStorageError) {
    // Unreadable documents are logged too: they are rare and their cause names the converter's verdict.
    if (error.status >= 500 || error.code === 'DOCUMENT_UNREADABLE') logRouteFailure(route, error.status, error);
    return {
      status: error.status,
      body: { error: 'File unavailable', message: error.message, ...(error.code ? { code: error.code } : {}) },
    };
  }
  if (!aborted) logRouteFailure(route, 503, error);
  return { status: 503 as const, body: { error: 'Creator service unavailable' } };
}

function logRouteFailure(route: string, status: number, error: unknown) {
  const describe = (value: unknown) => {
    if (!(value instanceof Error)) return { name: typeof value, message: String(value).slice(0, 300) };
    const code: unknown = Reflect.get(value, 'code');
    return {
      name: value.name,
      ...(typeof code === 'string' ? { code } : {}),
      message: value.message.slice(0, 300),
    };
  };
  console.error(
    '[altflow creator-gateway] route failed',
    JSON.stringify({
      route,
      status,
      ...describe(error),
      ...(error instanceof Error && error.cause !== undefined ? { cause: describe(error.cause) } : {}),
    }),
  );
}

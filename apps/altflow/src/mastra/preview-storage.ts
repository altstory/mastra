import { LibSQLStore } from '@mastra/libsql';

/**
 * 主库关闭 SQLite 内存映射（LibSQLStore 默认映射 128MB）。
 * 映射区读到被截短或 I/O 出错的页时，内核会给整个进程发 SIGBUS，JS 层捕获不到，
 * 所有进行中的对话一起中断。关闭后读写改走普通文件 I/O，只影响性能，不影响功能。
 */
export const PREVIEW_STORE_PRAGMAS = { mmapSize: 0 } as const;

/** 创作主库（会话、消息、工作流快照）。 */
export function createPreviewStore(url: string) {
  return new LibSQLStore({ id: 'preview-storage', url, localPragmas: PREVIEW_STORE_PRAGMAS });
}

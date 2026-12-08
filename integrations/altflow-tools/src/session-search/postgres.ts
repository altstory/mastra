import { TABLE_MESSAGES, TABLE_THREADS } from '@mastra/core/storage';
import { AltflowToolError } from '../policy';
import type { SessionSearchService } from './service';

export interface PostgresQueryable {
  query(config: { text: string; values: unknown[] }): Promise<{ rows: Record<string, unknown>[] }>;
}

/** Read-only adapter for Mastra PostgreSQL message storage. No DDL or secondary data copy. */
export class PostgresSessionSearch implements SessionSearchService {
  private readonly tables: { messages: string; threads: string };

  constructor(
    private readonly client: PostgresQueryable,
    schema: string,
    private readonly timeoutMs = 10_000,
  ) {
    if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error('Invalid session search schema');
    this.tables = { messages: `"${schema}"."${TABLE_MESSAGES}"`, threads: `"${schema}"."${TABLE_THREADS}"` };
  }

  async search({ resourceId, query, limit, signal }: Parameters<SessionSearchService['search']>[0]) {
    signal?.throwIfAborted();
    const text = `WITH authorized AS (
      SELECT m.id, m.thread_id, COALESCE(m."createdAtZ", m."createdAt" AT TIME ZONE 'UTC') AS created, t.title,
        CASE WHEN m.content IS JSON THEN
          CASE jsonb_typeof(m.content::jsonb)
            WHEN 'string' THEN m.content::jsonb #>> '{}'
            WHEN 'object' THEN CASE
              WHEN jsonb_typeof(m.content::jsonb -> 'parts') = 'array' THEN
                (SELECT string_agg(part ->> 'text', E'\\n' ORDER BY ord)
                  FROM jsonb_array_elements(m.content::jsonb -> 'parts') WITH ORDINALITY AS p(part, ord)
                  WHERE part ->> 'type' = 'text' AND jsonb_typeof(part -> 'text') = 'string')
              WHEN jsonb_typeof(m.content::jsonb -> 'content') = 'string' THEN m.content::jsonb ->> 'content'
              ELSE NULL END
            ELSE NULL END
          ELSE m.content END AS text
      FROM ${this.tables.messages} m JOIN ${this.tables.threads} t ON t.id = m.thread_id
      WHERE t."resourceId" = $1 AND (m."resourceId" = $1 OR m."resourceId" IS NULL)
        AND (m.role IN ('user', 'assistant') OR
          (m.role = 'signal' AND m.content IS JSON AND m.content::jsonb #>> '{metadata,signal,type}' = 'user'))
    ), hits AS (
      SELECT *, strpos(lower(text), lower($2)) AS position FROM authorized
    ), ranked AS (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY thread_id ORDER BY created DESC, id DESC) AS rank
      FROM hits WHERE position > 0
    ) SELECT thread_id, substr(title, 1, 300) AS title, id,
        substr(text, GREATEST(1, position - 100), 500) AS snippet, created
      FROM ranked WHERE rank = 1 ORDER BY created DESC, thread_id ASC LIMIT $3`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new AltflowToolError('SESSION_SEARCH_TIMEOUT', 'Conversation search timed out.')),
        this.timeoutMs,
      );
    });
    try {
      const result = await Promise.race([
        this.client.query({ text, values: [resourceId, query, limit + 1] }),
        timeout,
      ]);
      signal?.throwIfAborted();
      return {
        results: result.rows.slice(0, limit).map(row => ({
          threadId: String(row.thread_id),
          title: String(row.title ?? ''),
          messageId: String(row.id),
          snippet: String(row.snippet),
          createdAt: row.created instanceof Date ? row.created.toISOString() : String(row.created),
        })),
        truncated: result.rows.length > limit,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

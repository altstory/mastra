import { contentDatabaseUrl } from '../src/mastra/content-storage.ts';
import './environment.mjs';

if (!contentDatabaseUrl()) throw new Error('Set ALTFLOW_DATABASE_URL to publish skills and knowledge to PostgreSQL');

await import('./prepare-references.mjs');

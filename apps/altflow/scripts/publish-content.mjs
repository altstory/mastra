// Uploads skills/ and knowledge/library/ as an immutable bundle to OSS and moves the `current.json` pointer.
// Running services pick it up without a redeploy. Run: node --import tsx scripts/publish-content.mjs
import OSS from 'ali-oss';
import { fileURLToPath } from 'node:url';
import { ossBackupObjects } from '../src/mastra/backup/objects.ts';
import { publishContent } from '../src/mastra/content-sync.ts';
import './environment.mjs';

const prefix = process.env.ALTFLOW_CONTENT_PREFIX;
if (!prefix) throw new Error('Set ALTFLOW_CONTENT_PREFIX');
if (!process.env.ALTFLOW_OSS_ACCESS_KEY_ID || !process.env.ALTFLOW_OSS_ACCESS_KEY_SECRET) {
  throw new Error('Set ALTFLOW_OSS_ACCESS_KEY_ID and ALTFLOW_OSS_ACCESS_KEY_SECRET');
}
const client = new OSS({
  accessKeyId: process.env.ALTFLOW_OSS_ACCESS_KEY_ID,
  accessKeySecret: process.env.ALTFLOW_OSS_ACCESS_KEY_SECRET,
  region: process.env.ALTFLOW_OSS_REGION ?? 'oss-cn-beijing',
  bucket: process.env.ALTFLOW_OSS_BUCKET ?? 'altflow-harness',
  endpoint: process.env.ALTFLOW_OSS_ENDPOINT ?? 'https://oss-cn-beijing.aliyuncs.com',
  authorizationV4: true,
  timeout: 30000,
});
const root = fileURLToPath(new URL('..', import.meta.url));
const pointer = await publishContent({ root, prefix, objects: ossBackupObjects(client) });
console.log(`published ${pointer.version} -> ${pointer.key}`);

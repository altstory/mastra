import { RedisServerCache } from '@mastra/redis';
import { RedisStreamsPubSub } from '@mastra/redis-streams';
import { Redis } from 'ioredis';

export function sharedMessaging(
  env: NodeJS.ProcessEnv = process.env,
  connect: (url: string) => Redis = url => new Redis(url),
) {
  const url = env.ALTFLOW_REDIS_URL?.trim();
  if (!url) return {};
  if (!/^rediss?:\/\//.test(url)) throw new Error('ALTFLOW_REDIS_URL must start with redis:// or rediss://');
  const keyPrefix = env.ALTFLOW_REDIS_KEY_PREFIX?.trim();
  if (!keyPrefix) throw new Error('ALTFLOW_REDIS_KEY_PREFIX is required when ALTFLOW_REDIS_URL is set');
  return {
    pubsub: new RedisStreamsPubSub({ url, keyPrefix }),
    cache: new RedisServerCache({ client: connect(url) }, { keyPrefix: `${keyPrefix}:cache:` }),
  };
}

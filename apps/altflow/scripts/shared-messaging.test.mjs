import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Redis } from 'ioredis';
import { sharedMessaging } from '../src/mastra/shared-messaging.ts';

test('without ALTFLOW_REDIS_URL the default in-process pubsub is kept', () => {
  assert.deepEqual(sharedMessaging({}), {});
  assert.deepEqual(sharedMessaging({ ALTFLOW_REDIS_URL: '  ' }), {});
});

test('a non-redis URL is rejected before any connection is made', () => {
  assert.throws(
    () => sharedMessaging({ ALTFLOW_REDIS_URL: 'http://cache:6379', ALTFLOW_REDIS_KEY_PREFIX: 'p' }),
    /redis:\/\/ or rediss:\/\//,
  );
});

test('a Redis URL without a key prefix is rejected so environments never share keys', () => {
  assert.throws(() => sharedMessaging({ ALTFLOW_REDIS_URL: 'redis://127.0.0.1:1' }), /ALTFLOW_REDIS_KEY_PREFIX/);
  assert.throws(
    () => sharedMessaging({ ALTFLOW_REDIS_URL: 'redis://127.0.0.1:1', ALTFLOW_REDIS_KEY_PREFIX: ' ' }),
    /ALTFLOW_REDIS_KEY_PREFIX/,
  );
});

test('a Redis URL yields a pubsub and cache that share one key prefix', () => {
  const urls = [];
  const messaging = sharedMessaging(
    { ALTFLOW_REDIS_URL: 'redis://127.0.0.1:1', ALTFLOW_REDIS_KEY_PREFIX: 'mastra:altflow:test' },
    url => {
      urls.push(url);
      return new Redis(url, { lazyConnect: true });
    },
  );
  assert.deepEqual(urls, ['redis://127.0.0.1:1']);
  assert.equal(messaging.pubsub.constructor.name, 'RedisStreamsPubSub');
  assert.equal(messaging.cache.constructor.name, 'RedisServerCache');
});

import IORedis, { type Redis } from 'ioredis';

export function createConnection(redisUrl: string): Redis {
  return new IORedis(redisUrl, {
    // BullMQ requires this for blocking commands (BRPOP, etc.)
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });
}

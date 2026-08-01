import { Global, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { loadConfig } from '@scandrix/config';
import { QUEUE_NAMES } from './queue.constants';
import { QueueProducerService } from './queue-producer.service';

const config = loadConfig();
const redisUrl = new URL(config.REDIS_URL);

@Global()
@Module({
  imports: [
    BullModule.forRoot({
      connection: {
        host: redisUrl.hostname,
        port: Number(redisUrl.port || 6379),
        password: redisUrl.password || undefined,
      },
    }),
    BullModule.registerQueue(
      { name: QUEUE_NAMES.REPO_CLONE },
      { name: QUEUE_NAMES.REPO_SCAN },
      { name: QUEUE_NAMES.REPO_PARSE },
      { name: QUEUE_NAMES.DB_INSPECT },
      { name: QUEUE_NAMES.DRIFT_DETECT },
      { name: QUEUE_NAMES.QUERY_ANALYZE },
      { name: QUEUE_NAMES.OPTIMIZE },
      { name: QUEUE_NAMES.QUERY_EXECUTE },
    ),
  ],
  providers: [QueueProducerService],
  exports: [BullModule, QueueProducerService],
})
export class QueueModule {}

import { Module } from '@nestjs/common';
import { AiProviderModule } from './ai-provider.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { ColumnSampleService } from './column-sample.service';

@Module({
  imports: [AiProviderModule],
  controllers: [AiController],
  providers: [AiService, ColumnSampleService],
  exports: [AiService],
})
export class AiModule {}

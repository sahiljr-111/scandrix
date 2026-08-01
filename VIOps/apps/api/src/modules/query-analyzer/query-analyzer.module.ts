import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { ChunkPlannerService } from './chunk-planner.service';
import { LiveSchemaService } from './live-schema.service';
import { NlToSqlService } from './nl-to-sql.service';
import { QueryAnalyzerController } from './query-analyzer.controller';
import { QueryAnalyzerService } from './query-analyzer.service';
import { ScheduleSlotService } from './schedule-slot.service';

@Module({
  imports: [AiModule],
  controllers: [QueryAnalyzerController],
  providers: [
    QueryAnalyzerService,
    NlToSqlService,
    LiveSchemaService,
    ScheduleSlotService,
    ChunkPlannerService,
  ],
  exports: [QueryAnalyzerService],
})
export class QueryAnalyzerModule {}

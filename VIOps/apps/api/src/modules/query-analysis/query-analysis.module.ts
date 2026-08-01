import { Module } from '@nestjs/common';
import { ScansModule } from '../scans/scans.module';
import { QueryAnalysisController } from './query-analysis.controller';
import { QueryAnalysisService } from './query-analysis.service';

@Module({
  imports: [ScansModule],
  controllers: [QueryAnalysisController],
  providers: [QueryAnalysisService],
  exports: [QueryAnalysisService],
})
export class QueryAnalysisModule {}

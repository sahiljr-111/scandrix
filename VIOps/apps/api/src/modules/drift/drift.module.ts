import { Module } from '@nestjs/common';
import { ScansModule } from '../scans/scans.module';
import { DriftController } from './drift.controller';
import { DriftService } from './drift.service';

@Module({
  imports: [ScansModule],
  controllers: [DriftController],
  providers: [DriftService],
  exports: [DriftService],
})
export class DriftModule {}

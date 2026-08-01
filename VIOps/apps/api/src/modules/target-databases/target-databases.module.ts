import { Module } from '@nestjs/common';
import { RepositoriesModule } from '../repositories/repositories.module';
import {
  DatabasesController,
  RepositoryDatabasesController,
} from './target-databases.controller';
import { TargetDatabasesService } from './target-databases.service';

@Module({
  imports: [RepositoriesModule],
  controllers: [DatabasesController, RepositoryDatabasesController],
  providers: [TargetDatabasesService],
  exports: [TargetDatabasesService],
})
export class TargetDatabasesModule {}

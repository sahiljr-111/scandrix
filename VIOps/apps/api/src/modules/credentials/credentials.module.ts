import { Global, Module } from '@nestjs/common';
import { CredentialStoreService } from './credential-store.service';

@Global()
@Module({
  providers: [CredentialStoreService],
  exports: [CredentialStoreService],
})
export class CredentialsModule {}

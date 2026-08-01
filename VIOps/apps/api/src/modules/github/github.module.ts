import { Global, Module } from '@nestjs/common';
import { GitHubService } from './github.service';
import { GitHubAuthFactory } from './github-auth.factory';
import { PatGitHubAuthProvider } from './pat-auth.provider';
import { GitHubAppAuthProvider } from './github-app-auth.provider';

@Global()
@Module({
  providers: [GitHubService, GitHubAuthFactory, PatGitHubAuthProvider, GitHubAppAuthProvider],
  exports: [GitHubService, GitHubAuthFactory],
})
export class GithubModule {}

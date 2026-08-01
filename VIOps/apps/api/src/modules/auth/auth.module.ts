import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { loadConfig } from '@scandrix/config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { RepoAccessService } from './repo-access.service';
import { TotpService } from './totp.service';

@Global()
@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      useFactory: () => {
        const cfg = loadConfig();
        return {
          secret: cfg.SESSION_JWT_SECRET,
          signOptions: { expiresIn: `${cfg.SESSION_TTL_HOURS}h` },
        };
      },
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtStrategy, RepoAccessService, TotpService],
  exports: [AuthService, RepoAccessService, TotpService],
})
export class AuthModule {}

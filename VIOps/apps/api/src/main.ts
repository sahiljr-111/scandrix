import 'reflect-metadata';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { Logger } from 'nestjs-pino';
import { loadConfig } from '@scandrix/config';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';

async function bootstrap() {
  const config = loadConfig();

  const app = await NestFactory.create(AppModule, {
    bufferLogs: true,
    rawBody: true, // required for GitHub webhook HMAC verification
  });
  app.useLogger(app.get(Logger));

  // Security headers BEFORE any route handling: X-Content-Type-Options,
  // X-Frame-Options=DENY, Strict-Transport-Security (in prod), etc. We
  // disable Helmet's contentSecurityPolicy because the API only serves
  // JSON — there's no HTML page where a CSP would meaningfully apply —
  // and crossOriginResourcePolicy because the web app on a different port
  // (dev) or subdomain (prod) needs to read JSON responses.
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: false,
    }),
  );

  // Parse the session cookie BEFORE anything else reads `req.cookies`. The
  // JwtStrategy pulls the token from `req.cookies[SESSION_COOKIE_NAME]`.
  app.use(cookieParser());

  // CORS allow-list driven by CORS_ORIGINS env. Each origin must match
  // exactly — no wildcard suffixes. Credentialed requests require an explicit
  // origin (the spec forbids `*` when credentials are involved), so we don't
  // even try the "reflect anything" shortcut from Phase 1.
  const allowedOrigins = config.CORS_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  app.enableCors({
    credentials: true,
    origin: (origin, cb) => {
      // No Origin header means a same-origin call or a server-to-server hit;
      // allow either rather than block legitimate health probes.
      if (!origin) return cb(null, true);
      if (allowedOrigins.includes(origin)) return cb(null, true);
      cb(new Error(`Origin not allowed by CORS: ${origin}`), false);
    },
  });

  app.setGlobalPrefix('api/v1');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
    }),
  );
  app.useGlobalFilters(new HttpExceptionFilter());

  app.enableShutdownHooks();

  await app.listen(config.API_PORT, config.API_HOST);
  const logger = app.get(Logger);
  logger.log(`Scandrix API listening on http://${config.API_HOST}:${config.API_PORT}/api/v1`);
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('Fatal bootstrap error:', err);
  process.exit(1);
});

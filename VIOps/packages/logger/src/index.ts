import { pino, type Logger, type LoggerOptions } from 'pino';

export type { Logger };

export interface CreateLoggerOptions {
  name: string;
  level?: 'debug' | 'info' | 'warn' | 'error';
  pretty?: boolean;
  base?: Record<string, unknown>;
}

export function createLogger(options: CreateLoggerOptions): Logger {
  const { name, level = 'info', pretty = process.env.NODE_ENV !== 'production', base } = options;

  const config: LoggerOptions = {
    name,
    level,
    base: {
      service: name,
      env: process.env.NODE_ENV ?? 'development',
      ...base,
    },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        '*.patToken',
        '*.password',
        '*.token',
        '*.secret',
        'authCredentialRef',
      ],
      censor: '[REDACTED]',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  };

  if (pretty) {
    config.transport = {
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'SYS:HH:MM:ss.l',
        ignore: 'pid,hostname,service,env',
        messageFormat: '[{service}] {msg}',
      },
    };
  }

  return pino(config);
}

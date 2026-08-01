import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

interface ErrorBody {
  statusCode: number;
  message: string;
  code: string;
  details?: unknown;
  path: string;
  timestamp: string;
}

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const { statusCode, message, code, details } = normalize(exception);

    const body: ErrorBody = {
      statusCode,
      message,
      code,
      ...(details !== undefined ? { details } : {}),
      path: request.url,
      timestamp: new Date().toISOString(),
    };

    if (statusCode >= 500) {
      this.logger.error({ err: exception, path: request.url }, message);
    }

    response.status(statusCode).json(body);
  }
}

function normalize(exception: unknown): {
  statusCode: number;
  message: string;
  code: string;
  details?: unknown;
} {
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const res = exception.getResponse();
    if (typeof res === 'string') {
      return { statusCode: status, message: res, code: HttpStatus[status] ?? 'HTTP_ERROR' };
    }
    const payload = res as Record<string, unknown>;
    return {
      statusCode: status,
      message: (payload.message as string | undefined) ?? exception.message,
      code:
        (payload.error as string | undefined)?.toUpperCase().replace(/\s+/g, '_') ??
        HttpStatus[status] ??
        'HTTP_ERROR',
      details: payload.details,
    };
  }

  if (exception instanceof Error) {
    return {
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: exception.message,
      code: 'INTERNAL_SERVER_ERROR',
    };
  }

  return {
    statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
    message: 'Unknown error',
    code: 'INTERNAL_SERVER_ERROR',
  };
}

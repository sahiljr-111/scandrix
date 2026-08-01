import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
  RawBodyRequest,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { loadConfig } from '@scandrix/config';
import { Public } from '../auth/decorators/public.decorator';

/**
 * Phase 1: signature verification + acknowledged-but-no-op handler.
 *
 * Wire-up plan (later phase):
 *   - X-GitHub-Event: 'push' → enqueue scan for repository matching the payload
 *   - X-GitHub-Event: 'pull_request' (opened, synchronize) → enqueue scan
 *   - Map sender/installation to a Repository row before enqueuing
 *
 * Authenticated NOT via JWT but via the X-Hub-Signature-256 HMAC — so we opt
 * the whole controller out of the global JWT guard with @Public().
 */
@Public()
@Controller('webhooks/github')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);
  private readonly secret: string | undefined;

  constructor() {
    this.secret = loadConfig().GITHUB_WEBHOOK_SECRET;
  }

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async handle(
    @Headers('x-github-event') event: string | undefined,
    @Headers('x-hub-signature-256') signature: string | undefined,
    @Req() req: RawBodyRequest<Request>,
    @Body() body: unknown,
  ) {
    if (!event) throw new BadRequestException('Missing X-GitHub-Event header.');

    if (this.secret) {
      if (!signature) throw new UnauthorizedException('Missing signature.');
      const raw = req.rawBody;
      if (!raw) {
        throw new BadRequestException(
          'Raw body required for signature verification. Enable rawBody in main.ts.',
        );
      }
      if (!verifySignature(raw, signature, this.secret)) {
        throw new UnauthorizedException('Invalid signature.');
      }
    }

    this.logger.log(`Received GitHub webhook event=${event} (acknowledged; no scan triggered in Phase 1).`);
    return { accepted: true, event, deferred: 'Phase 1 acknowledges webhooks without auto-scanning.' };
    // body is intentionally ignored until later-phase routing is wired up
    void body;
  }
}

function verifySignature(raw: Buffer, signature: string, secret: string): boolean {
  const expected = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
  const expectedBuf = Buffer.from(expected);
  const signedBuf = Buffer.from(signature);
  if (expectedBuf.length !== signedBuf.length) return false;
  return timingSafeEqual(expectedBuf, signedBuf);
}

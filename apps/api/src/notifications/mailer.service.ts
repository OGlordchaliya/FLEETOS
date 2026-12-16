import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createConnection } from 'node:net';
import { sanitizeConnectionErrorMessage } from '../queues/queue.config';

export interface TransactionalEmailInput {
  to: string;
  subject: string;
  textBody: string;
}

export interface EmailSendResult {
  sent: boolean;
  status: 'sent' | 'not_configured' | 'failed';
  detail: string;
}

const CRLF_REGEX = /[\r\n]/;

function assertSafeEmailHeader(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed || CRLF_REGEX.test(trimmed)) {
    throw new BadRequestException(`Invalid email ${fieldName} header value.`);
  }
  return trimmed;
}

/**
 * Dependency-free transactional SMTP/Mailpit adapter (K-01).
 * Never claims email delivery succeeded when SMTP_HOST is unconfigured.
 */
@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);

  isConfigured(): boolean {
    return Boolean(process.env.SMTP_HOST?.trim());
  }

  async sendTransactionalEmail(input: TransactionalEmailInput): Promise<EmailSendResult> {
    const to = assertSafeEmailHeader(input.to, 'to');
    const subject = assertSafeEmailHeader(input.subject, 'subject');
    const host = process.env.SMTP_HOST?.trim();
    const port = Number(process.env.SMTP_PORT ?? 1025);
    const from = assertSafeEmailHeader(
      process.env.EMAIL_FROM?.trim() || 'no-reply@fleetos.local',
      'from',
    );

    if (!host) {
      return {
        sent: false,
        status: 'not_configured',
        detail: 'SMTP_HOST is not configured; email was not dispatched.',
      };
    }

    try {
      await this.transmitSimpleSmtp(host, Number.isFinite(port) ? port : 1025, from, to, subject, input.textBody);
      return {
        sent: true,
        status: 'sent',
        detail: 'Transactional email handed off to SMTP relay.',
      };
    } catch (err) {
      const safeMsg = sanitizeConnectionErrorMessage(err);
      this.logger.warn(`SMTP relay error: ${safeMsg}`);
      return {
        sent: false,
        status: 'failed',
        detail: `SMTP relay failed: ${safeMsg}`,
      };
    }
  }

  private transmitSimpleSmtp(
    host: string,
    port: number,
    from: string,
    to: string,
    subject: string,
    textBody: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = createConnection({ host, port });
      const commands = [
        `EHLO fleetos.local\r\n`,
        `MAIL FROM:<${from}>\r\n`,
        `RCPT TO:<${to}>\r\n`,
        `DATA\r\n`,
        `From: ${from}\r\nTo: ${to}\r\nSubject: ${subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${textBody.replace(/\r?\n\./g, '\r\n..')}\r\n.\r\n`,
        `QUIT\r\n`,
      ];
      let step = 0;
      let settled = false;

      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (err) reject(err);
        else resolve();
      };

      socket.setTimeout(5_000);
      socket.on('timeout', () => done(new Error('SMTP connection timed out')));
      socket.on('error', (err) => done(err));
      socket.on('data', (buf) => {
        const line = buf.toString('utf8');
        if (/^[45]\d\d/.test(line.trim())) {
          done(new Error(`SMTP rejected command: ${line.trim().slice(0, 100)}`));
          return;
        }
        if (step < commands.length) {
          socket.write(commands[step]!);
          step += 1;
        } else {
          done();
        }
      });
    });
  }
}

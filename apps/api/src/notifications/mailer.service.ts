import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { createConnection, type Socket } from 'node:net';
import { connect as connectTls, type TLSSocket } from 'node:tls';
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

interface SmtpSettings {
  host: string;
  port: number;
  secure: boolean;
  allowInsecure: boolean;
  user?: string;
  pass?: string;
  from: string;
  timeoutMs: number;
}

const CRLF_REGEX = /[\r\n]/;

function assertSafeEmailHeader(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed || CRLF_REGEX.test(trimmed)) {
    throw new BadRequestException(`Invalid email ${fieldName} header value.`);
  }
  return trimmed;
}

function readSmtpSettings(from: string): SmtpSettings | null {
  const host = process.env.SMTP_HOST?.trim();
  if (!host) return null;
  const parsedPort = Number(process.env.SMTP_PORT ?? 1025);
  const port = Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? Math.trunc(parsedPort) : 1025;
  const secure = process.env.SMTP_SECURE === 'true' || port === 465;
  const allowInsecure =
    process.env.SMTP_ALLOW_INSECURE === 'true' ||
    (process.env.NODE_ENV ?? 'development').toLowerCase() !== 'production';
  const user = process.env.SMTP_USER?.trim() || undefined;
  const pass = process.env.SMTP_PASS || undefined;
  const parsedTimeout = Number(process.env.SMTP_TIMEOUT_MS ?? 8_000);
  const timeoutMs = Number.isFinite(parsedTimeout)
    ? Math.min(Math.max(Math.trunc(parsedTimeout), 1_000), 30_000)
    : 8_000;
  return { host, port, secure, allowInsecure, user, pass, from, timeoutMs };
}

class SmtpProtocolClient {
  private buffer = '';
  private queue: Array<{
    resolve: (reply: { code: number; lines: string[] }) => void;
    reject: (err: Error) => void;
  }> = [];
  private lines: string[] = [];
  private closed = false;
  private failure: Error | null = null;

  constructor(private socket: Socket | TLSSocket, private readonly timeoutMs: number) {
    this.attachSocket(socket);
  }

  private attachSocket(sock: Socket | TLSSocket): void {
    sock.setTimeout(this.timeoutMs);
    sock.on('timeout', () => this.fail(new Error('SMTP connection timed out')));
    sock.on('error', (err) => this.fail(err));
    sock.on('close', () => {
      if (!this.closed) {
        this.fail(new Error('SMTP connection closed unexpectedly'));
      }
    });
    sock.on('data', (chunk: Buffer | string) => {
      this.buffer += chunk.toString('utf8');
      this.drainBuffer();
    });
  }

  private drainBuffer(): void {
    while (true) {
      const idx = this.buffer.indexOf('\n');
      if (idx < 0) break;
      const line = this.buffer.slice(0, idx).replace(/\r$/, '');
      this.buffer = this.buffer.slice(idx + 1);
      if (line.length === 0) continue;
      this.lines.push(line);

      // RFC 5321: multi-line replies use `NNN-`, final line uses `NNN ` (or bare `NNN`).
      const match = /^(\d{3})([ -]|$)/.exec(line);
      if (match && match[2] !== '-') {
        const reply = { code: Number(match[1]), lines: this.lines };
        this.lines = [];
        const pending = this.queue.shift();
        if (pending) {
          pending.resolve(reply);
        }
      }
    }
  }

  private fail(err: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.failure = err;
    while (this.queue.length > 0) {
      this.queue.shift()!.reject(err);
    }
    this.socket.destroy();
  }

  readReply(): Promise<{ code: number; lines: string[] }> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.queue.push({ resolve, reject });
    });
  }

  async command(line: string, expectedCodes: number[]): Promise<{ code: number; lines: string[] }> {
    if (this.failure) throw this.failure;
    const replyPromise = this.readReply();
    this.socket.write(`${line}\r\n`);
    const reply = await replyPromise;
    if (!expectedCodes.includes(reply.code)) {
      throw new Error(`SMTP rejected command with ${reply.code}: ${reply.lines.join(' ').slice(0, 120)}`);
    }
    return reply;
  }

  async upgradeToTls(servername: string): Promise<void> {
    this.socket.removeAllListeners('data');
    this.socket.removeAllListeners('timeout');
    this.socket.removeAllListeners('error');
    this.socket.removeAllListeners('close');

    const tlsSocket = await new Promise<TLSSocket>((resolve, reject) => {
      const upgraded = connectTls({
        socket: this.socket as Socket,
        servername,
        rejectUnauthorized: true,
      });
      upgraded.once('secureConnect', () => resolve(upgraded));
      upgraded.once('error', (err) => reject(err));
      upgraded.setTimeout(this.timeoutMs, () => {
        upgraded.destroy();
        reject(new Error('SMTP STARTTLS handshake timed out'));
      });
    });

    this.socket = tlsSocket;
    this.attachSocket(tlsSocket);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.socket.destroy();
  }
}

/**
 * Dependency-free RFC 5321 / 3207 (STARTTLS) / 4954 (AUTH) SMTP adapter (K-01 / AUDIT-NEW-06).
 * Never claims delivery succeeded when SMTP_HOST is unconfigured and fails closed against cleartext
 * credential/token transport in production unless SMTP_ALLOW_INSECURE=true.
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
    const from = assertSafeEmailHeader(
      process.env.EMAIL_FROM?.trim() || 'no-reply@fleetos.local',
      'from',
    );
    const settings = readSmtpSettings(from);
    if (!settings) {
      return {
        sent: false,
        status: 'not_configured',
        detail: 'SMTP_HOST is not configured; email was not dispatched.',
      };
    }

    try {
      await this.transmitSmtp(settings, to, subject, input.textBody);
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

  private async transmitSmtp(
    settings: SmtpSettings,
    to: string,
    subject: string,
    textBody: string,
  ): Promise<void> {
    const rawSocket = settings.secure
      ? connectTls({
          host: settings.host,
          port: settings.port,
          servername: settings.host,
          rejectUnauthorized: true,
        })
      : createConnection({ host: settings.host, port: settings.port });

    const client = new SmtpProtocolClient(rawSocket, settings.timeoutMs);
    let encrypted = settings.secure;
    try {
      const greeting = await client.readReply();
      if (greeting.code !== 220) {
        throw new Error(`Unexpected SMTP greeting: ${greeting.code}`);
      }

      let ehlo = await client.command('EHLO fleetos.local', [250]);
      const supportsStartTls = ehlo.lines.some((line) => /\bSTARTTLS\b/i.test(line));

      if (!encrypted && supportsStartTls) {
        await client.command('STARTTLS', [220]);
        await client.upgradeToTls(settings.host);
        encrypted = true;
        ehlo = await client.command('EHLO fleetos.local', [250]);
      }

      if (!encrypted && !settings.allowInsecure) {
        throw new Error(
          'SMTP relay does not offer TLS/STARTTLS; refusing cleartext email in production.',
        );
      }

      if (settings.user && settings.pass) {
        const supportsPlain = ehlo.lines.some((line) => /\bAUTH\b.*\bPLAIN\b/i.test(line));
        const supportsLogin = ehlo.lines.some((line) => /\bAUTH\b.*\bLOGIN\b/i.test(line));
        if (!encrypted && !settings.allowInsecure) {
          throw new Error('Refusing SMTP AUTH over unencrypted connection.');
        }
        if (supportsPlain || !supportsLogin) {
          const authToken = Buffer.from(`\0${settings.user}\0${settings.pass}`, 'utf8').toString('base64');
          await client.command(`AUTH PLAIN ${authToken}`, [235]);
        } else {
          await client.command('AUTH LOGIN', [334]);
          await client.command(Buffer.from(settings.user, 'utf8').toString('base64'), [334]);
          await client.command(Buffer.from(settings.pass, 'utf8').toString('base64'), [235]);
        }
      }

      await client.command(`MAIL FROM:<${settings.from}>`, [250]);
      await client.command(`RCPT TO:<${to}>`, [250, 251]);
      await client.command('DATA', [354]);

      const stuffedBody = textBody.replace(/\r?\n\./g, '\r\n..');
      const message = [
        `From: ${settings.from}`,
        `To: ${to}`,
        `Subject: ${subject}`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=utf-8',
        '',
        stuffedBody,
        '.',
      ].join('\r\n');
      await client.command(message, [250]);
      await client.command('QUIT', [221, 250]).catch(() => undefined);
    } finally {
      client.close();
    }
  }
}

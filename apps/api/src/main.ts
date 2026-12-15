import 'reflect-metadata';
import { ValidationPipe, type RawBodyRequest, type WebSocketAdapter } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { json, urlencoded, type Request, type Response } from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { getSecurityConfig } from './common/config/security.config';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { RedisIoAdapter } from './queues/redis-io.adapter';
import { RedisService } from './queues/redis.service';

export const WEBHOOK_BODY_LIMIT = '256kb';

export function captureRawRequestBody(
  req: RawBodyRequest<Request>,
  _res: Response,
  buf: Buffer,
): void {
  if (buf.length > 0) {
    req.rawBody = buf;
  }
}

async function bootstrap(): Promise<void> {
  // Validate critical security configuration before binding network listeners.
  const security = getSecurityConfig();

  const app = await NestFactory.create(AppModule, { rawBody: true });

  app.use(helmet());
  app.use(cookieParser());
  // Enforce tighter body size limit + exact raw byte capture on telemetry webhooks before global parser.
  app.use('/api/v1/gps/webhooks', json({ limit: WEBHOOK_BODY_LIMIT, verify: captureRawRequestBody }));
  app.use(json({ limit: '1mb', verify: captureRawRequestBody }));
  app.use(urlencoded({ extended: true, limit: '1mb' }));

  const corsOrigin = process.env.CORS_ORIGIN?.trim() || 'http://localhost:3000';
  const corsOrigins = corsOrigin
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (security.isProduction && corsOrigins.includes('*')) {
    throw new Error(
      'Security configuration error: CORS_ORIGIN cannot include "*" when credentials are enabled in production.',
    );
  }
  app.enableCors({
    origin: corsOrigins,
    credentials: true,
  });

  app.setGlobalPrefix('api/v1');

  app.useGlobalFilters(new AllExceptionsFilter());

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  if (!security.isProduction) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('FleetOS API')
      .setDescription('Multi-tenant Fleet Management SaaS Platform REST API')
      .setVersion('1.0.0')
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
  }

  const port = Number(process.env.API_PORT ?? 4000);
  const redisService = app.get(RedisService, { strict: false });
  if (redisService?.isConfigured()) {
    const redisIoAdapter = new RedisIoAdapter(app, redisService);
    await redisIoAdapter.connectToRedis();
    app.useWebSocketAdapter(redisIoAdapter as unknown as WebSocketAdapter);
  }
  app.enableShutdownHooks();
  await app.listen(port);
}

if (require.main === module) {
  void bootstrap();
}

import { BadRequestException } from '@nestjs/common';
import {
  createSign,
  generateKeyPairSync,
  type KeyObject,
  X509Certificate,
} from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection, createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as createTlsConnection } from 'node:tls';
import { IngestProtocol, TelemetryDataSource } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { TcpTelemetryGateway } from '../../src/gps/adapters/tcp-telemetry-gateway';
import { TcpTelemetryService } from '../../src/gps/tcp-telemetry.service';
import type { PrismaService } from '../../src/prisma/prisma.service';
import type { TelemetryQueueService } from '../../src/queues/telemetry-queue.service';
import type { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import {
  buildTeltonikaRecordAck,
  computeTeltonikaCrc16Ibm,
  isValidImei,
  parseTeltonikaImeiHandshake,
  TELTONIKA_CODEC_8,
  TELTONIKA_CODEC_8E,
  TeltonikaCodec8ProtocolAdapter,
} from '../../src/gps/adapters/teltonika-codec8.adapter';
import type { RegisteredProtocolDevice } from '../../src/gps/adapters/protocol-ingestion.interface';

function buildTeltonikaPacket(options: {
  codecId: number;
  timestampMs: number;
  latitude: number;
  longitude: number;
  speedKmh: number;
  angle: number;
  altitude?: number;
  satellites?: number;
  ignition?: 0 | 1;
  odometerMeters?: number;
  externalVoltageMv?: number;
  nxHex?: Buffer;
  corruptCrc?: boolean;
  mismatchCount?: boolean;
}): Buffer {
  const isExt = options.codecId === TELTONIKA_CODEC_8E;
  const parts: Buffer[] = [];

  const header = Buffer.from([options.codecId, 1]); // Codec ID + N1=1
  parts.push(header);

  const rec = Buffer.alloc(24);
  rec.writeBigUInt64BE(BigInt(options.timestampMs), 0);
  rec.writeUInt8(1, 8); // priority HIGH
  rec.writeInt32BE(Math.round(options.longitude * 1e7), 9);
  rec.writeInt32BE(Math.round(options.latitude * 1e7), 13);
  rec.writeInt16BE(options.altitude ?? 120, 17);
  rec.writeUInt16BE(options.angle, 19);
  rec.writeUInt8(options.satellites ?? 9, 21);
  rec.writeUInt16BE(options.speedKmh, 22);
  parts.push(rec);

  const writeId = (id: number) => {
    const b = Buffer.alloc(isExt ? 2 : 1);
    if (isExt) b.writeUInt16BE(id, 0);
    else b.writeUInt8(id, 0);
    return b;
  };
  const writeCount = (cnt: number) => writeId(cnt);

  const io1 = options.ignition !== undefined ? 1 : 0;
  const io2 = options.externalVoltageMv !== undefined ? 1 : 0;
  const io4 = options.odometerMeters !== undefined ? 1 : 0;
  const ioNx = isExt && options.nxHex ? 1 : 0;
  const nTotal = io1 + io2 + io4 + ioNx;

  parts.push(writeId(options.ignition !== undefined ? 239 : 0)); // Event IO ID
  parts.push(writeCount(nTotal));

  // N1 (1-byte IO)
  parts.push(writeCount(io1));
  if (options.ignition !== undefined) {
    parts.push(writeId(239));
    parts.push(Buffer.from([options.ignition]));
  }
  // N2 (2-byte IO)
  parts.push(writeCount(io2));
  if (options.externalVoltageMv !== undefined) {
    parts.push(writeId(66));
    const v = Buffer.alloc(2);
    v.writeUInt16BE(options.externalVoltageMv, 0);
    parts.push(v);
  }
  // N4 (4-byte IO)
  parts.push(writeCount(io4));
  if (options.odometerMeters !== undefined) {
    parts.push(writeId(16));
    const o = Buffer.alloc(4);
    o.writeUInt32BE(options.odometerMeters, 0);
    parts.push(o);
  }
  // N8 (8-byte IO)
  parts.push(writeCount(0));

  // NX (Codec 8E variable length IO)
  if (isExt) {
    parts.push(writeCount(ioNx));
    if (options.nxHex) {
      parts.push(writeId(385)); // BLE/custom variable IO
      const lenBuf = Buffer.alloc(2);
      lenBuf.writeUInt16BE(options.nxHex.byteLength, 0);
      parts.push(lenBuf);
      parts.push(options.nxHex);
    }
  }

  parts.push(Buffer.from([options.mismatchCount ? 2 : 1])); // N2
  const dataField = Buffer.concat(parts);
  const frameHeader = Buffer.alloc(8);
  frameHeader.writeUInt32BE(0x00000000, 0);
  frameHeader.writeUInt32BE(dataField.byteLength, 4);

  const crcBuf = Buffer.alloc(4);
  const crc = computeTeltonikaCrc16Ibm(dataField);
  crcBuf.writeUInt32BE(options.corruptCrc ? crc ^ 0xffff : crc, 0);
  return Buffer.concat([frameHeader, dataField, crcBuf]);
}

function buildImeiHandshake(imei: string): Buffer {
  const len = Buffer.alloc(2);
  len.writeUInt16BE(imei.length, 0);
  return Buffer.concat([len, Buffer.from(imei, 'ascii')]);
}

describe('D-06 Teltonika Codec 8 / 8E Decoder & Hardened Loopback TCP Gateway (live hardware BLOCKED)', () => {
  // Standard Luhn-valid test IMEI (352093085698207 -> compute valid check digit: 356938035643809)
  const validImei = '356938035643809';
  const now = new Date('2026-12-18T12:00:00.000Z');
  const tsMs = Date.parse('2026-12-18T11:59:00.000Z');
  const adapter = new TeltonikaCodec8ProtocolAdapter();

  it('matches CRC-16/IBM test vector and validates 15-digit IMEI Luhn handshakes', () => {
    // Standard CRC-16/IBM (ARC/ANSI) check value for ASCII "123456789" is 0xBB3D.
    expect(computeTeltonikaCrc16Ibm(Buffer.from('123456789', 'ascii'))).toBe(0xbb3d);
    expect(isValidImei(validImei)).toBe(true);
    expect(isValidImei('356938035643800')).toBe(false);
    expect(isValidImei('12345')).toBe(false);

    const hs = buildImeiHandshake(validImei);
    expect(parseTeltonikaImeiHandshake(hs.subarray(0, 5))).toBeNull();
    expect(parseTeltonikaImeiHandshake(hs)).toEqual({ imei: validImei, bytesConsumed: 17 });
    expect(() => parseTeltonikaImeiHandshake(buildImeiHandshake('356938035643800'))).toThrow(
      BadRequestException,
    );
    expect(buildTeltonikaRecordAck(3).readUInt32BE(0)).toBe(3);
  });

  it('decodes Codec 8 (0x08) and Codec 8 Extended (0x8E) binary frames with signed coordinates & IO elements', () => {
    const pkt8 = buildTeltonikaPacket({
      codecId: TELTONIKA_CODEC_8,
      timestampMs: tsMs,
      latitude: 19.076,
      longitude: 72.8777,
      speedKmh: 62,
      angle: 145,
      ignition: 1,
      odometerMeters: 48250000,
      externalVoltageMv: 13800,
    });
    const decoded8 = adapter.decodePacket({
      transport: 'TCP',
      rawPayload: pkt8,
      receivedAt: now,
      authenticatedDeviceIdentifier: validImei,
    });
    expect(decoded8.readings).toHaveLength(1);
    expect(decoded8.readings[0]).toMatchObject({
      deviceIdentifier: validImei,
      latitude: 19.076,
      longitude: 72.8777,
      speedKmh: 62,
      heading: 145,
      ignitionOn: true,
      odometerKm: 48250,
      ingestProtocol: IngestProtocol.TCP_GATEWAY,
      dataSource: TelemetryDataSource.THIRD_PARTY_HARDWARE,
      isSimulated: false,
      sensors: expect.objectContaining({ codecId: '0x08', externalVoltageMv: 13800, eventIoId: 239 }),
    });

    // Codec 8E with negative South/West coordinates + variable-length NX IO element
    const pkt8e = buildTeltonikaPacket({
      codecId: TELTONIKA_CODEC_8E,
      timestampMs: tsMs,
      latitude: -33.8688,
      longitude: -70.6693,
      speedKmh: 40,
      angle: 270,
      ignition: 0,
      nxHex: Buffer.from([0xde, 0xad, 0xbe, 0xef]),
    });
    const decoded8e = adapter.decodePacket({
      transport: 'TCP',
      rawPayload: pkt8e,
      receivedAt: now,
      authenticatedDeviceIdentifier: validImei,
    });
    expect(decoded8e.readings[0]).toMatchObject({
      latitude: -33.8688,
      longitude: -70.6693,
      ignitionOn: false,
      sensors: expect.objectContaining({ codecId: '0x8E', io_385_hex: 'deadbeef' }),
    });
  });

  it('rejects bad CRC, N1/N2 mismatch, null-island (0,0), truncated frames, and unauthenticated IMEI', () => {
    expect(() =>
      adapter.decodePacket({
        transport: 'TCP',
        rawPayload: buildTeltonikaPacket({
          codecId: TELTONIKA_CODEC_8,
          timestampMs: tsMs,
          latitude: 19.076,
          longitude: 72.8777,
          speedKmh: 30,
          angle: 0,
          corruptCrc: true,
        }),
        receivedAt: now,
        authenticatedDeviceIdentifier: validImei,
      }),
    ).toThrow(/CRC-16/i);

    expect(() =>
      adapter.decodePacket({
        transport: 'TCP',
        rawPayload: buildTeltonikaPacket({
          codecId: TELTONIKA_CODEC_8,
          timestampMs: tsMs,
          latitude: 19.076,
          longitude: 72.8777,
          speedKmh: 30,
          angle: 0,
          mismatchCount: true,
        }),
        receivedAt: now,
        authenticatedDeviceIdentifier: validImei,
      }),
    ).toThrow(/mismatch/i);

    expect(() =>
      adapter.decodePacket({
        transport: 'TCP',
        rawPayload: buildTeltonikaPacket({
          codecId: TELTONIKA_CODEC_8,
          timestampMs: tsMs,
          latitude: 0,
          longitude: 0,
          speedKmh: 0,
          angle: 0,
        }),
        receivedAt: now,
        authenticatedDeviceIdentifier: validImei,
      }),
    ).toThrow(/invalid_coordinates/i);

    expect(() =>
      adapter.decodePacket({
        transport: 'TCP',
        rawPayload: buildTeltonikaPacket({
          codecId: TELTONIKA_CODEC_8,
          timestampMs: tsMs,
          latitude: 19.076,
          longitude: 72.8777,
          speedKmh: 30,
          angle: 0,
        }),
        receivedAt: now,
      }),
    ).toThrow(/Authenticated IMEI/i);
  });

  it('handles fragmented TCP IMEI handshake, valid/duplicate/bad-CRC frames, and unknown IMEI rejection on loopback', async () => {
    const deviceA: RegisteredProtocolDevice = {
      id: 'dev-tcp-1',
      organizationId: '11111111-1111-4111-8111-111111111111',
      integrationConfigId: 'cfg-tcp-1',
      deviceIdentifier: validImei,
      vehicleId: 'veh-1',
      status: 'ACTIVE',
      allowedProtocols: ['TCP'],
    };
    const onVerifiedReadings = vi.fn().mockResolvedValue(undefined);
    const gateway = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      resolveDeviceByImei: async (imei) => (imei === validImei ? deviceA : null),
      onVerifiedReadings,
    });

    const { port } = await gateway.listen();
    try {
      // 1. Valid IMEI -> fragmented Codec 8E -> duplicate -> bad CRC
      const sock = createConnection({ host: '127.0.0.1', port });
      const readExact = (n: number): Promise<Buffer> =>
        new Promise((resolve, reject) => {
          let buf = Buffer.alloc(0);
          const onData = (chunk: Buffer) => {
            buf = Buffer.concat([buf, chunk]);
            if (buf.byteLength >= n) {
              sock.off('data', onData);
              resolve(buf.subarray(0, n));
            }
          };
          sock.on('data', onData);
          sock.once('error', reject);
        });

      const hsAckPromise = readExact(1);
      sock.write(buildImeiHandshake(validImei));
      expect((await hsAckPromise)[0]).toBe(0x01);

      const liveTs = Date.now() - 5_000;
      const validFrame = buildTeltonikaPacket({
        codecId: TELTONIKA_CODEC_8E,
        timestampMs: liveTs,
        latitude: 19.076,
        longitude: 72.8777,
        speedKmh: 55,
        angle: 90,
        ignition: 1,
      });
      const ack1Promise = readExact(4);
      sock.write(validFrame.subarray(0, 10));
      await new Promise((r) => setTimeout(r, 15));
      sock.write(validFrame.subarray(10));
      expect((await ack1Promise).readUInt32BE(0)).toBe(1);
      expect(onVerifiedReadings).toHaveBeenCalledTimes(1);

      // Duplicate frame returns ACK=1 without re-ingesting
      const ack2Promise = readExact(4);
      sock.write(validFrame);
      expect((await ack2Promise).readUInt32BE(0)).toBe(1);
      expect(onVerifiedReadings).toHaveBeenCalledTimes(1);

      // Bad CRC frame returns ACK=0 without ingesting
      const badFrame = buildTeltonikaPacket({
        codecId: TELTONIKA_CODEC_8E,
        timestampMs: liveTs,
        latitude: 19.08,
        longitude: 72.88,
        speedKmh: 55,
        angle: 90,
        corruptCrc: true,
      });
      const ack3Promise = readExact(4);
      sock.write(badFrame);
      expect((await ack3Promise).readUInt32BE(0)).toBe(0);
      expect(onVerifiedReadings).toHaveBeenCalledTimes(1);
      sock.destroy();

      // 2. Unknown IMEI (valid Luhn but unregistered) rejected with 0x00
      const unknownImei = '490154203237518';
      const sock2 = createConnection({ host: '127.0.0.1', port });
      const rejectByte = await new Promise<number>((resolve, reject) => {
        sock2.once('data', (chunk) => resolve(chunk[0]!));
        sock2.once('error', reject);
        sock2.write(buildImeiHandshake(unknownImei));
      });
      expect(rejectByte).toBe(0x00);
      sock2.destroy();
    } finally {
      await gateway.close();
    }
  });

  it('prevents silent telemetry loss on transient persistence failure (ACK=0, retry succeeds, no pre-mark drop)', async () => {
    const deviceA: RegisteredProtocolDevice = {
      id: 'dev-tcp-durability',
      organizationId: '11111111-1111-4111-8111-111111111111',
      integrationConfigId: 'cfg-tcp-durability',
      deviceIdentifier: validImei,
      vehicleId: 'veh-1',
      status: 'ACTIVE',
      allowedProtocols: ['TCP'],
    };
    const onVerifiedReadings = vi
      .fn()
      .mockRejectedValueOnce(new Error('Transient Redis/PG outage'))
      .mockResolvedValue(undefined);

    const gateway = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      resolveDeviceByImei: async (imei) => (imei === validImei ? deviceA : null),
      onVerifiedReadings,
    });
    const { port } = await gateway.listen();
    try {
      const sock = createConnection({ host: '127.0.0.1', port });
      const readExact = (n: number): Promise<Buffer> =>
        new Promise((resolve, reject) => {
          let buf = Buffer.alloc(0);
          const onData = (chunk: Buffer) => {
            buf = Buffer.concat([buf, chunk]);
            if (buf.byteLength >= n) {
              sock.off('data', onData);
              resolve(buf.subarray(0, n));
            }
          };
          sock.on('data', onData);
          sock.once('error', reject);
        });

      const hsAck = readExact(1);
      sock.write(buildImeiHandshake(validImei));
      expect((await hsAck)[0]).toBe(0x01);

      const frame = buildTeltonikaPacket({
        codecId: TELTONIKA_CODEC_8E,
        timestampMs: Date.now() - 4_000,
        latitude: 19.076,
        longitude: 72.8777,
        speedKmh: 48,
        angle: 120,
      });

      // Attempt 1: transient failure MUST return ACK=0 and MUST NOT poison dedup cache
      const ackFail = readExact(4);
      sock.write(frame);
      expect((await ackFail).readUInt32BE(0)).toBe(0);
      expect(onVerifiedReadings).toHaveBeenCalledTimes(1);

      // Attempt 2: tracker retries exact same frame -> MUST persist and return ACK=1
      const ackOk = readExact(4);
      sock.write(frame);
      expect((await ackOk).readUInt32BE(0)).toBe(1);
      expect(onVerifiedReadings).toHaveBeenCalledTimes(2);

      // Attempt 3: duplicate retry AFTER commit -> returns ACK=1 without re-persisting
      const ackDup = readExact(4);
      sock.write(frame);
      expect((await ackDup).readUInt32BE(0)).toBe(1);
      expect(onVerifiedReadings).toHaveBeenCalledTimes(2);
      sock.destroy();
    } finally {
      await gateway.close();
    }
  });

  it('closes sockets on invalid preamble, oversized frame, lookup outage, and serves concurrent devices', async () => {
    const deviceA: RegisteredProtocolDevice = {
      id: 'dev-tcp-multi',
      organizationId: '11111111-1111-4111-8111-111111111111',
      integrationConfigId: 'cfg-tcp-multi',
      deviceIdentifier: validImei,
      vehicleId: 'veh-1',
      status: 'ACTIVE',
      allowedProtocols: ['TCP'],
    };
    const onVerifiedReadings = vi.fn().mockResolvedValue(undefined);
    let failLookup = true;
    const gateway = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      maxConnections: 10,
      resolveDeviceByImei: async (imei) => {
        if (failLookup) throw new Error('DB unavailable');
        return imei === validImei ? deviceA : null;
      },
      onVerifiedReadings,
    });

    const { port } = await gateway.listen();
    try {
      // 1. Lookup outage rejects cleanly with 0x00 (no unhandled rejection)
      const outageSock = createConnection({ host: '127.0.0.1', port });
      const outageByte = await new Promise<number>((resolve, reject) => {
        outageSock.once('data', (c) => resolve(c[0]!));
        outageSock.once('error', reject);
        outageSock.write(buildImeiHandshake(validImei));
      });
      expect(outageByte).toBe(0x00);
      outageSock.destroy();

      // 2. Invalid preamble disconnects immediately
      failLookup = false;
      const badPreambleSock = createConnection({ host: '127.0.0.1', port });
      await new Promise<void>((resolve) => {
        badPreambleSock.once('data', () => {
          badPreambleSock.write(Buffer.from([0xde, 0xad, 0xbe, 0xef]));
        });
        badPreambleSock.once('close', () => resolve());
        badPreambleSock.write(buildImeiHandshake(validImei));
      });

      // 3. Oversized frame length (>64 KB) disconnects immediately
      const bigLenSock = createConnection({ host: '127.0.0.1', port });
      await new Promise<void>((resolve) => {
        bigLenSock.once('data', () => {
          const header = Buffer.alloc(8);
          header.writeUInt32BE(0x00000000, 0);
          header.writeUInt32BE(128 * 1024, 4);
          bigLenSock.write(header);
        });
        bigLenSock.once('close', () => resolve());
        bigLenSock.write(buildImeiHandshake(validImei));
      });

      // 4. Five concurrent connections sending distinct valid frames
      const baseTs = Date.now() - 10_000;
      const acks = await Promise.all(
        [0, 1, 2, 3, 4].map(
          (i) =>
            new Promise<number>((resolve, reject) => {
              const s = createConnection({ host: '127.0.0.1', port });
              let step = 0;
              s.on('data', (chunk) => {
                if (step === 0) {
                  step = 1;
                  expect(chunk[0]).toBe(0x01);
                  s.write(
                    buildTeltonikaPacket({
                      codecId: TELTONIKA_CODEC_8,
                      timestampMs: baseTs + i * 1000,
                      latitude: 19.076 + i * 0.001,
                      longitude: 72.8777,
                      speedKmh: 30 + i,
                      angle: 90,
                    }),
                  );
                } else {
                  const val = chunk.readUInt32BE(0);
                  s.destroy();
                  resolve(val);
                }
              });
              s.once('error', reject);
              s.write(buildImeiHandshake(validImei));
            }),
        ),
      );
      expect(acks).toEqual([1, 1, 1, 1, 1]);
      expect(onVerifiedReadings).toHaveBeenCalledTimes(5);
    } finally {
      await gateway.close();
    }
  });

  it('wires TcpTelemetryService into BullMQ queue mode and inline fallback, disabled by default', async () => {
    const prevFlag = process.env.TCP_INGEST_ENABLED;
    delete process.env.TCP_INGEST_ENABLED;
    try {
      const enqueueTelemetryBatch = vi.fn().mockResolvedValue({ jobId: 'tcp-job-1' });
      const processReadings = vi.fn().mockResolvedValue({
        accepted: 1,
        duplicates: 0,
        rejected: 0,
        telemetry: [],
      });
      let asyncMode = true;

      const svc = new TcpTelemetryService(
        {
          resolveTcpDeviceByImei: vi.fn().mockResolvedValue({
            id: 'dev-svc',
            organizationId: '11111111-1111-4111-8111-111111111111',
            integrationConfigId: 'cfg-svc',
            vehicleId: 'veh-svc',
            deviceIdentifier: validImei,
          }),
        } as unknown as PrismaService,
        { processReadings } as unknown as TelemetryProcessorService,
        {
          isAsyncIngestionEnabled: () => asyncMode,
          enqueueTelemetryBatch,
        } as unknown as TelemetryQueueService,
      );

      await svc.onModuleInit();
      expect(svc.getStatus()).toMatchObject({ enabled: false, listening: false });

      const { port } = await svc.startListener({ host: '127.0.0.1', port: 0 });
      expect(svc.getStatus().listening).toBe(true);

      const sendOne = (tsOffset: number) =>
        new Promise<number>((resolve, reject) => {
          const s = createConnection({ host: '127.0.0.1', port });
          let step = 0;
          s.on('data', (chunk) => {
            if (step === 0) {
              step = 1;
              s.write(
                buildTeltonikaPacket({
                  codecId: TELTONIKA_CODEC_8E,
                  timestampMs: Date.now() - tsOffset,
                  latitude: 19.076,
                  longitude: 72.8777,
                  speedKmh: 42,
                  angle: 180,
                }),
              );
            } else {
              const ack = chunk.readUInt32BE(0);
              s.destroy();
              resolve(ack);
            }
          });
          s.once('error', reject);
          s.write(buildImeiHandshake(validImei));
        });

      expect(await sendOne(2_000)).toBe(1);
      expect(enqueueTelemetryBatch).toHaveBeenCalledWith(
        expect.objectContaining({ ingestProtocol: IngestProtocol.TCP_GATEWAY }),
      );
      expect(processReadings).not.toHaveBeenCalled();

      asyncMode = false;
      expect(await sendOne(1_000)).toBe(1);
      expect(processReadings).toHaveBeenCalledTimes(1);

      await svc.onModuleDestroy();
      expect(svc.getStatus().listening).toBe(false);

      // Production MUST refuse non-loopback raw TCP binding without explicit TLS/mTLS proxy acknowledgement
      const prevEnv = {
        nodeEnv: process.env.NODE_ENV,
        host: process.env.TCP_INGEST_HOST,
        tlsAck: process.env.TCP_INGEST_TLS_TERMINATED_EXPLICITLY,
      };
      try {
        process.env.TCP_INGEST_ENABLED = 'true';
        process.env.NODE_ENV = 'production';
        process.env.TCP_INGEST_HOST = '0.0.0.0';
        delete process.env.TCP_INGEST_TLS_TERMINATED_EXPLICITLY;
        await expect(svc.onModuleInit()).rejects.toThrow(/TCP_INGEST_TLS_TERMINATED_EXPLICITLY/);
      } finally {
        if (prevEnv.nodeEnv === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = prevEnv.nodeEnv;
        if (prevEnv.host === undefined) delete process.env.TCP_INGEST_HOST;
        else process.env.TCP_INGEST_HOST = prevEnv.host;
        if (prevEnv.tlsAck === undefined) delete process.env.TCP_INGEST_TLS_TERMINATED_EXPLICITLY;
        else process.env.TCP_INGEST_TLS_TERMINATED_EXPLICITLY = prevEnv.tlsAck;
      }
    } finally {
      if (prevFlag !== undefined) process.env.TCP_INGEST_ENABLED = prevFlag;
      else delete process.env.TCP_INGEST_ENABLED;
    }
  });

  it('closes unauthenticated TCP sockets quickly on pre-auth handshakeTimeoutMs', async () => {
    const gateway = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      handshakeTimeoutMs: 1_000,
      idleTimeoutMs: 30_000,
      resolveDeviceByImei: async () => null,
      onVerifiedReadings: async () => undefined,
    });
    const { port } = await gateway.listen();
    try {
      const sock = createConnection({ host: '127.0.0.1', port });
      const closedAtMs = await new Promise<number>((resolve) => {
        sock.once('close', () => resolve(Date.now()));
      });
      expect(closedAtMs).toBeGreaterThan(0);
    } finally {
      await gateway.close();
    }
  });

  it('returns ACK=0 and avoids deduplicator caching when persistence accepts zero readings, then accepts retry once paired', async () => {
    let acceptedCount = 0;
    const onVerifiedReadings = vi.fn(async () => acceptedCount);
    const gateway = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      resolveDeviceByImei: async (imei) =>
        imei === validImei
          ? {
              id: 'dev-unpaired',
              organizationId: '11111111-1111-4111-8111-111111111111',
              integrationConfigId: 'cfg-tcp-1',
              deviceIdentifier: validImei,
              vehicleId: null,
              status: 'ACTIVE',
              allowedProtocols: ['TCP'],
            }
          : null,
      onVerifiedReadings,
    });

    const { port } = await gateway.listen();
    try {
      const sock = createConnection({ host: '127.0.0.1', port });
      const readExact = (n: number): Promise<Buffer> =>
        new Promise((resolve, reject) => {
          let buf = Buffer.alloc(0);
          const onData = (chunk: Buffer) => {
            buf = Buffer.concat([buf, chunk]);
            if (buf.byteLength >= n) {
              sock.off('data', onData);
              resolve(buf.subarray(0, n));
            }
          };
          sock.on('data', onData);
          sock.once('error', reject);
        });

      const hsAck = readExact(1);
      sock.write(buildImeiHandshake(validImei));
      expect((await hsAck)[0]).toBe(0x01);

      const packet = buildTeltonikaPacket({
        codecId: TELTONIKA_CODEC_8E,
        timestampMs: Date.now() - 3_000,
        latitude: 19.076,
        longitude: 72.8777,
        speedKmh: 45,
        angle: 90,
      });

      const nackPromise = readExact(4);
      sock.write(packet);
      expect((await nackPromise).readUInt32BE(0)).toBe(0);
      expect(onVerifiedReadings).toHaveBeenCalledTimes(1);

      // Device retries same frame after pairing succeeds -> must NOT be dropped as duplicate
      acceptedCount = 1;
      const ackPromise = readExact(4);
      sock.write(packet);
      expect((await ackPromise).readUInt32BE(0)).toBe(1);
      expect(onVerifiedReadings).toHaveBeenCalledTimes(2);
      sock.destroy();
    } finally {
      await gateway.close();
    }

    // Distinct Codec 8E record bytes sharing identical timestamps produce distinct fingerprints
    const decoder = new TeltonikaCodec8ProtocolAdapter();
    const sameTs = Date.now() - 4_000;
    const f1 = decoder.decodePacket({
      transport: 'TCP',
      authenticatedDeviceIdentifier: validImei,
      receivedAt: new Date(),
      rawPayload: buildTeltonikaPacket({
        codecId: TELTONIKA_CODEC_8E,
        timestampMs: sameTs,
        latitude: 19.076,
        longitude: 72.8777,
        speedKmh: 20,
        angle: 10,
      }),
    });
    const f2 = decoder.decodePacket({
      transport: 'TCP',
      authenticatedDeviceIdentifier: validImei,
      receivedAt: new Date(),
      rawPayload: buildTeltonikaPacket({
        codecId: TELTONIKA_CODEC_8E,
        timestampMs: sameTs,
        latitude: 19.086,
        longitude: 72.8877,
        speedKmh: 60,
        angle: 180,
      }),
    });
    expect(f1.packetFingerprint).not.toBe(f2.packetFingerprint);
  });

  it('enforces TCP_INGEST_ENABLED unpaired device ACK=0 in BullMQ mode, closes repeated bad-frame sockets, and verifies native TLS/mTLS + cert expiry & rotation', async () => {
    // 1. Unpaired device (vehicleId: null) MUST return ACK=0 without enqueueing in BullMQ mode
    const prevFlag = process.env.TCP_INGEST_ENABLED;
    process.env.TCP_INGEST_ENABLED = 'false';
    try {
      const enqueueTelemetryBatch = vi.fn().mockResolvedValue({ jobId: 'job-should-not-enqueue' });
      const processReadings = vi.fn();
      const svc = new TcpTelemetryService(
        {
          resolveTcpDeviceByImei: vi.fn().mockResolvedValue({
            id: 'dev-unpaired-queue',
            organizationId: '11111111-1111-4111-8111-111111111111',
            integrationConfigId: 'cfg-tcp-q',
            deviceIdentifier: validImei,
            vehicleId: null,
          }),
        } as unknown as PrismaService,
        { processReadings } as unknown as TelemetryProcessorService,
        {
          isAsyncIngestionEnabled: () => true,
          enqueueTelemetryBatch,
        } as unknown as TelemetryQueueService,
      );
      const { port: unpairedPort } = await svc.startListener({ host: '127.0.0.1', port: 0 });
      try {
        const s = createConnection({ host: '127.0.0.1', port: unpairedPort });
        const ack = await new Promise<number>((resolve, reject) => {
          let stage = 0;
          s.on('data', (chunk) => {
            if (stage === 0) {
              stage = 1;
              s.write(
                buildTeltonikaPacket({
                  codecId: TELTONIKA_CODEC_8E,
                  timestampMs: Date.now() - 2_000,
                  latitude: 19.076,
                  longitude: 72.8777,
                  speedKmh: 30,
                  angle: 0,
                }),
              );
            } else {
              const val = chunk.readUInt32BE(0);
              s.destroy();
              resolve(val);
            }
          });
          s.once('error', reject);
          s.write(buildImeiHandshake(validImei));
        });
        expect(ack).toBe(0);
        expect(enqueueTelemetryBatch).not.toHaveBeenCalled();
        expect(processReadings).not.toHaveBeenCalled();
      } finally {
        await svc.onModuleDestroy();
      }
    } finally {
      if (prevFlag !== undefined) process.env.TCP_INGEST_ENABLED = prevFlag;
      else delete process.env.TCP_INGEST_ENABLED;
    }

    // 2. Repeated malformed bad-CRC frames (>= 5) close socket automatically
    const badFrameGateway = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      resolveDeviceByImei: async (imei) =>
        imei === validImei
          ? {
              id: 'dev-bad-flood',
              organizationId: '11111111-1111-4111-8111-111111111111',
              integrationConfigId: 'cfg-tcp-1',
              deviceIdentifier: validImei,
              vehicleId: 'veh-1',
              status: 'ACTIVE',
              allowedProtocols: ['TCP'],
            }
          : null,
      onVerifiedReadings: async () => 1,
    });
    const { port: floodPort } = await badFrameGateway.listen();
    try {
      const sock = createConnection({ host: '127.0.0.1', port: floodPort });
      const badPacket = buildTeltonikaPacket({
        codecId: TELTONIKA_CODEC_8E,
        timestampMs: Date.now() - 2_000,
        latitude: 19.076,
        longitude: 72.8777,
        speedKmh: 20,
        angle: 0,
        corruptCrc: true,
      });
      await new Promise<void>((resolve, reject) => {
        let ackCount = 0;
        let hsDone = false;
        sock.on('data', () => {
          if (!hsDone) {
            hsDone = true;
            sock.write(badPacket);
            return;
          }
          ackCount += 1;
          if (ackCount < 5) {
            sock.write(badPacket);
          }
        });
        sock.once('close', () => {
          expect(ackCount).toBe(5);
          resolve();
        });
        sock.once('error', reject);
        sock.write(buildImeiHandshake(validImei));
      });
    } finally {
      await badFrameGateway.close();
    }

    // 3. Minimal pure-Node ASN.1 DER X.509 builder for real TLS 1.2+ / mTLS + expiry + hot-rotation tests
    const derLen = (len: number): Buffer =>
      len < 128 ? Buffer.from([len]) : Buffer.from([0x82, (len >> 8) & 0xff, len & 0xff]);
    const derTag = (tag: number, content: Buffer): Buffer =>
      Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
    const derSeq = (...items: Buffer[]) => derTag(0x30, Buffer.concat(items));
    const derSet = (...items: Buffer[]) => derTag(0x31, Buffer.concat(items));
    const derInt = (n: number) => derTag(0x02, Buffer.from([n]));
    const derExplicit = (n: number, item: Buffer) => derTag(0xa0 + n, item);
    const derUtc = (d: Date): Buffer => {
      const yy = String(d.getUTCFullYear() % 100).padStart(2, '0');
      const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
      const dd = String(d.getUTCDate()).padStart(2, '0');
      const hh = String(d.getUTCHours()).padStart(2, '0');
      const mi = String(d.getUTCMinutes()).padStart(2, '0');
      const ss = String(d.getUTCSeconds()).padStart(2, '0');
      return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
    };
    const oidEcdsaSha256 = Buffer.from([0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]);
    const oidCommonName = Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]);
    const oidBasicConstraints = Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x13]);
    const oidSan = Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x11]);
    const oidExtKeyUsage = Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x25]);
    const oidServerAuth = Buffer.from([0x06, 0x08, 0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01]);
    const oidClientAuth = Buffer.from([0x06, 0x08, 0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x02]);
    const buildName = (cn: string) =>
      derSeq(derSet(derSeq(oidCommonName, derTag(0x0c, Buffer.from(cn, 'utf8')))));
    const signX509 = (opts: {
      serial: number;
      subjectCn: string;
      issuerCn: string;
      pubKey: KeyObject;
      issuerKey: KeyObject;
      notBefore: Date;
      notAfter: Date;
      isCa?: boolean;
      ipSan?: [number, number, number, number];
      extKeyUsage?: 'server' | 'client';
    }): string => {
      const spki = opts.pubKey.export({ type: 'spki', format: 'der' }) as Buffer;
      const exts: Buffer[] = [];
      if (opts.isCa) {
        exts.push(
          derSeq(
            oidBasicConstraints,
            Buffer.from([0x01, 0x01, 0xff]),
            derTag(0x04, derSeq(Buffer.from([0x01, 0x01, 0xff]))),
          ),
        );
      }
      if (opts.ipSan) {
        exts.push(derSeq(oidSan, derTag(0x04, derSeq(derTag(0x87, Buffer.from(opts.ipSan))))));
      }
      if (opts.extKeyUsage) {
        exts.push(
          derSeq(
            oidExtKeyUsage,
            derTag(0x04, derSeq(opts.extKeyUsage === 'server' ? oidServerAuth : oidClientAuth)),
          ),
        );
      }
      const sigAlg = derSeq(oidEcdsaSha256);
      const tbs = derSeq(
        derExplicit(0, derInt(2)),
        derInt(opts.serial),
        sigAlg,
        buildName(opts.issuerCn),
        derSeq(derUtc(opts.notBefore), derUtc(opts.notAfter)),
        buildName(opts.subjectCn),
        spki,
        derExplicit(3, derSeq(...exts)),
      );
      const sig = createSign('SHA256').update(tbs).sign(opts.issuerKey);
      const der = derSeq(tbs, sigAlg, derTag(0x03, Buffer.concat([Buffer.from([0x00]), sig])));
      return `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
    };

    const caKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const caKeys2 = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const rogueCaKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const srvKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const srvKeys2 = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const cliKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const cliKeys2 = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const now = Date.now();
    const past = new Date(now - 86_400_000 * 30);
    const future = new Date(now + 86_400_000 * 60);
    const future2 = new Date(now + 86_400_000 * 90);
    const expiredDate = new Date(now - 86_400_000);

    const caCert = signX509({
      serial: 1,
      subjectCn: 'FleetOS-Test-CA',
      issuerCn: 'FleetOS-Test-CA',
      pubKey: caKeys.publicKey,
      issuerKey: caKeys.privateKey,
      notBefore: past,
      notAfter: future2,
      isCa: true,
    });
    const caCert2 = signX509({
      serial: 3,
      subjectCn: 'FleetOS-Next-CA',
      issuerCn: 'FleetOS-Next-CA',
      pubKey: caKeys2.publicKey,
      issuerKey: caKeys2.privateKey,
      notBefore: past,
      notAfter: future2,
      isCa: true,
    });
    const expiredCaCert = signX509({
      serial: 4,
      subjectCn: 'Expired-Test-CA',
      issuerCn: 'Expired-Test-CA',
      pubKey: caKeys2.publicKey,
      issuerKey: caKeys2.privateKey,
      notBefore: past,
      notAfter: expiredDate,
      isCa: true,
    });
    const rogueCaCert = signX509({
      serial: 2,
      subjectCn: 'Rogue-CA',
      issuerCn: 'Rogue-CA',
      pubKey: rogueCaKeys.publicKey,
      issuerKey: rogueCaKeys.privateKey,
      notBefore: past,
      notAfter: future2,
      isCa: true,
    });
    const srvCert1 = signX509({
      serial: 10,
      subjectCn: '127.0.0.1',
      issuerCn: 'FleetOS-Test-CA',
      pubKey: srvKeys.publicKey,
      issuerKey: caKeys.privateKey,
      notBefore: past,
      notAfter: future,
      ipSan: [127, 0, 0, 1],
      extKeyUsage: 'server',
    });
    const srvCert2 = signX509({
      serial: 11,
      subjectCn: '127.0.0.1',
      issuerCn: 'FleetOS-Test-CA',
      pubKey: srvKeys2.publicKey,
      issuerKey: caKeys.privateKey,
      notBefore: past,
      notAfter: future2,
      ipSan: [127, 0, 0, 1],
      extKeyUsage: 'server',
    });
    const expiredSrvCert = signX509({
      serial: 12,
      subjectCn: '127.0.0.1',
      issuerCn: 'FleetOS-Test-CA',
      pubKey: srvKeys.publicKey,
      issuerKey: caKeys.privateKey,
      notBefore: past,
      notAfter: expiredDate,
      ipSan: [127, 0, 0, 1],
      extKeyUsage: 'server',
    });
    const validCliCert = signX509({
      serial: 20,
      subjectCn: 'teltonika-dev',
      issuerCn: 'FleetOS-Test-CA',
      pubKey: cliKeys.publicKey,
      issuerKey: caKeys.privateKey,
      notBefore: past,
      notAfter: future,
      extKeyUsage: 'client',
    });
    const validCliCert2 = signX509({
      serial: 22,
      subjectCn: 'teltonika-dev-next',
      issuerCn: 'FleetOS-Next-CA',
      pubKey: cliKeys2.publicKey,
      issuerKey: caKeys2.privateKey,
      notBefore: past,
      notAfter: future2,
      extKeyUsage: 'client',
    });
    const untrustedCliCert = signX509({
      serial: 21,
      subjectCn: 'rogue-dev',
      issuerCn: 'Rogue-CA',
      pubKey: cliKeys.publicKey,
      issuerKey: rogueCaKeys.privateKey,
      notBefore: past,
      notAfter: future,
      extKeyUsage: 'client',
    });
    const srvKeyPem = srvKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const srvKeyPem2 = srvKeys2.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const cliKeyPem = cliKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    const cliKeyPem2 = cliKeys2.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

    // Expired server certificate, mismatched key/cert pair, and expired CA MUST fail-closed at startup
    const expiredGateway = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      tls: { key: srvKeyPem, cert: expiredSrvCert, ca: caCert, requestCert: true },
      resolveDeviceByImei: async () => null,
      onVerifiedReadings: async () => 1,
    });
    await expect(expiredGateway.listen()).rejects.toThrow(/expired/i);

    const mismatchedGateway = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      tls: { key: cliKeyPem, cert: srvCert1, ca: caCert, requestCert: true },
      resolveDeviceByImei: async () => null,
      onVerifiedReadings: async () => 1,
    });
    await expect(mismatchedGateway.listen()).rejects.toThrow(/does not match/i);

    const expiredCaGateway = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      tls: { key: srvKeyPem, cert: srvCert1, ca: expiredCaCert, requestCert: true },
      resolveDeviceByImei: async () => null,
      onVerifiedReadings: async () => 1,
    });
    await expect(expiredCaGateway.listen()).rejects.toThrow(/CA certificate.*expired/i);

    const tlsErrorsObserved: string[] = [];
    const resolveMtlsDevice = vi.fn(async (imei: string) =>
      imei === validImei
        ? {
            id: 'dev-mtls',
            organizationId: '11111111-1111-4111-8111-111111111111',
            integrationConfigId: 'cfg-mtls',
            deviceIdentifier: validImei,
            vehicleId: 'veh-mtls',
            status: 'ACTIVE' as const,
            allowedProtocols: ['TCP' as const],
          }
        : null,
    );
    const onMtlsReadings = vi.fn().mockResolvedValue(1);
    const mtlsGateway = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      tls: { key: srvKeyPem, cert: srvCert1, ca: caCert, requestCert: true },
      onTlsClientError: (reason) => tlsErrorsObserved.push(reason),
      resolveDeviceByImei: resolveMtlsDevice,
      onVerifiedReadings: onMtlsReadings,
    });

    const connectMtlsAndSend = async (connOpts: {
      port: number;
      ca: string;
      cert?: string;
      key?: string;
      timestampMs: number;
      speedKmh?: number;
    }) =>
      new Promise<{
        ack: number;
        authorized: boolean;
        peer: {
          fingerprint256: string;
          serialNumber: string;
          subjectCN?: string;
          issuerCN?: string;
          validTo: string;
        };
      }>((resolve, reject) => {
        const tlsSock = createTlsConnection({
          host: '127.0.0.1',
          port: connOpts.port,
          ca: connOpts.ca,
          ...(connOpts.cert ? { cert: connOpts.cert } : {}),
          ...(connOpts.key ? { key: connOpts.key } : {}),
        });
        let stage = 0;
        let peerInfo: {
          fingerprint256: string;
          serialNumber: string;
          subjectCN?: string;
          issuerCN?: string;
          validTo: string;
        } | null = null;
        let authorized = false;

        tlsSock.once('secureConnect', () => {
          authorized = tlsSock.authorized;
          const peer = tlsSock.getPeerCertificate(true);
          const subjectCN = Array.isArray(peer.subject?.CN) ? peer.subject.CN[0] : peer.subject?.CN;
          const issuerCN = Array.isArray(peer.issuer?.CN) ? peer.issuer.CN[0] : peer.issuer?.CN;
          peerInfo = {
            fingerprint256: peer.fingerprint256,
            serialNumber: peer.serialNumber,
            subjectCN,
            issuerCN,
            validTo: peer.valid_to,
          };
          tlsSock.write(buildImeiHandshake(validImei));
        });
        tlsSock.on('data', (chunk) => {
          if (stage === 0) {
            stage = 1;
            expect(chunk[0]).toBe(0x01);
            tlsSock.write(
              buildTeltonikaPacket({
                codecId: TELTONIKA_CODEC_8E,
                timestampMs: connOpts.timestampMs,
                latitude: 19.076,
                longitude: 72.8777,
                speedKmh: connOpts.speedKmh ?? 50,
                angle: 90,
              }),
            );
          } else {
            const val = chunk.readUInt32BE(0);
            tlsSock.destroy();
            if (!peerInfo) {
              reject(new Error('Missing peer certificate info on TLS socket'));
              return;
            }
            resolve({ ack: val, authorized, peer: peerInfo });
          }
        });
        tlsSock.once('error', reject);
      });

    const expectHandshakeOrClientCertRejected = async (
      connOpts: {
        port: number;
        ca: string;
        cert?: string;
        key?: string;
      },
      options?: { expectServerTlsErrorPattern?: RegExp; gateway?: TcpTelemetryGateway },
    ) => {
      const targetGateway = options?.gateway ?? mtlsGateway;
      const beforeRejects = targetGateway.getTlsMetadata().rejectedClientHandshakes;
      await expect(
        new Promise<void>((resolve, reject) => {
          const sock = createTlsConnection({
            host: '127.0.0.1',
            port: connOpts.port,
            ca: connOpts.ca,
            ...(connOpts.cert ? { cert: connOpts.cert } : {}),
            ...(connOpts.key ? { key: connOpts.key } : {}),
          });
          let settled = false;
          const fail = (err: Error) => {
            if (!settled) {
              settled = true;
              sock.destroy();
              reject(err);
            }
          };
          sock.once('error', fail);
          sock.once('secureConnect', () => {
            // In TLS 1.3 a client waiting on server post-handshake CertificateRequest verifies server rejects before app ACK.
            sock.write(buildImeiHandshake(validImei));
          });
          sock.once('data', (chunk) => {
            if (!settled) {
              settled = true;
              sock.destroy();
              resolve(void chunk);
            }
          });
          sock.once('close', (hadError) => {
            if (!settled) {
              settled = true;
              reject(new Error(`Socket closed without TLS auth (hadError=${hadError})`));
            }
          });
        }),
      ).rejects.toThrow();

      if (options?.expectServerTlsErrorPattern) {
        // Wait briefly for server tlsClientError event propagation
        for (let i = 0; i < 10; i++) {
          if (targetGateway.getTlsMetadata().rejectedClientHandshakes > beforeRejects) break;
          await new Promise((r) => setTimeout(r, 15));
        }
        const meta = targetGateway.getTlsMetadata();
        expect(meta.rejectedClientHandshakes).toBeGreaterThan(beforeRejects);
        expect(meta.lastClientError ?? '').toMatch(options.expectServerTlsErrorPattern);
      }
    };

    const { port: tlsPort } = await mtlsGateway.listen();
    try {
      const initialX509 = new X509Certificate(srvCert1);
      const rotatedX509 = new X509Certificate(srvCert2);
      expect(mtlsGateway.getTlsMetadata()).toMatchObject({
        tlsEnabled: true,
        mtlsEnabled: true,
        certFingerprint256: initialX509.fingerprint256,
        lastRotationStatus: 'none',
      });

      // 1-2. Initial mTLS connection inspects server peer cert before rotation
      const before = await connectMtlsAndSend({
        port: tlsPort,
        ca: caCert,
        cert: validCliCert,
        key: cliKeyPem,
        timestampMs: Date.now() - 20_000,
      });
      expect(before.ack).toBe(1);
      expect(before.authorized).toBe(true);
      expect(before.peer.fingerprint256).toBe(initialX509.fingerprint256);
      expect(before.peer.serialNumber).toBe(initialX509.serialNumber);
      expect(before.peer.subjectCN).toBe('127.0.0.1');
      expect(before.peer.issuerCN).toBe('FleetOS-Test-CA');
      expect(Date.parse(before.peer.validTo)).toBeGreaterThan(Date.now());
      expect(onMtlsReadings).toHaveBeenCalledTimes(1);

      // CORRECTED negative mTLS test (Section 2.5):
      // Client trusts the legitimate server CA (`ca: caCert`) so the server cert passes client validation,
      // and presents an untrusted client cert (`Rogue-CA`) -> proves rejection happened on the SERVER side!
      const resolveCountBeforeNeg = resolveMtlsDevice.mock.calls.length;
      await expectHandshakeOrClientCertRejected(
        {
          port: tlsPort,
          ca: caCert,
          cert: untrustedCliCert,
          key: cliKeyPem,
        },
        { expectServerTlsErrorPattern: /UNABLE_TO_VERIFY_LEAF_SIGNATURE|unknown ca|certificate/i },
      );
      await expectHandshakeOrClientCertRejected(
        { port: tlsPort, ca: caCert },
        { expectServerTlsErrorPattern: /peer did not return a certificate|certificate required/i },
      );
      expect(resolveMtlsDevice).toHaveBeenCalledTimes(resolveCountBeforeNeg);

      // Separate client-side validation check: client trusting Rogue-CA rejects server srvCert1
      await expectHandshakeOrClientCertRejected({
        port: tlsPort,
        ca: rogueCaCert,
        cert: validCliCert,
        key: cliKeyPem,
      });

      // 3-6. Hot-rotate BOTH private key & server cert -> verify NEW connection sees NEW cert
      const rotated = mtlsGateway.reloadTlsCertificates({
        key: srvKeyPem2,
        cert: srvCert2,
        ca: caCert,
        requestCert: true,
      });
      expect(rotated.fingerprint256).toBe(rotatedX509.fingerprint256);
      expect(Date.parse(rotated.validTo)).toBeGreaterThan(Date.parse(before.peer.validTo));
      expect(mtlsGateway.getTlsMetadata()).toMatchObject({
        tlsEnabled: true,
        mtlsEnabled: true,
        certFingerprint256: rotatedX509.fingerprint256,
        lastRotationStatus: 'succeeded',
        lastTlsError: null,
      });

      const after = await connectMtlsAndSend({
        port: tlsPort,
        ca: caCert,
        cert: validCliCert,
        key: cliKeyPem,
        timestampMs: Date.now() - 18_000,
      });
      expect(after.ack).toBe(1);
      expect(after.authorized).toBe(true);
      expect(after.peer.fingerprint256).toBe(rotatedX509.fingerprint256);
      expect(after.peer.fingerprint256).not.toBe(before.peer.fingerprint256);
      expect(after.peer.serialNumber).toBe(rotatedX509.serialNumber);
      expect(after.peer.serialNumber).not.toBe(before.peer.serialNumber);
      expect(after.peer.subjectCN).toBe('127.0.0.1');
      expect(after.peer.issuerCN).toBe('FleetOS-Test-CA');
      expect(Date.parse(after.peer.validTo)).toBeGreaterThan(Date.parse(before.peer.validTo));
      expect(onMtlsReadings).toHaveBeenCalledTimes(2);

      // Post-rotation negative server-side checks: untrusted client cert & missing client cert while client trusts server caCert
      await expectHandshakeOrClientCertRejected(
        {
          port: tlsPort,
          ca: caCert,
          cert: untrustedCliCert,
          key: cliKeyPem,
        },
        { expectServerTlsErrorPattern: /UNABLE_TO_VERIFY_LEAF_SIGNATURE|unknown ca|certificate/i },
      );
      await expectHandshakeOrClientCertRejected(
        { port: tlsPort, ca: caCert },
        { expectServerTlsErrorPattern: /peer did not return a certificate|certificate required/i },
      );

      // 7-9. Failed rotations (expired cert, mismatched key, expired CA, mTLS downgrade) MUST NOT disturb active context
      expect(() =>
        mtlsGateway.reloadTlsCertificates({
          key: srvKeyPem2,
          cert: expiredSrvCert,
          ca: caCert,
          requestCert: true,
        }),
      ).toThrow(/expired/i);
      expect(mtlsGateway.getTlsMetadata().lastRotationStatus).toBe('failed');
      expect(mtlsGateway.getTlsMetadata().lastTlsError).toMatch(/expired/i);

      expect(() =>
        mtlsGateway.reloadTlsCertificates({
          key: cliKeyPem,
          cert: srvCert2,
          ca: caCert,
          requestCert: true,
        }),
      ).toThrow(/does not match/i);
      expect(() =>
        mtlsGateway.reloadTlsCertificates({
          key: srvKeyPem2,
          cert: srvCert2,
          ca: expiredCaCert,
          requestCert: true,
        }),
      ).toThrow(/CA certificate.*expired/i);
      expect(() =>
        mtlsGateway.reloadTlsCertificates({
          key: srvKeyPem2,
          cert: srvCert2,
          ca: caCert,
          requestCert: false,
        }),
      ).toThrow(/downgrade active mTLS/i);
      expect(Date.parse(mtlsGateway.getTlsMetadata().certExpiresAt!)).toBe(Date.parse(rotated.validTo));
      expect(mtlsGateway.getTlsMetadata().certFingerprint256).toBe(rotatedX509.fingerprint256);

      const afterFailedRotate = await connectMtlsAndSend({
        port: tlsPort,
        ca: caCert,
        cert: validCliCert,
        key: cliKeyPem,
        timestampMs: Date.now() - 16_000,
      });
      expect(afterFailedRotate.ack).toBe(1);
      expect(afterFailedRotate.peer.fingerprint256).toBe(rotatedX509.fingerprint256);

      // 10. Concurrent handshakes spanning live cert rotation back to srvCert1 complete safely
      const concurrentBase = Date.now() - 12_000;
      const p1 = connectMtlsAndSend({
        port: tlsPort,
        ca: caCert,
        cert: validCliCert,
        key: cliKeyPem,
        timestampMs: concurrentBase - 1_000,
      });
      mtlsGateway.reloadTlsCertificates({
        key: srvKeyPem,
        cert: srvCert1,
        ca: caCert,
        requestCert: true,
      });
      const p2 = connectMtlsAndSend({
        port: tlsPort,
        ca: caCert,
        cert: validCliCert,
        key: cliKeyPem,
        timestampMs: concurrentBase - 500,
      });
      const [c1, c2] = await Promise.all([p1, p2]);
      expect(c1.ack).toBe(1);
      expect(c2.ack).toBe(1);
      expect(c2.peer.fingerprint256).toBe(initialX509.fingerprint256);

      // 11. CA trust-store rotation under active mTLS: caCert -> (caCert + caCert2 overlap) -> caCert2 only
      await expectHandshakeOrClientCertRejected(
        {
          port: tlsPort,
          ca: caCert,
          cert: validCliCert2,
          key: cliKeyPem2,
        },
        { expectServerTlsErrorPattern: /UNABLE_TO_VERIFY_LEAF_SIGNATURE|unknown ca|certificate/i },
      );
      mtlsGateway.reloadTlsCertificates({
        key: srvKeyPem2,
        cert: srvCert2,
        ca: `${caCert}\n${caCert2}`,
        requestCert: true,
      });
      const overlap1 = await connectMtlsAndSend({
        port: tlsPort,
        ca: caCert,
        cert: validCliCert,
        key: cliKeyPem,
        timestampMs: Date.now() - 8_000,
      });
      const overlap2 = await connectMtlsAndSend({
        port: tlsPort,
        ca: caCert,
        cert: validCliCert2,
        key: cliKeyPem2,
        timestampMs: Date.now() - 7_000,
      });
      expect(overlap1.ack).toBe(1);
      expect(overlap2.ack).toBe(1);

      mtlsGateway.reloadTlsCertificates({
        key: srvKeyPem2,
        cert: srvCert2,
        ca: caCert2,
        requestCert: true,
      });
      const newCaOnly = await connectMtlsAndSend({
        port: tlsPort,
        ca: caCert,
        cert: validCliCert2,
        key: cliKeyPem2,
        timestampMs: Date.now() - 6_000,
      });
      expect(newCaOnly.ack).toBe(1);
      await expectHandshakeOrClientCertRejected(
        {
          port: tlsPort,
          ca: caCert,
          cert: validCliCert,
          key: cliKeyPem,
        },
        { expectServerTlsErrorPattern: /UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN|unknown ca|certificate/i },
      );
      expect(tlsErrorsObserved.length).toBeGreaterThanOrEqual(5);
    } finally {
      await mtlsGateway.close();
    }

    // 12. AUDIT-NEW-35 Option A: TLS-only (even when CA exists!) never infers mTLS;
    // hot-reload rejects TLS-only -> mTLS transitions; controlled restart genuinely enforces mTLS + recovers cleanly.
    const tlsOnlyGateway = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      // Intentionally supply CA with requestCert: false to verify CA existence alone never enables mTLS
      tls: { key: srvKeyPem, cert: srvCert1, ca: caCert, requestCert: false },
      resolveDeviceByImei: resolveMtlsDevice,
      onVerifiedReadings: async () => 1,
    });
    const { port: tlsOnlyPort } = await tlsOnlyGateway.listen();
    try {
      expect(tlsOnlyGateway.getTlsMetadata()).toMatchObject({
        tlsEnabled: true,
        mtlsEnabled: false,
        certFingerprint256: new X509Certificate(srvCert1).fingerprint256,
      });

      // TLS-only accepts connections WITHOUT a client cert
      const tlsOnlyAck = await connectMtlsAndSend({
        port: tlsOnlyPort,
        ca: caCert,
        timestampMs: Date.now() - 5_000,
      });
      expect(tlsOnlyAck.ack).toBe(1);

      // Valid TLS-only server cert rotation succeeds
      const tlsOnlyRot = tlsOnlyGateway.reloadTlsCertificates({
        key: srvKeyPem2,
        cert: srvCert2,
        ca: caCert,
        requestCert: false,
      });
      expect(tlsOnlyRot.fingerprint256).toBe(new X509Certificate(srvCert2).fingerprint256);

      // Transitioning TLS-only -> mTLS via hot-reload MUST FAIL and preserve mtlsEnabled: false
      expect(() =>
        tlsOnlyGateway.reloadTlsCertificates({
          key: srvKeyPem2,
          cert: srvCert2,
          ca: caCert,
          requestCert: true,
        }),
      ).toThrow(/restart listener with mTLS/i);
      expect(tlsOnlyGateway.getTlsMetadata()).toMatchObject({
        tlsEnabled: true,
        mtlsEnabled: false,
        lastRotationStatus: 'failed',
      });
    } finally {
      await tlsOnlyGateway.close();
    }

    // 13. Service-level Option A controlled restart (TLS-only -> mTLS enforcement) & restart error preservation
    const tempDir = mkdtempSync(join(tmpdir(), 'fleetos-tls-rot-'));
    const certPath = join(tempDir, 'server.crt');
    const keyPath = join(tempDir, 'server.key');
    const caPath = join(tempDir, 'ca.crt');
    writeFileSync(certPath, srvCert1, 'utf8');
    writeFileSync(keyPath, srvKeyPem, 'utf8');
    writeFileSync(caPath, caCert, 'utf8');

    const prevTlsEnv = {
      enabled: process.env.TCP_INGEST_ENABLED,
      host: process.env.TCP_INGEST_HOST,
      port: process.env.TCP_INGEST_PORT,
      cert: process.env.TCP_INGEST_TLS_CERT_PATH,
      key: process.env.TCP_INGEST_TLS_KEY_PATH,
      ca: process.env.TCP_INGEST_TLS_CA_PATH,
      mtls: process.env.TCP_INGEST_MTLS_REQUIRED,
    };
    const svcResolveImei = vi.fn(async (imei: string) =>
      imei === validImei
        ? {
            id: 'dev-svc',
            organizationId: '11111111-1111-4111-8111-111111111111',
            integrationConfigId: 'cfg-svc',
            deviceIdentifier: validImei,
            vehicleId: 'veh-svc',
          }
        : null,
    );
    const svc = new TcpTelemetryService(
      { resolveTcpDeviceByImei: svcResolveImei } as unknown as PrismaService,
      { processReadings: async (orgId: string, cfgId: string, readings: unknown[]) => ({ accepted: readings.length, duplicates: 0, rejected: 0 }) } as unknown as TelemetryProcessorService,
      { isAsyncIngestionEnabled: () => false } as unknown as TelemetryQueueService,
    );
    try {
      process.env.TCP_INGEST_ENABLED = 'true';
      process.env.TCP_INGEST_HOST = '127.0.0.1';
      process.env.TCP_INGEST_PORT = '0';
      process.env.TCP_INGEST_TLS_CERT_PATH = certPath;
      process.env.TCP_INGEST_TLS_KEY_PATH = keyPath;
      process.env.TCP_INGEST_TLS_CA_PATH = caPath;
      // Start TLS-only even with CA_PATH populated!
      process.env.TCP_INGEST_MTLS_REQUIRED = 'false';
      await svc.onModuleInit();

      const statusTlsOnly = svc.getStatus();
      expect(statusTlsOnly).toMatchObject({
        listening: true,
        state: 'active',
        tlsEnabled: true,
        mtlsEnabled: false,
        mtlsConfigured: false,
        tlsCertFingerprint256: new X509Certificate(srvCert1).fingerprint256,
      });

      // Hot cert renewal on disk keeps TLS-only active cleanly
      writeFileSync(certPath, srvCert2, 'utf8');
      writeFileSync(keyPath, srvKeyPem2, 'utf8');
      const svcRotated = svc.reloadTlsCertificates();
      expect(svcRotated.fingerprint256).toBe(new X509Certificate(srvCert2).fingerprint256);

      // Flipping MTLS_REQUIRED=true without restart: hot reload rejects, mtlsEnabled stays truthfully false
      process.env.TCP_INGEST_MTLS_REQUIRED = 'true';
      expect(() => svc.reloadTlsCertificates()).toThrow(/restart listener/i);
      const drifted = svc.getStatus();
      expect(drifted.mtlsEnabled).toBe(false);
      expect(drifted.mtlsConfigured).toBe(true);
      expect(drifted.lastTlsRotationStatus).toBe('failed');

      // Existing TLS-only listener STILL accepts connection without client cert until controlled restart
      const preRestartAck = await connectMtlsAndSend({
        port: drifted.port!,
        ca: caCert,
        timestampMs: Date.now() - 4_000,
      });
      expect(preRestartAck.ack).toBe(1);

      // Pre-validation failure during controlled restart preserves existing active listener cleanly
      await expect(
        svc.restartListener({
          tls: { key: cliKeyPem, cert: srvCert2, ca: caCert, requestCert: true },
        }),
      ).rejects.toThrow(/does not match/i);
      expect(svc.getStatus()).toMatchObject({
        listening: true,
        state: 'active',
        tlsEnabled: true,
        mtlsEnabled: false,
      });

      // Option A controlled restart transitions TLS-only -> mTLS and GENUINELY enforces client certs!
      const restarted = await svc.restartFromEnv();
      const postRestartStatus = svc.getStatus();
      expect(postRestartStatus).toMatchObject({
        listening: true,
        state: 'active',
        tlsEnabled: true,
        mtlsEnabled: true,
        mtlsConfigured: true,
        lastError: null,
        port: restarted.port,
      });

      const resolveCountBeforePostRestartNeg = svcResolveImei.mock.calls.length;
      await expectHandshakeOrClientCertRejected({
        port: restarted.port,
        ca: caCert,
      });
      await expectHandshakeOrClientCertRejected({
        port: restarted.port,
        ca: caCert,
        cert: untrustedCliCert,
        key: cliKeyPem,
      });
      expect(svcResolveImei).toHaveBeenCalledTimes(resolveCountBeforePostRestartNeg);
      expect(svc.getStatus().rejectedClientHandshakes).toBeGreaterThanOrEqual(2);
      expect(svc.getStatus().lastClientError ?? '').toMatch(
        /UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN|peer did not return a certificate/i,
      );

      const postRestartMtls = await connectMtlsAndSend({
        port: restarted.port,
        ca: caCert,
        cert: validCliCert,
        key: cliKeyPem,
        timestampMs: Date.now() - 3_000,
      });
      expect(postRestartMtls.ack).toBe(1);
      expect(postRestartMtls.peer.fingerprint256).toBe(new X509Certificate(srvCert2).fingerprint256);

      // Pre-bind failure on different host/port (overlap mode) MUST preserve the active mTLS listener cleanly!
      await expect(
        svc.restartListener({
          host: '203.0.113.250',
          port: 0,
          tls: { key: srvKeyPem2, cert: srvCert2, ca: caCert, requestCert: true },
        }),
      ).rejects.toThrow();
      expect(svc.getStatus()).toMatchObject({
        listening: true,
        state: 'active',
        validated: true,
        active: true,
        operationallyReady: true,
        tlsEnabled: true,
        mtlsEnabled: true,
        port: restarted.port,
        lastRestartStatus: 'failed',
      });
      // Active listener STILL serves authenticated mTLS traffic with zero downtime!
      const survivedOverlapFail = await connectMtlsAndSend({
        port: restarted.port,
        ca: caCert,
        cert: validCliCert,
        key: cliKeyPem,
        timestampMs: Date.now() - 2_500,
      });
      expect(survivedOverlapFail.ack).toBe(1);

      // Overlap bind failure against an already-occupied port also leaves previous mTLS listener unaffected
      const holdOpenSock = createNetServer();
      await new Promise<void>((res) => holdOpenSock.listen(0, '127.0.0.1', () => res()));
      const occupiedAddr = holdOpenSock.address();
      const occupiedPort = typeof occupiedAddr === 'object' && occupiedAddr ? occupiedAddr.port : 0;
      try {
        await expect(
          svc.restartListener({
            host: '127.0.0.1',
            port: occupiedPort,
            tls: { key: srvKeyPem2, cert: srvCert2, ca: caCert, requestCert: true },
          }),
        ).rejects.toThrow(/EADDRINUSE|listen/i);
        expect(svc.getStatus()).toMatchObject({
          listening: true,
          state: 'active',
          port: restarted.port,
          lastRestartStatus: 'failed',
        });
      } finally {
        await new Promise<void>((res) => holdOpenSock.close(() => res()));
      }

      // Same-port fixed bind + existing open connection graceful drain during controlled restart
      const fixedPortSock = createNetServer();
      await new Promise<void>((res) => fixedPortSock.listen(0, '127.0.0.1', () => res()));
      const fixedAddr = fixedPortSock.address();
      const fixedPort = typeof fixedAddr === 'object' && fixedAddr ? fixedAddr.port : 0;
      await new Promise<void>((res) => fixedPortSock.close(() => res()));

      const boundFixed = await svc.restartListener({
        host: '127.0.0.1',
        port: fixedPort,
        tls: { key: srvKeyPem2, cert: srvCert2, ca: caCert, requestCert: true },
      });
      expect(boundFixed.port).toBe(fixedPort);

      // Hold an open authenticated mTLS client socket across controlled same-port restart -> bounded drain closes it cleanly
      const danglingSocket = createTlsConnection({
        host: '127.0.0.1',
        port: fixedPort,
        ca: caCert,
        cert: validCliCert,
        key: cliKeyPem,
      });
      await new Promise<void>((res, rej) => {
        danglingSocket.once('secureConnect', () => res());
        danglingSocket.once('error', rej);
      });
      // Give server activeSockets event tick time to register socket
      await new Promise((r) => setTimeout(r, 20));
      expect(svc.getStatus().activeConnections).toBeGreaterThanOrEqual(1);
      danglingSocket.on('error', () => undefined);
      await svc.restartListener(
        {
          host: '127.0.0.1',
          port: fixedPort,
          tls: { key: srvKeyPem2, cert: srvCert2, ca: caCert, requestCert: true },
        },
        { drainTimeoutMs: 50 },
      );
      expect(svc.getStatus()).toMatchObject({
        listening: true,
        state: 'active',
        validated: true,
        operationallyReady: true,
        activeConnections: 0,
        lastRestartStatus: 'succeeded',
        port: fixedPort,
      });
      danglingSocket.destroy();

      // Simulate same-port hijack + same-port failure -> rollback fails cleanly, fails closed (no plaintext)
      const gwPrivate = svc as unknown as {
        createGateway: (cfg: unknown) => TcpTelemetryGateway;
      };
      const origCreateGateway = gwPrivate.createGateway.bind(svc);
      let blocker: ReturnType<typeof createNetServer> | null = null;
      let interceptCount = 0;
      const failOnceOnListen = vi.spyOn(gwPrivate, 'createGateway').mockImplementation((cfg) => {
        interceptCount += 1;
        if (interceptCount === 1) {
          return {
            listen: async () => {
              blocker = createNetServer();
              await new Promise<void>((res, rej) => {
                blocker!.once('error', rej);
                blocker!.listen(fixedPort, '127.0.0.1', () => res());
              });
              throw new Error(`listen EADDRINUSE: address already in use 127.0.0.1:${fixedPort}`);
            },
            close: async () => undefined,
            getTlsMetadata: () => ({
              tlsEnabled: false,
              mtlsEnabled: false,
              certExpiresAt: null,
              certFingerprint256: null,
              lastRotationStatus: 'none' as const,
              lastTlsError: null,
              lastClientError: null,
              rejectedClientHandshakes: 0,
            }),
            getActiveConnectionCount: () => 0,
          } as unknown as TcpTelemetryGateway;
        }
        return origCreateGateway(cfg);
      });

      await expect(
        svc.restartListener({
          host: '127.0.0.1',
          port: fixedPort,
          tls: { key: srvKeyPem2, cert: srvCert2, ca: caCert, requestCert: false },
        }),
      ).rejects.toThrow(/EADDRINUSE/i);
      failOnceOnListen.mockRestore();
      expect(svc.getStatus()).toMatchObject({
        listening: false,
        state: 'error',
        validated: false,
        active: false,
        operationallyReady: false,
        tlsEnabled: false,
        mtlsEnabled: false,
        lastRestartStatus: 'failed',
      });

      // Release hijacked port -> recovery restart succeeds cleanly!
      if (blocker) {
        const toClose = blocker as ReturnType<typeof createNetServer>;
        await new Promise<void>((res) => toClose.close(() => res()));
      }
      const recovered = await svc.restartListener({
        host: '127.0.0.1',
        port: fixedPort,
        tls: { key: srvKeyPem2, cert: srvCert2, ca: caCert, requestCert: true },
      });
      expect(svc.getStatus()).toMatchObject({
        listening: true,
        state: 'active',
        validated: true,
        operationallyReady: true,
        tlsEnabled: true,
        mtlsEnabled: true,
        port: recovered.port,
        lastRestartStatus: 'succeeded',
        lastError: null,
      });

      // Same-port rollback success: replacement activation throws non-bind error -> automatically restores previous mTLS config
      let rollbackCall = 0;
      const rollbackSpy = vi.spyOn(gwPrivate, 'createGateway').mockImplementation((cfg) => {
        rollbackCall += 1;
        if (rollbackCall === 1) {
          return {
            listen: async () => {
              throw new Error('Simulated replacement TLS initialization failure');
            },
            close: async () => undefined,
            getTlsMetadata: () => ({
              tlsEnabled: false,
              mtlsEnabled: false,
              certExpiresAt: null,
              certFingerprint256: null,
              lastRotationStatus: 'none' as const,
              lastTlsError: null,
              lastClientError: null,
              rejectedClientHandshakes: 0,
            }),
            getActiveConnectionCount: () => 0,
          } as unknown as TcpTelemetryGateway;
        }
        return origCreateGateway(cfg);
      });
      await expect(
        svc.restartListener({
          host: '127.0.0.1',
          port: fixedPort,
          tls: { key: srvKeyPem, cert: srvCert1, requestCert: false },
        }),
      ).rejects.toThrow(/Simulated replacement TLS initialization failure/);
      rollbackSpy.mockRestore();
      expect(svc.getStatus()).toMatchObject({
        listening: true,
        state: 'active',
        validated: true,
        operationallyReady: true,
        tlsEnabled: true,
        mtlsEnabled: true,
        port: fixedPort,
        lastRestartStatus: 'rolled_back',
      });
      const postRollbackAck = await connectMtlsAndSend({
        port: fixedPort,
        ca: caCert,
        cert: validCliCert,
        key: cliKeyPem,
        timestampMs: Date.now() - 2_000,
      });
      expect(postRollbackAck.ack).toBe(1);

      // Existing listener shutdown failure stops restart safely in error state instead of racing port bind
      const activeGw = (svc as unknown as { gateway: TcpTelemetryGateway }).gateway;
      const origGwClose = activeGw.close.bind(activeGw);
      const closeErrSpy = vi
        .spyOn(activeGw, 'close')
        .mockRejectedValueOnce(new Error('Simulated socket close EIO'));
      await expect(
        svc.restartListener({
          host: '127.0.0.1',
          port: fixedPort,
          tls: { key: srvKeyPem2, cert: srvCert2, ca: caCert, requestCert: true },
        }),
      ).rejects.toThrow(/Simulated socket close EIO/);
      closeErrSpy.mockRestore();
      expect(svc.getStatus()).toMatchObject({
        listening: false,
        state: 'error',
        validated: false,
        operationallyReady: false,
        lastRestartStatus: 'failed',
      });
      await origGwClose({ drainTimeoutMs: 0 });
      await svc.restartListener({
        host: '127.0.0.1',
        port: fixedPort,
        tls: { key: srvKeyPem2, cert: srvCert2, ca: caCert, requestCert: true },
      });

      // Concurrent restart requests serialize/reject cleanly without leaving orphaned state
      let releaseFirstListen!: () => void;
      const slowGate = new Promise<void>((res) => {
        releaseFirstListen = res;
      });
      let slowCall = 0;
      const concSpy = vi.spyOn(gwPrivate, 'createGateway').mockImplementation((cfg) => {
        slowCall += 1;
        const inner = origCreateGateway(cfg);
        if (slowCall === 1) {
          const origListen = inner.listen.bind(inner);
          inner.listen = async () => {
            await slowGate;
            return origListen();
          };
        }
        return inner;
      });
      const firstRestart = svc.restartListener({
        host: '127.0.0.1',
        port: 0,
        tls: { key: srvKeyPem2, cert: srvCert2, ca: caCert, requestCert: true },
      });
      expect(svc.getStatus()).toMatchObject({
        state: 'restarting',
        restartInProgress: true,
        active: false,
        operationallyReady: false,
      });
      await expect(
        svc.restartListener({
          host: '127.0.0.1',
          port: 0,
          tls: { key: srvKeyPem2, cert: srvCert2, ca: caCert, requestCert: true },
        }),
      ).rejects.toThrow(/already in progress/i);
      releaseFirstListen();
      const afterConcurrent = await firstRestart;
      concSpy.mockRestore();
      expect(svc.getStatus()).toMatchObject({
        listening: true,
        state: 'active',
        restartInProgress: false,
        operationallyReady: true,
        port: afterConcurrent.port,
      });

      // Application shutdown during in-flight restart aborts cleanly with zero orphan listeners
      let releaseShutdownGate!: () => void;
      const shutdownGate = new Promise<void>((res) => {
        releaseShutdownGate = res;
      });
      const shutdownSpy = vi.spyOn(gwPrivate, 'createGateway').mockImplementation((cfg) => {
        const inner = origCreateGateway(cfg);
        const origListen = inner.listen.bind(inner);
        inner.listen = async () => {
          await shutdownGate;
          return origListen();
        };
        return inner;
      });
      const midShutdownRestart = svc.restartListener({
        host: '127.0.0.1',
        port: 0,
        tls: { key: srvKeyPem2, cert: srvCert2, ca: caCert, requestCert: true },
      });
      const destroyPromise = svc.onModuleDestroy();
      releaseShutdownGate();
      await expect(midShutdownRestart).rejects.toThrow(/shutting down|shutdown/i);
      await destroyPromise;
      shutdownSpy.mockRestore();
      expect(svc.getStatus()).toMatchObject({
        listening: false,
        state: 'disabled',
        restartInProgress: false,
        active: false,
        operationallyReady: false,
      });
    } finally {
      await svc.onModuleDestroy();
      if (prevTlsEnv.enabled === undefined) delete process.env.TCP_INGEST_ENABLED;
      else process.env.TCP_INGEST_ENABLED = prevTlsEnv.enabled;
      if (prevTlsEnv.host === undefined) delete process.env.TCP_INGEST_HOST;
      else process.env.TCP_INGEST_HOST = prevTlsEnv.host;
      if (prevTlsEnv.port === undefined) delete process.env.TCP_INGEST_PORT;
      else process.env.TCP_INGEST_PORT = prevTlsEnv.port;
      if (prevTlsEnv.cert === undefined) delete process.env.TCP_INGEST_TLS_CERT_PATH;
      else process.env.TCP_INGEST_TLS_CERT_PATH = prevTlsEnv.cert;
      if (prevTlsEnv.key === undefined) delete process.env.TCP_INGEST_TLS_KEY_PATH;
      else process.env.TCP_INGEST_TLS_KEY_PATH = prevTlsEnv.key;
      if (prevTlsEnv.ca === undefined) delete process.env.TCP_INGEST_TLS_CA_PATH;
      else process.env.TCP_INGEST_TLS_CA_PATH = prevTlsEnv.ca;
      if (prevTlsEnv.mtls === undefined) delete process.env.TCP_INGEST_MTLS_REQUIRED;
      else process.env.TCP_INGEST_MTLS_REQUIRED = prevTlsEnv.mtls;
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('handles concatenated multi-packet TCP chunks, packet-rate flood disconnects, premature client half-close without ERR_STREAM_WRITE_AFTER_END, double startListener guard, and live unpaired->paired upgrade', async () => {
    const deviceForConc: RegisteredProtocolDevice = {
      id: 'dev-conc',
      organizationId: '11111111-1111-4111-8111-111111111111',
      integrationConfigId: 'cfg-conc',
      deviceIdentifier: validImei,
      vehicleId: 'veh-conc-1',
      status: 'ACTIVE',
      allowedProtocols: ['TCP'],
    };

    // 1. Multiple concatenated Codec 8E frames inside a single TCP write chunk + premature half-close during async write
    let releaseSlowPersist!: () => void;
    let holdPersist = false;
    const persistGate = new Promise<void>((res) => {
      releaseSlowPersist = res;
    });
    const receivedLatitudes: number[] = [];
    const gwMulti = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      maxPacketsPerMinute: 3,
      resolveDeviceByImei: async (imei) => (imei === validImei ? deviceForConc : null),
      onVerifiedReadings: async (_dev, readings) => {
        if (holdPersist) await persistGate;
        receivedLatitudes.push(...readings.map((r) => r.latitude));
        return readings.length;
      },
    });
    const { port: multiPort } = await gwMulti.listen();
    try {
      const sock = createConnection({ host: '127.0.0.1', port: multiPort });
      const readBytes = (n: number): Promise<Buffer> =>
        new Promise((resolve, reject) => {
          let buf = Buffer.alloc(0);
          const onData = (c: Buffer) => {
            buf = Buffer.concat([buf, c]);
            if (buf.byteLength >= n) {
              sock.off('data', onData);
              resolve(buf.subarray(0, n));
            }
          };
          sock.on('data', onData);
          sock.once('error', reject);
        });

      const hsP = readBytes(1);
      sock.write(buildImeiHandshake(validImei));
      expect((await hsP)[0]).toBe(0x01);

      const baseTs = Date.now() - 20_000;
      const pkt1 = buildTeltonikaPacket({
        codecId: TELTONIKA_CODEC_8E,
        timestampMs: baseTs,
        latitude: 19.11,
        longitude: 72.81,
        speedKmh: 40,
        angle: 10,
      });
      const pkt2 = buildTeltonikaPacket({
        codecId: TELTONIKA_CODEC_8E,
        timestampMs: baseTs + 2_000,
        latitude: 19.22,
        longitude: 72.82,
        speedKmh: 50,
        angle: 20,
      });
      const acksP = readBytes(8);
      sock.write(Buffer.concat([pkt1, pkt2]));
      const ackBuf = await acksP;
      expect(ackBuf.readUInt32BE(0)).toBe(1);
      expect(ackBuf.readUInt32BE(4)).toBe(1);
      expect(receivedLatitudes).toEqual([19.11, 19.22]);

      // Exceed maxPacketsPerMinute (pkt #3 OK, pkt #4 exceeds limit of 3 -> gateway closes socket)
      const ack3P = readBytes(4);
      sock.write(
        buildTeltonikaPacket({
          codecId: TELTONIKA_CODEC_8E,
          timestampMs: baseTs + 4_000,
          latitude: 19.33,
          longitude: 72.83,
          speedKmh: 55,
          angle: 30,
        }),
      );
      expect((await ack3P).readUInt32BE(0)).toBe(1);

      const closedOnFlood = new Promise<void>((resolve) => sock.once('close', () => resolve()));
      sock.write(
        buildTeltonikaPacket({
          codecId: TELTONIKA_CODEC_8E,
          timestampMs: baseTs + 6_000,
          latitude: 19.44,
          longitude: 72.84,
          speedKmh: 60,
          angle: 40,
        }),
      );
      await closedOnFlood;

      // Client destroys/closes during slow persistence -> safeWrite returns cleanly with zero uncaught errors
      holdPersist = true;
      const asyncSock = createConnection({ host: '127.0.0.1', port: multiPort });
      await new Promise<void>((resolve, reject) => {
        asyncSock.once('data', () => {
          asyncSock.write(
            buildTeltonikaPacket({
              codecId: TELTONIKA_CODEC_8E,
              timestampMs: baseTs + 8_000,
              latitude: 19.55,
              longitude: 72.85,
              speedKmh: 45,
              angle: 50,
            }),
          );
          setTimeout(() => {
            asyncSock.destroy();
            resolve();
          }, 25);
        });
        asyncSock.once('error', reject);
        asyncSock.write(buildImeiHandshake(validImei));
      });
      releaseSlowPersist();
      await new Promise((r) => setTimeout(r, 30));
    } finally {
      await gwMulti.close();
    }

    // 2. TcpTelemetryService guards against double startListener() AND refreshes unpaired -> paired live socket dynamically
    let liveVehicleId: string | null = null;
    const processReadingsLive = vi.fn().mockResolvedValue({
      accepted: 1,
      duplicates: 0,
      rejected: 0,
      telemetry: [],
    });
    const svc = new TcpTelemetryService(
      {
        resolveTcpDeviceByImei: vi.fn(async () => ({
          id: 'dev-live-pair',
          organizationId: '11111111-1111-4111-8111-111111111111',
          integrationConfigId: 'cfg-live-pair',
          deviceIdentifier: validImei,
          vehicleId: liveVehicleId,
        })),
      } as unknown as PrismaService,
      { processReadings: processReadingsLive } as unknown as TelemetryProcessorService,
    );
    try {
      const { port: livePort } = await svc.startListener({ host: '127.0.0.1', port: 0 });
      await expect(svc.startListener({ host: '127.0.0.1', port: 0 })).rejects.toThrow(
        /already active; use restartListener/i,
      );

      const s = createConnection({ host: '127.0.0.1', port: livePort });
      const recv = (n: number): Promise<Buffer> =>
        new Promise((resolve, reject) => {
          let buf = Buffer.alloc(0);
          const onData = (c: Buffer) => {
            buf = Buffer.concat([buf, c]);
            if (buf.byteLength >= n) {
              s.off('data', onData);
              resolve(buf.subarray(0, n));
            }
          };
          s.on('data', onData);
          s.once('error', reject);
        });

      const hsAckP = recv(1);
      s.write(buildImeiHandshake(validImei));
      expect((await hsAckP)[0]).toBe(0x01);

      const retryTs = Date.now() - 5_000;
      const packetBeforePair = buildTeltonikaPacket({
        codecId: TELTONIKA_CODEC_8E,
        timestampMs: retryTs,
        latitude: 19.66,
        longitude: 72.86,
        speedKmh: 38,
        angle: 100,
      });
      const nackP = recv(4);
      s.write(packetBeforePair);
      expect((await nackP).readUInt32BE(0)).toBe(0);
      expect(processReadingsLive).not.toHaveBeenCalled();

      // Operator pairs vehicle while TCP socket stays open -> next retry succeeds with ACK=1 immediately
      liveVehicleId = 'veh-newly-paired';
      const pairedAckP = recv(4);
      s.write(packetBeforePair);
      expect((await pairedAckP).readUInt32BE(0)).toBe(1);
      expect(processReadingsLive).toHaveBeenCalledTimes(1);
      s.destroy();
    } finally {
      await svc.onModuleDestroy();
    }
  });
});

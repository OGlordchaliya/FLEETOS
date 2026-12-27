import { BadRequestException } from '@nestjs/common';
import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { createConnection } from 'node:net';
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
    const rogueCaKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const srvKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const cliKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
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
      pubKey: srvKeys.publicKey,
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
    const cliKeyPem = cliKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

    // Expired server certificate MUST be rejected fail-closed at startup
    const expiredGateway = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      tls: { key: srvKeyPem, cert: expiredSrvCert, ca: caCert, requestCert: true },
      resolveDeviceByImei: async () => null,
      onVerifiedReadings: async () => 1,
    });
    await expect(expiredGateway.listen()).rejects.toThrow(/expired/i);

    const onMtlsReadings = vi.fn().mockResolvedValue(1);
    const mtlsGateway = new TcpTelemetryGateway({
      host: '127.0.0.1',
      port: 0,
      tls: { key: srvKeyPem, cert: srvCert1, ca: caCert, requestCert: true },
      resolveDeviceByImei: async (imei) =>
        imei === validImei
          ? {
              id: 'dev-mtls',
              organizationId: '11111111-1111-4111-8111-111111111111',
              integrationConfigId: 'cfg-mtls',
              deviceIdentifier: validImei,
              vehicleId: 'veh-mtls',
              status: 'ACTIVE',
              allowedProtocols: ['TCP'],
            }
          : null,
      onVerifiedReadings: onMtlsReadings,
    });

    const { port: tlsPort } = await mtlsGateway.listen();
    try {
      expect(mtlsGateway.getTlsMetadata()).toMatchObject({ tlsEnabled: true, mtlsEnabled: true });

      // Valid mTLS connection succeeds end-to-end (IMEI -> Codec 8E -> ACK=1)
      const ackVal = await new Promise<number>((resolve, reject) => {
        const tlsSock = createTlsConnection({
          host: '127.0.0.1',
          port: tlsPort,
          ca: caCert,
          cert: validCliCert,
          key: cliKeyPem,
        });
        let stage = 0;
        tlsSock.once('secureConnect', () => {
          tlsSock.write(buildImeiHandshake(validImei));
        });
        tlsSock.on('data', (chunk) => {
          if (stage === 0) {
            stage = 1;
            expect(chunk[0]).toBe(0x01);
            tlsSock.write(
              buildTeltonikaPacket({
                codecId: TELTONIKA_CODEC_8E,
                timestampMs: Date.now() - 2_000,
                latitude: 19.076,
                longitude: 72.8777,
                speedKmh: 50,
                angle: 90,
              }),
            );
          } else {
            const val = chunk.readUInt32BE(0);
            tlsSock.destroy();
            resolve(val);
          }
        });
        tlsSock.once('error', reject);
      });
      expect(ackVal).toBe(1);
      expect(onMtlsReadings).toHaveBeenCalledTimes(1);

      // Untrusted client CA cert MUST fail TLS handshake cleanly
      await expect(
        new Promise<void>((resolve, reject) => {
          const badCli = createTlsConnection({
            host: '127.0.0.1',
            port: tlsPort,
            ca: rogueCaCert,
            cert: untrustedCliCert,
            key: cliKeyPem,
          });
          badCli.once('error', reject);
          badCli.once('secureConnect', () => {
            badCli.destroy();
            resolve();
          });
        }),
      ).rejects.toThrow();

      // Hot-rotate to valid renewed cert; reject rotating to expired cert
      const rotated = mtlsGateway.reloadTlsCertificates({
        key: srvKeyPem,
        cert: srvCert2,
        ca: caCert,
        requestCert: true,
      });
      expect(Date.parse(rotated.validTo)).toBeGreaterThan(Date.now());
      expect(() =>
        mtlsGateway.reloadTlsCertificates({
          key: srvKeyPem,
          cert: expiredSrvCert,
          ca: caCert,
          requestCert: true,
        }),
      ).toThrow(/expired/i);
    } finally {
      await mtlsGateway.close();
    }
  });
});

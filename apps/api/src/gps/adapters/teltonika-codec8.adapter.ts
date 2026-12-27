import { createHash } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import { IngestProtocol, TelemetryDataSource } from '@fleetos/shared-types';
import type { RawTelemetryReading } from './gps-provider-adapter.interface';
import {
  type GpsProtocolDecoderAdapter,
  PROTOCOL_MAX_FUTURE_SKEW_MS,
  PROTOCOL_MAX_PAST_SKEW_MS,
  type ProtocolDecodeResult,
  type ProtocolPacketFrame,
  type ProtocolTransport,
} from './protocol-ingestion.interface';

export const TELTONIKA_CODEC_8 = 0x08;
export const TELTONIKA_CODEC_8E = 0x8e;
export const TELTONIKA_MAX_FRAME_BYTES = 64 * 1024;
export const TELTONIKA_MAX_RECORDS_PER_PACKET = 250;

/**
 * Standard Teltonika CRC-16/IBM (ANSI/MODBUS reflected polynomial 0xA001, init 0x0000, xorout 0x0000).
 * Computed strictly over [Codec ID .. Number of Data 2], excluding Preamble, Data Length, and CRC-16.
 */
export function computeTeltonikaCrc16Ibm(data: Buffer): number {
  let crc = 0x0000;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i]!;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x0001) !== 0) {
        crc = ((crc >>> 1) ^ 0xa001) & 0xffff;
      } else {
        crc = (crc >>> 1) & 0xffff;
      }
    }
  }
  return crc;
}

/**
 * Validates standard 15-digit IMEI format using the Luhn check-digit algorithm.
 */
export function isValidImei(imei: string): boolean {
  if (!/^\d{15}$/.test(imei)) return false;
  let sum = 0;
  for (let i = 0; i < 15; i++) {
    let digit = imei.charCodeAt(i) - 48;
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

/**
 * Parses Teltonika TCP initial IMEI handshake: [2B big-endian length][N bytes ASCII IMEI].
 * Returns null if more bytes are needed, or throws BadRequestException on invalid framing/IMEI.
 */
export function parseTeltonikaImeiHandshake(
  buffer: Buffer,
): { imei: string; bytesConsumed: number } | null {
  if (buffer.byteLength < 2) return null;
  const len = buffer.readUInt16BE(0);
  if (len < 15 || len > 17) {
    throw new BadRequestException(`Invalid Teltonika IMEI handshake length: ${len}.`);
  }
  if (buffer.byteLength < 2 + len) return null;

  const imei = buffer.subarray(2, 2 + len).toString('ascii').trim();
  if (!isValidImei(imei)) {
    throw new BadRequestException('Invalid Teltonika IMEI format or Luhn checksum.');
  }
  return { imei, bytesConsumed: 2 + len };
}

/**
 * Encodes Teltonika TCP 4-byte big-endian record acceptance acknowledgement.
 */
export function buildTeltonikaRecordAck(acceptedCount: number): Buffer {
  const safeCount = Math.max(0, Math.min(Math.trunc(acceptedCount), 0xffffffff));
  const ack = Buffer.allocUnsafe(4);
  ack.writeUInt32BE(safeCount, 0);
  return ack;
}

function ensureRemaining(buffer: Buffer, offset: number, needed: number, context: string): void {
  if (needed < 0 || offset + needed > buffer.byteLength) {
    throw new BadRequestException(`Truncated Teltonika AVL packet while reading ${context}.`);
  }
}

function readBigUInt64AsNumber(buffer: Buffer, offset: number): number {
  const value = buffer.readBigUInt64BE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new BadRequestException('Teltonika timestamp overflows safe integer range.');
  }
  return Number(value);
}

/**
 * Official Teltonika Codec 8 (0x08) & Codec 8 Extended (0x8E) binary AVL packet decoder.
 * Reference: wiki.teltonika-gps.com/view/Codec
 * - Validates preamble (0x00000000), Data Field Length, Codec ID, N1 === N2, and CRC-16/IBM.
 * - Maps standard documented AVL IO IDs (239 Ignition, 16 Odometer m->km, 66 Ext V, 67 Bat V, 21 GSM, 69 GNSS).
 * - Never fabricates missing telemetry values; rejects (0, 0) no-fix and out-of-window timestamps.
 * Honest status: physical hardware model/firmware bench verification remains pending (D-06).
 */
export class TeltonikaCodec8ProtocolAdapter implements GpsProtocolDecoderAdapter {
  readonly adapterCode = 'TELTONIKA_CODEC8';
  readonly transport: ProtocolTransport = 'TCP';
  readonly isImplemented = true;
  readonly blockedReason =
    'Codec 8/8E binary decoder implemented from official Teltonika Wiki specs; physical GPS device model, firmware, IO map, and live bench packet captures remain pending (D-06).';
  readonly requiredExternalSpec =
    'Actual physical device manufacturer/model confirmation, firmware version, custom IO element ID map, and real bench packet captures.';

  decodePacket(frame: ProtocolPacketFrame): ProtocolDecodeResult {
    if (frame.transport !== 'TCP') {
      throw new BadRequestException(`Unsupported transport ${frame.transport} for ${this.adapterCode}.`);
    }
    const buf = frame.rawPayload;
    if (!Buffer.isBuffer(buf) || buf.byteLength < 15) {
      throw new BadRequestException('Teltonika AVL packet is empty or shorter than minimum 15 bytes.');
    }
    if (buf.byteLength > TELTONIKA_MAX_FRAME_BYTES) {
      throw new BadRequestException(`Teltonika AVL packet exceeds ${TELTONIKA_MAX_FRAME_BYTES} byte limit.`);
    }

    const preamble = buf.readUInt32BE(0);
    if (preamble !== 0x00000000) {
      throw new BadRequestException('Invalid Teltonika preamble (expected 0x00000000).');
    }

    const dataFieldLength = buf.readUInt32BE(4);
    if (dataFieldLength < 3 || dataFieldLength > TELTONIKA_MAX_FRAME_BYTES) {
      throw new BadRequestException(`Invalid Teltonika data field length: ${dataFieldLength}.`);
    }

    const expectedTotalLength = 8 + dataFieldLength + 4;
    if (buf.byteLength !== expectedTotalLength) {
      throw new BadRequestException(
        `Teltonika packet length mismatch (expected ${expectedTotalLength}, received ${buf.byteLength}).`,
      );
    }

    const dataField = buf.subarray(8, 8 + dataFieldLength);
    const providedCrc = buf.readUInt32BE(8 + dataFieldLength);
    const computedCrc = computeTeltonikaCrc16Ibm(dataField);
    if (providedCrc !== computedCrc) {
      throw new BadRequestException('Teltonika CRC-16/IBM checksum verification failed.');
    }

    const codecId = dataField.readUInt8(0);
    if (codecId !== TELTONIKA_CODEC_8 && codecId !== TELTONIKA_CODEC_8E) {
      throw new BadRequestException(`Unsupported Teltonika Codec ID: 0x${codecId.toString(16)}.`);
    }
    const isExtended = codecId === TELTONIKA_CODEC_8E;

    const recordCount1 = dataField.readUInt8(1);
    if (recordCount1 === 0 || recordCount1 > TELTONIKA_MAX_RECORDS_PER_PACKET) {
      throw new BadRequestException(`Invalid Teltonika AVL record count: ${recordCount1}.`);
    }

    const deviceIdentifier = frame.authenticatedDeviceIdentifier?.trim() ?? '';
    if (!deviceIdentifier) {
      throw new BadRequestException('Authenticated IMEI device identity is required to decode Teltonika AVL packets.');
    }

    let offset = 2;
    const readings: RawTelemetryReading[] = [];
    const rejectedReasons: string[] = [];

    for (let r = 0; r < recordCount1; r++) {
      ensureRemaining(dataField, offset, 24, `AVL record #${r + 1} header`);
      const timestampMs = readBigUInt64AsNumber(dataField, offset);
      offset += 8;

      const priority = dataField.readUInt8(offset);
      offset += 1;

      const lonRaw = dataField.readInt32BE(offset);
      offset += 4;
      const latRaw = dataField.readInt32BE(offset);
      offset += 4;
      const altitudeMeters = dataField.readInt16BE(offset);
      offset += 2;
      const angle = dataField.readUInt16BE(offset);
      offset += 2;
      const satellites = dataField.readUInt8(offset);
      offset += 1;
      const speedKmh = dataField.readUInt16BE(offset);
      offset += 2;

      const idSize = isExtended ? 2 : 1;
      const countSize = isExtended ? 2 : 1;
      const readId = (): number => {
        ensureRemaining(dataField, offset, idSize, 'IO ID');
        const id = isExtended ? dataField.readUInt16BE(offset) : dataField.readUInt8(offset);
        offset += idSize;
        return id;
      };
      const readCount = (): number => {
        ensureRemaining(dataField, offset, countSize, 'IO count');
        const count = isExtended ? dataField.readUInt16BE(offset) : dataField.readUInt8(offset);
        offset += countSize;
        return count;
      };

      const eventIoId = readId();
      readCount(); // NTotal

      let ignitionOn: boolean | null = null;
      let odometerKm: number | null = null;
      const sensors: Record<string, string | number | boolean | null> = {
        codecId: isExtended ? '0x8E' : '0x08',
        priority,
        satellites,
        altitudeMeters,
      };
      if (eventIoId > 0) sensors['eventIoId'] = eventIoId;

      const applyIo = (id: number, value: number) => {
        if (id === 239) {
          ignitionOn = value === 1;
        } else if (id === 16 && value >= 0) {
          odometerKm = Math.round((value / 1000) * 100) / 100;
        } else if (id === 66) {
          sensors['externalVoltageMv'] = value;
        } else if (id === 67) {
          sensors['batteryVoltageMv'] = value;
        } else if (id === 21) {
          sensors['gsmSignal'] = value;
        } else if (id === 69) {
          sensors['gnssStatus'] = value;
        }
      };

      for (const byteWidth of [1, 2, 4, 8] as const) {
        const count = readCount();
        for (let i = 0; i < count; i++) {
          const ioId = readId();
          ensureRemaining(dataField, offset, byteWidth, `${byteWidth}-byte IO value`);
          let value: number;
          if (byteWidth === 1) value = dataField.readUInt8(offset);
          else if (byteWidth === 2) value = dataField.readUInt16BE(offset);
          else if (byteWidth === 4) value = dataField.readUInt32BE(offset);
          else value = readBigUInt64AsNumber(dataField, offset);
          offset += byteWidth;
          applyIo(ioId, value);
        }
      }

      if (isExtended) {
        const nxCount = readCount();
        for (let i = 0; i < nxCount; i++) {
          const ioId = readId();
          ensureRemaining(dataField, offset, 2, 'NX IO length');
          const valueLen = dataField.readUInt16BE(offset);
          offset += 2;
          ensureRemaining(dataField, offset, valueLen, 'NX IO bytes');
          if (valueLen <= 32) {
            sensors[`io_${ioId}_hex`] = dataField.subarray(offset, offset + valueLen).toString('hex');
          }
          offset += valueLen;
        }
      }

      const latitude = latRaw / 1e7;
      const longitude = lonRaw / 1e7;

      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180 ||
        (Math.abs(latitude) < 1e-6 && Math.abs(longitude) < 1e-6)
      ) {
        rejectedReasons.push(`record_${r}_invalid_coordinates`);
        continue;
      }

      const deltaMs = timestampMs - frame.receivedAt.getTime();
      if (
        timestampMs <= 0 ||
        deltaMs > PROTOCOL_MAX_FUTURE_SKEW_MS ||
        -deltaMs > PROTOCOL_MAX_PAST_SKEW_MS
      ) {
        rejectedReasons.push(`record_${r}_out_of_window_timestamp`);
        continue;
      }

      if (speedKmh > 300) {
        rejectedReasons.push(`record_${r}_implausible_speed`);
        continue;
      }

      readings.push({
        deviceIdentifier,
        latitude,
        longitude,
        speedKmh,
        heading: angle <= 360 ? angle : null,
        ignitionOn,
        odometerKm,
        accuracyMeters: null,
        fuelLevelPct: null,
        sensors,
        ingestProtocol: IngestProtocol.TCP_GATEWAY,
        recordedAt: new Date(timestampMs).toISOString(),
        dataSource: TelemetryDataSource.THIRD_PARTY_HARDWARE,
        isSimulated: false,
      });
    }

    ensureRemaining(dataField, offset, 1, 'Number of Data 2');
    const recordCount2 = dataField.readUInt8(offset);
    offset += 1;
    if (recordCount2 !== recordCount1) {
      throw new BadRequestException(
        `Teltonika record count mismatch (N1=${recordCount1}, N2=${recordCount2}).`,
      );
    }
    if (offset !== dataField.byteLength) {
      throw new BadRequestException('Unexpected trailing bytes in Teltonika AVL data field.');
    }
    if (readings.length === 0) {
      throw new BadRequestException(
        `No valid Teltonika AVL readings decoded (${rejectedReasons.join(', ') || 'empty'}).`,
      );
    }

    const frameDigest = createHash('sha256').update(dataField).digest('hex').slice(0, 16);
    const packetFingerprint = `${deviceIdentifier}:teltonika:${computedCrc.toString(16)}:${frameDigest}:${recordCount1}:${readings[0]!.recordedAt}`;
    return { readings, packetFingerprint, rejectedReasons };
  }
}

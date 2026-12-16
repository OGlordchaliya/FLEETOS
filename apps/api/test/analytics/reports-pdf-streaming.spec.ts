import { Readable } from 'node:stream';
import { ReportType } from '@fleetos/shared-types';
import { describe, expect, it } from 'vitest';
import { renderReportAsPdf } from '../../src/reports/pdf-renderer';
import { createCsvReportStream } from '../../src/reports/reports.service';

describe('Phase I PDF Rendering & Streaming Formula-Safe CSV Exports (I-01 to I-05)', () => {
  const sampleReport = {
    reportType: ReportType.COST_PER_KM,
    title: 'Cost per Kilometre Report',
    generatedAt: '2026-12-15T12:00:00.000Z',
    dateRange: { from: '2026-11-15T00:00:00.000Z', to: '2026-12-15T23:59:59.999Z' },
    columns: ['registrationNumber', 'distanceKm', 'totalCost', 'costPerKm', 'notes'],
    rows: Array.from({ length: 120 }, (_, i) => ({
      registrationNumber: `MH-12-${String(i).padStart(3, '0')}`,
      distanceKm: 500 + i,
      totalCost: 10000 + i * 10,
      costPerKm: 20,
      notes: i === 0 ? '=SUM(A1:A2)' : 'Normal run',
    })),
    summary: { vehicleCount: 120, totalCost: 1271400 },
    containsSimulatedData: false,
    containsEstimatedData: false,
  };

  it('I-02: generates valid multi-page PDF 1.4 binary with escaped text and EOF marker', () => {
    const pdf = renderReportAsPdf(sampleReport);
    const content = pdf.toString('utf8');
    expect(pdf.subarray(0, 8).toString('utf8')).toBe('%PDF-1.4');
    expect(content).toContain('/Type /Catalog');
    expect(content).toContain('/Count 3'); // 128 lines / 44 per page -> 3 pages
    expect(content).toContain('Cost per Kilometre Report');
    expect(content.trimEnd().endsWith('%%EOF')).toBe(true);
  });

  it('I-05: streams CSV rows incrementally with formula-injection neutralization and bounded chunking', async () => {
    const stream = createCsvReportStream(sampleReport);
    expect(stream).toBeInstanceOf(Readable);

    const chunks: string[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk));
    }
    const output = chunks.join('');
    expect(chunks.length).toBeGreaterThan(2); // Incremental streaming chunks
    expect(output).toContain("'=SUM(A1:A2)");
    expect(output.split('\r\n')).toHaveLength(121); // header + 120 rows
  });
});

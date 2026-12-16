import type { ReportResponse } from '@fleetos/shared-types';

function escapePdfText(value: string): string {
  return value
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Dependency-free, multi-page PDF 1.4 generator for FleetOS operational reports.
 */
export function renderReportAsPdf(report: ReportResponse): Buffer {
  const lines: string[] = [
    report.title,
    `Generated: ${report.generatedAt}`,
    `Range: ${report.dateRange.from} to ${report.dateRange.to}`,
    `Simulated Data: ${report.containsSimulatedData ? 'YES' : 'NO'} | Estimated Data: ${report.containsEstimatedData ? 'YES' : 'NO'}`,
    `Summary: ${Object.entries(report.summary)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(' | ')}`,
    '------------------------------------------------------------------------',
    report.columns.join(' | ').slice(0, 110),
    '------------------------------------------------------------------------',
  ];

  for (const row of report.rows) {
    const line = report.columns
      .map((col) => {
        const val = row[col];
        return val === null || val === undefined ? '' : String(val);
      })
      .join(' | ')
      .slice(0, 115);
    lines.push(line);
  }

  const linesPerPage = 44;
  const pages: string[][] = [];
  for (let i = 0; i < Math.max(lines.length, 1); i += linesPerPage) {
    pages.push(lines.slice(i, i + linesPerPage));
  }

  // Object layout: 1=Catalog, 2=Pages, 3=Font, then per page (PageObj, ContentObj)
  const objects: string[] = [];
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  const pageObjectIds: number[] = [];
  const pageBodies: string[] = [];

  pages.forEach((pageLines, idx) => {
    const pageObjId = 4 + idx * 2;
    const contentObjId = pageObjId + 1;
    pageObjectIds.push(pageObjId);

    const commands: string[] = ['BT', '/F1 9 Tf', '40 760 Td', '14 TL'];
    for (const text of pageLines) {
      commands.push(`(${escapePdfText(text)}) Tj`, 'T*');
    }
    commands.push('ET');
    const stream = commands.join('\n');

    pageBodies.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
      `${contentObjId} 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
    );
  });

  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjectIds.length} >>\nendobj\n`,
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    ...pageBodies,
  );

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]!).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

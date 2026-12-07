import { PassThrough } from 'node:stream';
import PDFDocument from 'pdfkit';
import type { PdfFormattingOptions } from '../../shared/types/tenant.ts';

export interface PdfColumnDefinition {
  readonly key: string;
  readonly header: string;
  readonly widthWeight: number;
  readonly align?: 'left' | 'right' | 'center';
}

export interface PdfSummaryItem {
  readonly label: string;
  readonly value: string;
}

export interface PdfReportInput {
  readonly organizationName: string;
  readonly organizationCode: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly generatedAt: Date;
  readonly generatedByEmail?: string | null;
  readonly columns: readonly PdfColumnDefinition[];
  readonly rows: AsyncIterable<Record<string, unknown>> | readonly Record<string, unknown>[];
  readonly summaryItems?: readonly PdfSummaryItem[];
  readonly formatting?: PdfFormattingOptions;
}

function formatCellValue(val: unknown): string {
  if (val === null || val === undefined) {
    return '—';
  }
  if (val instanceof Date) {
    return val.toISOString().replace('T', ' ').slice(0, 19);
  }
  if (typeof val === 'boolean') {
    return val ? 'Yes' : 'No';
  }
  if (typeof val === 'object') {
    return JSON.stringify(val);
  }
  return String(val);
}

export async function generateConfigurablePdfBuffer(
  input: PdfReportInput,
): Promise<{ stream: PassThrough; rowCount: number; done: Promise<Buffer> }> {
  const formatting = input.formatting ?? {};
  const layout =
    formatting.orientation === 'landscape' ? 'landscape' : 'portrait';
  const includePageNumbers = formatting.includePageNumbers !== false;
  const includeSummary = formatting.includeSummary !== false;

  const doc = new PDFDocument({
    size: 'A4',
    layout,
    margin: 40,
    bufferPages: true,
    info: {
      Title: input.title,
      Author: `${input.organizationName} (M2 Report)`,
      Subject: input.subtitle ?? input.title,
      CreationDate: input.generatedAt,
    },
  });

  const chunks: Buffer[] = [];
  const passThrough = new PassThrough();
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      passThrough.write(chunk);
    });
    doc.on('end', () => {
      passThrough.end();
      resolve(Buffer.concat(chunks));
    });
    doc.on('error', (err) => {
      passThrough.destroy(err);
      reject(err);
    });
  });

  const pageWidth = doc.page.width;
  const pageHeight = doc.page.height;
  const margin = 40;
  const contentWidth = pageWidth - margin * 2;
  const bottomLimit = pageHeight - 54;

  // Branded Report Header
  const drawDocumentHeader = () => {
    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(9)
      .text(
        `M2 REPORT  |  ${input.organizationName.toUpperCase()} (${input.organizationCode})`,
        margin,
        margin,
      );

    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(17)
      .text(input.title, margin, margin + 16, { width: contentWidth });

    const subtitleText = formatting.subtitle ?? input.subtitle;
    let cursorY = doc.y + 4;
    if (subtitleText) {
      doc
        .fillColor('#475569')
        .font('Helvetica')
        .fontSize(10)
        .text(subtitleText, margin, cursorY, { width: contentWidth });
      cursorY = doc.y + 4;
    }

    const metaLine = [
      `Generated: ${input.generatedAt.toISOString().replace('T', ' ').slice(0, 19)} UTC`,
      input.generatedByEmail ? `Requested by: ${input.generatedByEmail}` : null,
    ]
      .filter(Boolean)
      .join('   •   ');

    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(8.5)
      .text(metaLine, margin, cursorY, { width: contentWidth });

    cursorY = doc.y + 8;
    doc
      .moveTo(margin, cursorY)
      .lineTo(margin + contentWidth, cursorY)
      .lineWidth(1)
      .strokeColor('#CBD5E1')
      .stroke();

    doc.y = cursorY + 12;
  };

  drawDocumentHeader();

  // Optional KPI Summary Cards
  if (includeSummary && input.summaryItems && input.summaryItems.length > 0) {
    const items = input.summaryItems.slice(0, 4);
    const gap = 8;
    const boxWidth = (contentWidth - gap * (items.length - 1)) / items.length;
    const boxHeight = 44;
    const startY = doc.y;

    items.forEach((item, idx) => {
      const x = margin + idx * (boxWidth + gap);
      doc
        .roundedRect(x, startY, boxWidth, boxHeight, 4)
        .fillAndStroke('#F8FAFC', '#E2E8F0');
      doc
        .fillColor('#64748B')
        .font('Helvetica')
        .fontSize(7.5)
        .text(item.label.toUpperCase(), x + 8, startY + 7, {
          width: boxWidth - 16,
          ellipsis: true,
        });
      doc
        .fillColor('#0F172A')
        .font('Helvetica-Bold')
        .fontSize(12)
        .text(item.value, x + 8, startY + 20, {
          width: boxWidth - 16,
          ellipsis: true,
        });
    });

    doc.y = startY + boxHeight + 14;
  }

  // Table Geometry
  const totalWeight = input.columns.reduce((sum, col) => sum + col.widthWeight, 0) || 1;
  const colWidths = input.columns.map(
    (col) => (col.widthWeight / totalWeight) * contentWidth,
  );

  const drawTableHeader = () => {
    const headerY = doc.y;
    const headerHeight = 22;
    doc.rect(margin, headerY, contentWidth, headerHeight).fill('#0F172A');

    let x = margin;
    input.columns.forEach((col, idx) => {
      const w = colWidths[idx];
      doc
        .fillColor('#FFFFFF')
        .font('Helvetica-Bold')
        .fontSize(8)
        .text(col.header, x + 5, headerY + 7, {
          width: Math.max(12, w - 10),
          align: col.align ?? 'left',
          ellipsis: true,
          lineBreak: false,
        });
      x += w;
    });

    doc.y = headerY + headerHeight;
  };

  drawTableHeader();

  let rowCount = 0;
  for await (const row of input.rows) {
    const rowValues = input.columns.map((col) => formatCellValue(row[col.key]));
    doc.font('Helvetica').fontSize(8);

    // Compute dynamic row height based on wrapped text
    let maxTextHeight = 12;
    rowValues.forEach((text, idx) => {
      const w = Math.max(12, colWidths[idx] - 10);
      const h = doc.heightOfString(text, { width: w });
      if (h > maxTextHeight) {
        maxTextHeight = h;
      }
    });
    const rowHeight = Math.min(84, Math.max(20, maxTextHeight + 10));

    if (doc.y + rowHeight > bottomLimit) {
      doc.addPage();
      doc
        .fillColor('#64748B')
        .font('Helvetica-Bold')
        .fontSize(8)
        .text(
          `${input.organizationName} — ${input.title} (continued)`,
          margin,
          margin - 12,
        );
      doc.y = margin + 4;
      drawTableHeader();
    }

    const rowY = doc.y;
    if (rowCount % 2 === 1) {
      doc.rect(margin, rowY, contentWidth, rowHeight).fill('#F8FAFC');
    }

    let x = margin;
    rowValues.forEach((text, idx) => {
      const col = input.columns[idx];
      const w = colWidths[idx];
      doc
        .fillColor('#1E293B')
        .font('Helvetica')
        .fontSize(8)
        .text(text, x + 5, rowY + 5, {
          width: Math.max(12, w - 10),
          height: rowHeight - 6,
          align: col.align ?? 'left',
          ellipsis: true,
        });
      x += w;
    });

    doc
      .moveTo(margin, rowY + rowHeight)
      .lineTo(margin + contentWidth, rowY + rowHeight)
      .lineWidth(0.5)
      .strokeColor('#E2E8F0')
      .stroke();

    doc.y = rowY + rowHeight;
    rowCount += 1;
  }

  // Page numbering footer pass across all buffered pages
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    const footerY = doc.page.height - 32;
    doc
      .moveTo(margin, footerY - 6)
      .lineTo(margin + contentWidth, footerY - 6)
      .lineWidth(0.5)
      .strokeColor('#CBD5E1')
      .stroke();

    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(8)
      .text(
        `M2 Report  •  ${input.organizationName}  •  Confidential`,
        margin,
        footerY,
        { width: contentWidth / 2, lineBreak: false },
      );

    if (includePageNumbers) {
      doc
        .fillColor('#475569')
        .font('Helvetica-Bold')
        .fontSize(8)
        .text(
          `Page ${i + 1} of ${range.count}`,
          margin + contentWidth / 2,
          footerY,
          { width: contentWidth / 2, align: 'right', lineBreak: false },
        );
    }
  }

  doc.end();
  await done;
  return { stream: passThrough, rowCount, done };
}

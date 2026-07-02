// pdfkit → Buffer helpers. Pure JS, no native modules, Windows-friendly. Standard fonts
// (Helvetica/Times) embed automatically; pdfkit handles line-wrapping and page breaks, which is
// what multi-page purchase agreements need.

import PDFDocument from 'pdfkit';

export interface DocBlock {
  kind: 'title' | 'heading' | 'para' | 'clause' | 'kv' | 'spacer' | 'signature';
  text?: string;
  /** for 'kv' rows */
  key?: string;
  value?: string;
  /** for 'clause' numbering */
  n?: number;
}

/** Render a sequence of blocks into a text PDF Buffer. */
export function renderTextPdf(blocks: DocBlock[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: 64 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    for (const b of blocks) {
      switch (b.kind) {
        case 'title':
          doc.font('Times-Bold').fontSize(16).text(b.text ?? '', { align: 'center' });
          doc.moveDown(0.5);
          break;
        case 'heading':
          doc.moveDown(0.4).font('Times-Bold').fontSize(11.5).text(b.text ?? '');
          doc.moveDown(0.2);
          break;
        case 'para':
          doc.font('Times-Roman').fontSize(10.5).text(b.text ?? '', { align: 'left', lineGap: 2 });
          doc.moveDown(0.35);
          break;
        case 'clause':
          doc.font('Times-Roman').fontSize(10.5).text(`${b.n}. ${b.text ?? ''}`, { align: 'left', lineGap: 2 });
          doc.moveDown(0.35);
          break;
        case 'kv':
          doc.font('Times-Roman').fontSize(10.5);
          doc.text(`${b.key}: `, { continued: true }).font('Times-Bold').text(b.value ?? '').font('Times-Roman');
          break;
        case 'spacer':
          doc.moveDown(1);
          break;
        case 'signature':
          doc.moveDown(1.2).font('Times-Roman').fontSize(10.5).text(b.text ?? '');
          doc.moveDown(0.2).text('_______________________________     Date: ______________');
          break;
      }
    }
    doc.end();
  });
}

/**
 * Image-only PDF (no text layer) — embeds a JPEG on a full page. Exercises Maria's vision path.
 * `jpeg` is the raw JPEG buffer.
 */
export function renderImagePdf(jpeg: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: 0 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      doc.image(jpeg, 0, 0, { fit: [612, 792], align: 'center', valign: 'center' });
    } catch (e) {
      // If the JPEG can't be embedded, fall back to a blank page (still a valid, text-less PDF).
      doc.rect(0, 0, 612, 792).fill('#e8e8e8');
    }
    doc.end();
  });
}

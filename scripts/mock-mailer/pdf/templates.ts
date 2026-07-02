// Attachment generators. Each contract template returns DocBlock[] built from the beat's `data`
// (dates/amounts already resolved to strings by run.ts). The dispatcher renderAttachment() turns an
// AttachmentSpec into { filename, content, contentType } ready for nodemailer.

import { renderTextPdf, renderImagePdf, type DocBlock } from './render.js';
import type { AttachmentSpec } from '../scenarios/types.js';

type Data = Record<string, string | number>;
const s = (d: Data, k: string, dflt = '________') => (d[k] !== undefined ? String(d[k]) : dflt);

// A minimal valid 1×1 JPEG — used for the non-PDF photo edge case and the image-only "scanned" PDF.
const TINY_JPEG_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRof' +
  'Hh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwh' +
  'MjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAAR' +
  'CAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAA' +
  'AgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkK' +
  'FhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWG' +
  'h4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl' +
  '5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREA' +
  'AgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYk' +
  'NOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOE' +
  'hYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk' +
  '5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD//2Q==';

function tinyJpeg(): Buffer {
  return Buffer.from(TINY_JPEG_B64, 'base64');
}

// ── Contract templates ─────────────────────────────────────────────────────

function purchaseAgreement(d: Data): DocBlock[] {
  return [
    { kind: 'title', text: 'RESIDENTIAL PURCHASE AGREEMENT' },
    { kind: 'para', text: `This Residential Purchase Agreement ("Agreement") is made as of ${s(d, 'contractDate')} by and between ${s(d, 'buyer', 'Buyer')} ("Buyer") and ${s(d, 'seller', 'Seller')} ("Seller").` },
    { kind: 'heading', text: '1. PROPERTY' },
    { kind: 'para', text: `Buyer agrees to purchase the real property located at ${s(d, 'address')} ("Property"), together with all improvements and the inclusions listed in Section 7.` },
    { kind: 'heading', text: '2. PURCHASE PRICE' },
    { kind: 'kv', key: 'Total Purchase Price', value: `$${s(d, 'price')}` },
    { kind: 'kv', key: 'Earnest Money Deposit', value: `$${s(d, 'earnest')} (held in escrow by ${s(d, 'escrowAgent', 'the title company')})` },
    { kind: 'kv', key: 'Financing', value: s(d, 'financing', 'Conventional loan') },
    { kind: 'heading', text: '3. CLOSING' },
    { kind: 'para', text: `Closing shall occur on or before ${s(d, 'closingDate')} ("Closing Date"), at which time ownership shall transfer to Buyer. TIME IS OF THE ESSENCE as to all dates and deadlines in this Agreement.` },
    { kind: 'heading', text: '4. INSPECTION CONTINGENCY' },
    { kind: 'para', text: `Buyer shall have until ${s(d, 'inspectionDeadline')} (the "Inspection Deadline") to complete inspections and, at Buyer's sole discretion, terminate this Agreement and receive a full refund of the Earnest Money. Failure to terminate by the Inspection Deadline constitutes acceptance of the Property's condition.` },
    { kind: 'heading', text: '5. FINANCING CONTINGENCY' },
    { kind: 'para', text: `This Agreement is contingent upon Buyer obtaining loan approval on or before ${s(d, 'financingDeadline')} (the "Financing Deadline"). If Buyer is unable to obtain financing by that date, Buyer may terminate and the Earnest Money shall be refunded.` },
    { kind: 'heading', text: '6. APPRAISAL CONTINGENCY' },
    { kind: 'para', text: `This Agreement is contingent upon the Property appraising for at least the Purchase Price. The appraisal shall be ordered by Buyer's lender.` },
    { kind: 'heading', text: '7. INCLUSIONS' },
    { kind: 'para', text: `The following items convey with the Property: ${s(d, 'inclusions', 'all built-in appliances, window coverings, and attached fixtures')}.` },
    { kind: 'heading', text: '8. POSSESSION' },
    { kind: 'para', text: `${s(d, 'possession', 'Possession shall transfer to Buyer at Closing.')}` },
    { kind: 'signature', text: `Buyer: ${s(d, 'buyer', 'Buyer')}` },
    { kind: 'signature', text: `Seller: ${s(d, 'seller', 'Seller')}` },
  ];
}

function counterOffer(d: Data): DocBlock[] {
  return [
    { kind: 'title', text: 'SELLER COUNTER-OFFER' },
    { kind: 'para', text: `RE: Offer on ${s(d, 'address')} dated ${s(d, 'offerDate')}.` },
    { kind: 'para', text: `Seller ${s(d, 'seller', '')} responds to Buyer's offer with the following counter-terms. All other terms of the original offer remain unchanged.` },
    { kind: 'clause', n: 1, text: `Purchase Price: countered to $${s(d, 'counterPrice')} (Buyer offered $${s(d, 'offerPrice')}).` },
    { kind: 'clause', n: 2, text: `Closing Date: ${s(d, 'closingDate')}.` },
    { kind: 'clause', n: 3, text: `${s(d, 'extraTerm', 'Seller to complete no repairs; Property conveys in present condition.')}` },
    { kind: 'para', text: `This counter-offer expires at ${s(d, 'expiry', '5:00 PM on the second business day after delivery')}.` },
    { kind: 'signature', text: `Seller: ${s(d, 'seller', 'Seller')}` },
  ];
}

function inspectionReport(d: Data): DocBlock[] {
  return [
    { kind: 'title', text: 'HOME INSPECTION REPORT' },
    { kind: 'kv', key: 'Property', value: s(d, 'address') },
    { kind: 'kv', key: 'Inspection Date', value: s(d, 'inspectionDate') },
    { kind: 'kv', key: 'Inspector', value: s(d, 'inspector', 'Precision Home Inspections') },
    { kind: 'heading', text: 'SUMMARY OF FINDINGS' },
    { kind: 'para', text: s(d, 'summary', 'The home is in generally serviceable condition for its age. The items below warrant attention.') },
    { kind: 'heading', text: 'MAJOR ITEMS' },
    { kind: 'clause', n: 1, text: s(d, 'item1', 'HVAC: condenser is at end of expected service life; recommend evaluation/replacement budgeting.') },
    { kind: 'clause', n: 2, text: s(d, 'item2', 'Roof: several cracked shingles on the south slope; localized repair recommended.') },
    { kind: 'clause', n: 3, text: s(d, 'item3', 'Water heater: functional; installed unit is nearing typical replacement age.') },
    { kind: 'heading', text: 'SAFETY' },
    { kind: 'para', text: s(d, 'safety', 'Electrical panel is a standard modern breaker panel; no immediate hazards observed. GFCI protection recommended at exterior outlets.') },
    { kind: 'para', text: 'This report reflects visual observation only and is not a warranty.' },
  ];
}

function repairAddendum(d: Data): DocBlock[] {
  return [
    { kind: 'title', text: 'AMENDMENT — REPAIR REQUEST' },
    { kind: 'para', text: `RE: ${s(d, 'address')}. Pursuant to the inspection contingency, Buyer requests the following prior to Closing:` },
    { kind: 'clause', n: 1, text: s(d, 'req1', 'Replace the HVAC condenser unit with a comparable new unit.') },
    { kind: 'clause', n: 2, text: s(d, 'req2', 'Repair cracked shingles on the south roof slope by a licensed roofer.') },
    { kind: 'clause', n: 3, text: s(d, 'req3', 'Service the water heater and provide a functionality certificate.') },
    { kind: 'para', text: `Seller shall respond in writing by ${s(d, 'responseDeadline')}.` },
    { kind: 'signature', text: `Buyer: ${s(d, 'buyer', 'Buyer')}` },
  ];
}

function asIsAddendum(d: Data): DocBlock[] {
  return [
    { kind: 'title', text: 'AS-IS ADDENDUM' },
    { kind: 'para', text: `RE: ${s(d, 'address')}. This Addendum is incorporated into the Purchase Agreement between the parties.` },
    { kind: 'para', text: 'Buyer acknowledges that the Property is being sold in its present "AS-IS" condition. Seller shall make NO repairs and provides no warranties as to condition. Buyer retains the right to inspect and, subject to the inspection contingency, to terminate — but Seller is under no obligation to remedy any item.' },
    { kind: 'kv', key: 'Inspection rights retained', value: s(d, 'inspectionRights', 'Yes — informational only') },
    { kind: 'signature', text: `Buyer: ${s(d, 'buyer', 'Buyer')}` },
    { kind: 'signature', text: `Seller: ${s(d, 'seller', 'Seller')}` },
  ];
}

function preapprovalLetter(d: Data): DocBlock[] {
  return [
    { kind: 'title', text: `${s(d, 'lender', 'Bright Lending')} — PRE-APPROVAL LETTER` },
    { kind: 'para', text: `Date: ${s(d, 'letterDate')}` },
    { kind: 'para', text: `To Whom It May Concern:` },
    { kind: 'para', text: `${s(d, 'buyer', 'The applicant')} has been pre-approved for a mortgage loan up to $${s(d, 'approvedAmount')}, subject to satisfactory appraisal, title, and final underwriting.` },
    { kind: 'kv', key: 'Loan Type', value: s(d, 'loanType', 'Conventional, 30-year fixed') },
    { kind: 'kv', key: 'Down Payment', value: s(d, 'downPayment', '10%') },
    { kind: 'kv', key: 'Expiration', value: s(d, 'expiration') },
    { kind: 'signature', text: `${s(d, 'officer', 'Loan Officer')}, ${s(d, 'lender', 'Bright Lending')}` },
  ];
}

function hoaDisclosure(d: Data): DocBlock[] {
  return [
    { kind: 'title', text: 'HOA DISCLOSURE / RESALE CERTIFICATE' },
    { kind: 'kv', key: 'Association', value: s(d, 'association', 'Maple Ridge HOA') },
    { kind: 'kv', key: 'Property', value: s(d, 'address') },
    { kind: 'kv', key: 'Regular Assessment', value: `$${s(d, 'dues', '285')} / ${s(d, 'duesPeriod', 'quarter')}` },
    { kind: 'kv', key: 'Transfer Fee', value: `$${s(d, 'transferFee', '250')}` },
    { kind: 'kv', key: 'Special Assessments', value: s(d, 'specialAssessment', 'None currently pending') },
    { kind: 'heading', text: 'RESTRICTIONS (SUMMARY)' },
    { kind: 'para', text: s(d, 'restrictions', 'Short-term rentals under 30 days are prohibited. Exterior modifications require ARC approval. Two-vehicle driveway parking maximum.') },
  ];
}

function titleCommitment(d: Data): DocBlock[] {
  return [
    { kind: 'title', text: 'TITLE COMMITMENT' },
    { kind: 'kv', key: 'Property', value: s(d, 'address') },
    { kind: 'kv', key: 'Proposed Insured', value: s(d, 'buyer', 'Buyer') },
    { kind: 'kv', key: 'Policy Amount', value: `$${s(d, 'price')}` },
    { kind: 'kv', key: 'Effective Date', value: s(d, 'effectiveDate') },
    { kind: 'heading', text: 'SCHEDULE B — EXCEPTIONS' },
    { kind: 'clause', n: 1, text: s(d, 'exception1', 'Standard utility easements of record along the rear property line.') },
    { kind: 'clause', n: 2, text: s(d, 'exception2', 'Taxes for the current year, not yet due and payable.') },
    { kind: 'para', text: 'The Company is prepared to issue an Owner\'s Policy upon satisfaction of the requirements in Schedule C.' },
  ];
}

function terminationNotice(d: Data): DocBlock[] {
  return [
    { kind: 'title', text: 'NOTICE OF TERMINATION' },
    { kind: 'para', text: `RE: ${s(d, 'address')}. Pursuant to the ${s(d, 'contingency', 'inspection')} contingency of the Purchase Agreement, Buyer hereby terminates the Agreement effective ${s(d, 'terminationDate')}.` },
    { kind: 'para', text: `Buyer directs that the Earnest Money deposit of $${s(d, 'earnest')} be released and refunded to Buyer in full, as the termination is within the contingency period.` },
    { kind: 'signature', text: `Buyer: ${s(d, 'buyer', 'Buyer')}` },
  ];
}

function closingDisclosure(d: Data): DocBlock[] {
  return [
    { kind: 'title', text: 'CLOSING DISCLOSURE (PRELIMINARY)' },
    { kind: 'kv', key: 'Property', value: s(d, 'address') },
    { kind: 'kv', key: 'Closing Date', value: s(d, 'closingDate') },
    { kind: 'kv', key: 'Sale Price', value: `$${s(d, 'price')}` },
    { kind: 'kv', key: 'Loan Amount', value: `$${s(d, 'loanAmount')}` },
    { kind: 'kv', key: 'Cash to Close (Buyer)', value: `$${s(d, 'cashToClose')}` },
    { kind: 'kv', key: 'Property Tax Proration', value: s(d, 'taxProration', 'Seller credits Buyer for taxes accrued through Closing Date') },
  ];
}

function genericLetter(d: Data): DocBlock[] {
  return [
    { kind: 'title', text: s(d, 'docTitle', 'LETTER') },
    { kind: 'para', text: s(d, 'body', '') },
  ];
}

const TEMPLATES: Record<string, (d: Data) => DocBlock[]> = {
  'purchase-agreement': purchaseAgreement,
  'counter-offer': counterOffer,
  'inspection-report': inspectionReport,
  'repair-addendum': repairAddendum,
  'as-is-addendum': asIsAddendum,
  'preapproval-letter': preapprovalLetter,
  'hoa-disclosure': hoaDisclosure,
  'title-commitment': titleCommitment,
  'termination-notice': terminationNotice,
  'closing-disclosure': closingDisclosure,
  'generic-letter': genericLetter,
};

export interface RenderedAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

/** Turn one AttachmentSpec into a ready-to-attach buffer. */
export async function renderAttachment(spec: AttachmentSpec): Promise<RenderedAttachment> {
  const data = spec.data ?? {};
  if (spec.template === 'image-jpg') {
    return { filename: spec.filename, content: tinyJpeg(), contentType: 'image/jpeg' };
  }
  if (spec.template === 'docx-stub') {
    // Intentionally NOT a valid Word file — Maria rejects on MIME type before parsing, so this
    // exercises the not_pdf path. Content is a readable placeholder if anyone opens it as text.
    const text = `[Mock .docx addendum for ${String(data.address ?? '')}] ${String(data.note ?? 'Addendum body — see purchase agreement.')}`;
    return {
      filename: spec.filename,
      content: Buffer.from(text, 'utf8'),
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    };
  }
  if (spec.template === 'scanned-pdf') {
    // Image-only PDF: no text layer, forcing the vision/OCR path rather than text extraction.
    return { filename: spec.filename, content: await renderImagePdf(tinyJpeg()), contentType: 'application/pdf' };
  }
  const build = TEMPLATES[spec.template];
  if (!build) throw new Error(`Unknown attachment template: ${spec.template}`);
  const content = await renderTextPdf(build(data));
  return { filename: spec.filename, content, contentType: 'application/pdf' };
}

import type { Scenario } from './types.js';

// 789 Birch Lane — BUYER deal (client Sarah Kim), competitive situation.
// Covers §1 (AS-IS addendum present, inclusions), §7 (offer cover letter: $485k / 30-day / waived
// inspection), §10 (AS-IS explanation to a client). Also feeds §3 ("Sarah Kim says she emailed me").
// Edge cases: an AS-IS addendum PDF, an inclusions dispute (washer/dryer + mounted TVs), and a
// deliberately non-PDF attachment (a .docx addendum + a photo of a signed page) to exercise the
// not_pdf path.

export const deal789Birch: Scenario = {
  slug: '789-birch',
  title: '789 Birch Lane (Kim — buyer, competitive/AS-IS)',
  address: '789 Birch Lane, Orange Ville',
  parties: ['alex', 'kim', 'dana', 'brightlending'],
  covers: '§1 AS-IS + inclusions, §3 Kim email, §7 cover letter, §10 AS-IS explanation; not_pdf edge',
  beats: [
    {
      id: 'birch-01',
      dayOffset: -16,
      time: '08:40',
      fromPersona: 'kim',
      toPersonas: ['alex'],
      subject: 'Birch Lane — I really want this one',
      intent:
        'Sarah Kim tells Alex she loves 789 Birch Lane and wants to make a strong, competitive offer at $485,000 with a 30-day close, and is even willing to waive the inspection contingency to win. Competitive, a little breathless. Asks Alex to write a cover letter to the seller.',
      facts: { offerPrice: '$485,000', closeTerm: '30-day close', waiver: 'willing to waive inspection contingency' },
    },
    {
      id: 'birch-02',
      dayOffset: -15,
      time: '15:00',
      fromPersona: 'dana',
      toPersonas: ['alex'],
      subject: 'Multiple offers — 789 Birch Lane',
      intent:
        'Listing agent Dana Whitfield notifies Alex the seller has multiple offers and is selling the home AS-IS; asks for highest-and-best by a deadline and says an AS-IS addendum will be required. Polished, guards her seller.',
      facts: { saleType: 'AS-IS', property: '789 Birch Lane' },
    },
    {
      id: 'birch-03',
      dayOffset: -14,
      time: '10:30',
      fromPersona: 'alex',
      toPersonas: ['dana'],
      subject: 'Offer + cover letter — 789 Birch Lane (Kim)',
      replyTo: 'birch-02',
      intent:
        'Alex submits the Kim offer at $485,000, 30-day close, inspection waived, and includes a warm buyer-advocate cover letter humanizing Sarah Kim to the seller. Attaches the executed AS-IS addendum. Advocacy tone.',
      facts: { offerPrice: '$485,000', closeTerm: '30-day close', saleType: 'AS-IS' },
      attachments: [
        {
          filename: 'AS-IS_Addendum_789_Birch.pdf',
          template: 'as-is-addendum',
          data: {
            address: '789 Birch Lane, Orange Ville',
            buyer: 'Sarah Kim',
            seller: 'the Donnelly Trust',
            inspectionRights: 'Buyer has waived the inspection contingency for this offer.',
          },
        },
      ],
    },
    {
      id: 'birch-04',
      dayOffset: -12,
      time: '12:00',
      fromPersona: 'dana',
      toPersonas: ['alex'],
      subject: 'Re: Offer + cover letter — 789 Birch Lane (Kim)',
      replyTo: 'birch-02',
      intent:
        'Dana congratulates Alex — the Kim offer won at $485,000. Confirms the sale is AS-IS and lists what conveys: refrigerator stays, but the seller intends to TAKE the washer/dryer and the two mounted TVs, which contradicts what the buyer expected. Sets up an inclusions dispute.',
      facts: { acceptedPrice: '$485,000', inclusionsDispute: 'seller wants to take washer/dryer and two mounted TVs' },
    },
    {
      id: 'birch-05',
      dayOffset: -11,
      time: '09:10',
      fromPersona: 'kim',
      toPersonas: ['alex'],
      subject: 'wait — the washer/dryer and TVs?',
      intent:
        'Sarah Kim is upset: she assumed the washer/dryer and the mounted TVs stayed. Asks Alex what their options are and whether AS-IS means she has any leverage. (Feeds §10: buyer doesn\'t understand AS-IS.)',
      facts: { disputedItems: 'washer/dryer and two mounted TVs' },
    },
    {
      id: 'birch-06',
      dayOffset: -9,
      time: '16:45',
      fromPersona: 'dana',
      toPersonas: ['alex'],
      subject: 'Signed inclusions addendum — Birch Lane',
      intent:
        'Dana sends over the seller-signed side agreement on inclusions as a scanned attachment. NOTE: she attaches it as a Word document (.docx) and a phone photo of the signed page rather than a clean PDF — the kind of messy real-world attachment that is NOT a parseable contract PDF.',
      facts: { resolution: 'seller agrees to leave the washer/dryer; keeps the mounted TVs' },
      attachments: [
        {
          filename: 'Inclusions_Addendum_Birch.docx',
          template: 'docx-stub',
          data: { address: '789 Birch Lane', note: 'Seller leaves washer/dryer; retains the two wall-mounted TVs.' },
        },
        {
          filename: 'signed_page_photo.jpg',
          template: 'image-jpg',
          data: {},
        },
      ],
    },
  ],
};

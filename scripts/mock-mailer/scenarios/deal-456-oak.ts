import type { Scenario } from './types.js';

// 456 Oak Avenue — LISTING deal (Alex represents the seller, Greg Hail).
// Covers §5 (closing this week), §6 (appraisal ordered, title), §7 (client update draft),
// §8 (response tracking — is the other side responsive?), §9 (price-per-sqft, net-to-seller math).
// Edge: closing is imminent ({{date:+4}}), seller is impatient, a 7-day post-close rent-back.

export const deal456Oak: Scenario = {
  slug: '456-oak',
  title: '456 Oak Avenue (Hail — listing/seller)',
  address: '456 Oak Avenue, Apple Town',
  parties: ['alex', 'hail', 'marcus', 'appraiser', 'lonestartitle'],
  covers: '§5 closing week, §6 appraisal/title, §7 client update, §8 response tracking, §9 math',
  beats: [
    {
      id: 'oak-01',
      dayOffset: -21,
      time: '10:00',
      fromPersona: 'marcus',
      toPersonas: ['alex'],
      subject: 'Offer — 456 Oak Avenue',
      intent:
        'Buyer-agent Marcus Bell submits his client\'s offer on Alex\'s Oak Avenue listing at $372,000 with a 30-day close and requests a 7-day post-closing rent-back for the seller. Professional, wants a quick response.',
      facts: { offerPrice: '$372,000', rentBack: '7-day post-closing rent-back' },
    },
    {
      id: 'oak-02',
      dayOffset: -20,
      time: '18:15',
      fromPersona: 'hail',
      toPersonas: ['alex'],
      subject: 'the Oak Ave offer',
      intent:
        'Seller Greg Hail reacts to the $372,000 offer. He wants to NET at least $348,000 after the 6% commission and about $5,000 in seller costs, and asks Alex what he should do. Impatient, anchors on his net number.',
      facts: { desiredNet: '$348,000', commission: '6%', sellerCosts: '$5,000', offerPrice: '$372,000' },
    },
    {
      id: 'oak-03',
      dayOffset: -19,
      time: '09:40',
      fromPersona: 'marcus',
      toPersonas: ['alex'],
      subject: 'Re: Offer — 456 Oak Avenue',
      replyTo: 'oak-01',
      intent:
        'After a verbal counter, Marcus confirms his buyer agrees to $375,000 with the 7-day rent-back and a closing date. Says he will send the executed contract. Deal-focused.',
      facts: { acceptedPrice: '$375,000', closingDate: '{{date:+4}}', rentBack: '7-day post-closing rent-back' },
      attachments: [
        {
          filename: 'Purchase_Agreement_456_Oak.pdf',
          template: 'purchase-agreement',
          data: {
            address: '456 Oak Avenue, Apple Town',
            buyer: 'Daniel Cho',
            seller: 'Greg Hail',
            contractDate: '{{date:-19}}',
            price: '375,000',
            earnest: '4,000',
            escrowAgent: 'Lone Star Title & Escrow',
            financing: 'Conventional, 30-year fixed',
            closingDate: '{{date:+4}}',
            inspectionDeadline: '{{date:-12}}',
            financingDeadline: '{{date:-3}}',
            inclusions: 'range, dishwasher, and existing window coverings',
            possession: 'Seller to retain possession for seven (7) days after Closing under a post-closing occupancy agreement at $95/day.',
          },
        },
      ],
    },
    {
      id: 'oak-04',
      dayOffset: -12,
      time: '11:25',
      fromPersona: 'appraiser',
      toPersonas: ['alex'],
      subject: 'Appraisal scheduled — 456 Oak Avenue',
      intent:
        'Delgado Appraisal confirms the appraisal has been ORDERED by the buyer\'s lender and schedules access. Brief, logistical. Asks Alex to confirm a time for entry.',
      facts: { appraisalOrderedDate: '{{date:-13}}', property: '456 Oak Avenue' },
    },
    {
      id: 'oak-05',
      dayOffset: -8,
      time: '14:05',
      fromPersona: 'appraiser',
      toPersonas: ['alex'],
      subject: 'Re: Appraisal scheduled — 456 Oak Avenue',
      replyTo: 'oak-04',
      intent:
        'Appraiser reports the appraisal came in at value ($375,000) — no issues. The property is 1,500 square feet. Congratulatory-neutral.',
      facts: { appraisedValue: '$375,000', squareFeet: '1,500' },
    },
    {
      id: 'oak-06',
      dayOffset: -3,
      time: '16:30',
      fromPersona: 'hail',
      toPersonas: ['alex'],
      subject: 'are we still good for this week??',
      intent:
        'Greg Hail is anxious the day is approaching. He asks — again — whether everything is on track to close this week and when he has to be out (given his rent-back). Impatient, a bit repetitive. (Should trigger a client-update draft and a status summary.)',
      facts: { closingDate: '{{date:+4}}' },
    },
    {
      id: 'oak-07',
      dayOffset: -2,
      time: '10:10',
      fromPersona: 'lonestartitle',
      toPersonas: ['alex'],
      subject: 'Clear to close — 456 Oak Avenue (signing scheduled)',
      intent:
        'Lone Star Title confirms the file is clear to close and schedules the seller signing. Reminds that the 7-day rent-back occupancy agreement needs to be signed at closing. Procedural.',
      facts: { closingDate: '{{date:+4}}', rentBack: '7 days post-closing at $95/day' },
    },
  ],
};

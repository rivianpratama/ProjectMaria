import type { Scenario } from './types.js';

// 312 Maple Street, Apple Village — LISTING deal (seller Ellen Bauer).
// Covers §1 (counter-offer terms, HOA docs NOT yet delivered), §6 (title), §8 (deal timeline recap).
// Edge cases: HOA disclosure is MISSING/late (a contract-risk item Maria should flag), a counter at
// $492,000 with a changed closing date, and a deliberately LONG message (maple-06) whose body runs
// past ~20k characters to exercise Maria's body-trim path.

export const deal312Maple: Scenario = {
  slug: '312-maple',
  title: '312 Maple Street, Apple Village (Bauer — listing/seller)',
  address: '312 Maple Street, Apple Village',
  parties: ['alex', 'bauer', 'marcus', 'lonestartitle', 'hoamgmt'],
  covers: '§1 counter + missing HOA docs, §6 title, §8 timeline recap, body-trim edge',
  beats: [
    {
      id: 'maple-01',
      dayOffset: -20,
      time: '09:00',
      fromPersona: 'marcus',
      toPersonas: ['alex'],
      subject: 'Offer — 312 Maple Street',
      intent:
        'Buyer-agent Marcus Bell offers $485,000 on Alex\'s Maple Street listing, 30-day close, contingent on HOA document review. Businesslike.',
      facts: { offerPrice: '$485,000', property: '312 Maple Street' },
    },
    {
      id: 'maple-02',
      dayOffset: -19,
      time: '14:30',
      fromPersona: 'alex',
      toPersonas: ['marcus'],
      subject: 'Re: Offer — 312 Maple Street',
      replyTo: 'maple-01',
      intent:
        'On the seller\'s behalf Alex sends a COUNTER-OFFER: $492,000 with a closing date pushed out, and confirms HOA docs will follow. Attaches the counter. Warm but firm.',
      facts: { counterPrice: '$492,000', closingDate: '{{date:+22}}' },
      attachments: [
        {
          filename: 'Counter_312_Maple.pdf',
          template: 'counter-offer',
          data: {
            address: '312 Maple Street, Apple Village',
            seller: 'Ellen Bauer',
            offerDate: '{{date:-20}}',
            offerPrice: '485,000',
            counterPrice: '492,000',
            closingDate: '{{date:+22}}',
            extraTerm: 'Seller to deliver HOA resale certificate within the HOA statutory delivery window.',
            expiry: '5:00 PM on {{date:-17}}',
          },
        },
      ],
    },
    {
      id: 'maple-03',
      dayOffset: -18,
      time: '11:10',
      fromPersona: 'marcus',
      toPersonas: ['alex'],
      subject: 'Re: Offer — 312 Maple Street',
      replyTo: 'maple-01',
      intent:
        'Marcus accepts the $492,000 counter and the new closing date on behalf of his buyer. Reminds Alex that his client is waiting on the HOA disclosure before removing the HOA contingency.',
      facts: { acceptedPrice: '$492,000', closingDate: '{{date:+22}}' },
    },
    {
      id: 'maple-04',
      dayOffset: -14,
      time: '10:25',
      fromPersona: 'bauer',
      toPersonas: ['alex'],
      subject: 'HOA paperwork?',
      intent:
        'Seller Ellen Bauer asks Alex what she needs to do to get the HOA resale certificate ordered — she\'s heard it can take a while. Organized, slightly worried about the timeline.',
      facts: { association: 'Maple Ridge HOA' },
    },
    {
      id: 'maple-05',
      dayOffset: -12,
      time: '16:00',
      fromPersona: 'hoamgmt',
      toPersonas: ['alex'],
      subject: 'Resale certificate request received — Maple Ridge HOA',
      intent:
        'Sterling Community Management acknowledges the resale-certificate request for 312 Maple and says processing takes 10–15 business days and requires a $250 fee. Bureaucratic. (This is why the HOA disclosure is still OUTSTANDING — a risk Maria should flag when asked "did we get the HOA disclosure on Maple?")',
      facts: { processingTime: '10–15 business days', fee: '$250', status: 'not yet delivered' },
    },
    {
      id: 'maple-06',
      dayOffset: -8,
      time: '13:45',
      fromPersona: 'marcus',
      toPersonas: ['alex'],
      ccPersonas: ['lonestartitle'],
      subject: 'Long update + questions — 312 Maple Street',
      intent:
        'Marcus sends a VERY long, rambling status email covering title, survey, buyer walk-through logistics, financing progress, the still-missing HOA docs, and a list of small clarifying questions. It should be genuinely long-winded (repetitive, thorough) to simulate a real overloaded email thread. The key facts must still be present.',
      facts: {
        titleCompany: 'Lone Star Title & Escrow',
        hoaStatus: 'HOA resale certificate still outstanding',
        closingDate: '{{date:+22}}',
      },
    },
    {
      id: 'maple-07',
      dayOffset: -5,
      time: '09:15',
      fromPersona: 'lonestartitle',
      toPersonas: ['alex'],
      subject: 'Title commitment — 312 Maple Street',
      intent:
        'Lone Star Title delivers the title commitment for 312 Maple. Attaches it. Notes standard exceptions and that they are ready to proceed to closing once the HOA docs are in. Procedural.',
      facts: { titleCommitment: 'received', closingDate: '{{date:+22}}' },
      attachments: [
        {
          filename: 'Title_Commitment_312_Maple.pdf',
          template: 'title-commitment',
          data: {
            address: '312 Maple Street, Apple Village',
            buyer: 'Daniel Cho',
            price: '492,000',
            effectiveDate: '{{date:-6}}',
            exception1: 'Maple Ridge HOA covenants, conditions and restrictions of record.',
            exception2: 'Utility easement along the rear five feet of the lot.',
          },
        },
      ],
    },
  ],
};

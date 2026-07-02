import type { Scenario } from './types.js';

// 210 Cedar Avenue — BUYER deal (client Anika Patel) — the "clean, everything-on-track" deal.
// Covers §1 (earnest money $7,500), §6 (survey pending, title commitment received, closing
// attorney), §9 (property-tax proration at a July 15 close). Serves as the well-behaved contrast to
// the messier deals, and provides a survey/attorney-close jurisdiction for party coordination.

export const deal210Cedar: Scenario = {
  slug: '210-cedar',
  title: '210 Cedar Avenue (Patel — buyer)',
  address: '210 Cedar Avenue, Apple Town',
  parties: ['alex', 'patel', 'connie', 'firstnational', 'lonestartitle', 'hardin'],
  covers: '§1 earnest $7,500, §6 survey/title/attorney, §9 tax proration',
  beats: [
    {
      id: 'cedar-01',
      dayOffset: -22,
      time: '09:30',
      fromPersona: 'connie',
      toPersonas: ['alex'],
      subject: 'Executed — 210 Cedar Avenue (Patel)',
      intent:
        'Listing agent Connie confirms Anika Patel\'s offer on 210 Cedar is executed at $525,000 with $7,500 earnest money and a July 15 closing. Attaches the purchase agreement. Professional.',
      facts: { purchasePrice: '$525,000', earnestMoney: '$7,500', closingDate: '{{date:+13}}' },
      attachments: [
        {
          filename: 'Purchase_Agreement_210_Cedar.pdf',
          template: 'purchase-agreement',
          data: {
            address: '210 Cedar Avenue, Apple Town',
            buyer: 'Anika Patel',
            seller: 'the Underwood family',
            contractDate: '{{date:-22}}',
            price: '525,000',
            earnest: '7,500',
            escrowAgent: 'Lone Star Title & Escrow',
            financing: 'Conventional, 30-year fixed, 20% down',
            closingDate: '{{date:+13}}',
            inspectionDeadline: '{{date:-14}}',
            financingDeadline: '{{date:+3}}',
            inclusions: 'all kitchen appliances, washer, dryer, and the patio pergola',
            possession: 'Possession at Closing.',
          },
        },
      ],
    },
    {
      id: 'cedar-02',
      dayOffset: -12,
      time: '13:15',
      fromPersona: 'firstnational',
      toPersonas: ['alex', 'patel'],
      subject: 'Loan commitment issued — Patel / 210 Cedar',
      intent:
        'Rachel Ortiz at First National confirms the loan commitment letter has been ISSUED ahead of the financing deadline — clean file. Efficient, positive.',
      facts: { lender: 'First National Mortgage', commitmentStatus: 'issued' },
    },
    {
      id: 'cedar-03',
      dayOffset: -9,
      time: '10:50',
      fromPersona: 'lonestartitle',
      toPersonas: ['alex'],
      subject: 'Title commitment — 210 Cedar Avenue',
      intent:
        'Lone Star Title delivers the title commitment for 210 Cedar. Attaches it. Notes the SURVEY is still pending and required before closing. Procedural.',
      facts: { titleCommitment: 'received', surveyStatus: 'pending' },
      attachments: [
        {
          filename: 'Title_Commitment_210_Cedar.pdf',
          template: 'title-commitment',
          data: {
            address: '210 Cedar Avenue, Apple Town',
            buyer: 'Anika Patel',
            price: '525,000',
            effectiveDate: '{{date:-10}}',
            exception1: 'Rights of parties in possession under unrecorded leases (none known).',
            exception2: 'Matters that would be disclosed by an accurate current survey (survey pending).',
          },
        },
      ],
    },
    {
      id: 'cedar-04',
      dayOffset: -5,
      time: '15:40',
      fromPersona: 'hardin',
      toPersonas: ['alex'],
      subject: 'Closing scheduled — 210 Cedar Avenue',
      intent:
        'The closing attorney\'s office (Hardin & Cole) confirms it is handling the 210 Cedar closing, scheduled for July 15, and asks Alex to confirm the buyer\'s figures. Precise, legalistic.',
      facts: { closingAttorney: 'Hardin & Cole, PLLC', closingDate: '{{date:+13}}' },
    },
    {
      id: 'cedar-05',
      dayOffset: -2,
      time: '11:20',
      fromPersona: 'patel',
      toPersonas: ['alex'],
      subject: 'question about the tax credit at closing',
      intent:
        'Anika Patel asks why she is getting a property-tax credit at closing and roughly how it is calculated for a July 15 closing. Detail-oriented; wants it in writing. (Feeds §9 tax proration and §10 proration explanation.)',
      facts: { closingDate: '{{date:+13}}', surveyStatus: 'still pending' },
    },
  ],
};

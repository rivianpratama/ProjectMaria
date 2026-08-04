import type { Scenario } from './types.js';

// 310 Cottonwood Lane — BUYER deal (client Mia Torres). Short, clean, no subplot: offer through
// escrow-opened + a quick client question. Fast-close motivated by an expiring lease.

export const deal310Cottonwood: Scenario = {
  slug: '310-cottonwood',
  title: '310 Cottonwood Lane (Torres — buyer)',
  address: '310 Cottonwood Lane, Apple Town',
  parties: ['alex', 'miatorres', 'dana', 'firstnational', 'lonestartitle'],
  covers: 'clean quick buyer deal — offer, acceptance, financing, escrow',
  beats: [
    {
      id: 'cottonwood-01',
      dayOffset: -10,
      time: '09:00',
      fromPersona: 'miatorres',
      toPersonas: ['alex'],
      subject: 'Ready to offer on Cottonwood Lane',
      intent:
        'Mia Torres tells Alex she wants to offer $315,000 on 310 Cottonwood Lane. Her lease ends soon so she wants as fast a close as possible. Practical, decisive.',
      facts: { offerPrice: '$315,000' },
    },
    {
      id: 'cottonwood-02',
      dayOffset: -9,
      time: '14:00',
      fromPersona: 'dana',
      toPersonas: ['alex'],
      replyTo: 'cottonwood-01',
      subject: 'Accepted — 310 Cottonwood Lane',
      intent:
        'Dana Whitfield confirms the seller accepts Mia\'s offer at $315,000 with a 20-day close. Attaches the executed purchase agreement. Clean acceptance, no counter.',
      facts: { acceptedPrice: '$315,000', earnestMoney: '$4,500', closingDate: '{{date:+20}}' },
      attachments: [
        {
          filename: 'Purchase_Agreement_310_Cottonwood.pdf',
          template: 'purchase-agreement',
          data: {
            address: '310 Cottonwood Lane, Apple Town',
            buyer: 'Mia Torres',
            seller: 'the Ferris family',
            price: '315,000',
            earnest: '4,500',
            financing: 'Conventional, 30-year fixed',
            closingDate: '{{date:+20}}',
            inspectionDeadline: '{{date:-5}}',
            financingDeadline: '{{date:+2}}',
            inclusions: 'refrigerator and washer/dryer',
            possession: 'Possession at Closing.',
          },
        },
      ],
    },
    {
      id: 'cottonwood-03',
      dayOffset: -7,
      time: '10:00',
      fromPersona: 'firstnational',
      toPersonas: ['alex', 'miatorres'],
      subject: 'Loan application received — Torres / 310 Cottonwood',
      intent:
        'Rachel Ortiz at First National Mortgage confirms the loan application is in and the appraisal has been ordered. Efficient, clear.',
      facts: { lender: 'First National Mortgage' },
    },
    {
      id: 'cottonwood-04',
      dayOffset: -6,
      time: '11:00',
      fromPersona: 'lonestartitle',
      toPersonas: ['alex'],
      subject: 'Escrow opened — 310 Cottonwood Lane',
      intent:
        'Lone Star Title confirms escrow is open and the $4,500 earnest money has been received and deposited. Procedural.',
      facts: { earnestMoney: '$4,500' },
    },
    {
      id: 'cottonwood-05',
      dayOffset: -3,
      time: '15:00',
      fromPersona: 'miatorres',
      toPersonas: ['alex'],
      subject: 'quick question about closing costs',
      intent:
        'Mia asks Alex for a rough ballpark on her closing costs so she can budget. Friendly, brief.',
      facts: {},
    },
  ],
};

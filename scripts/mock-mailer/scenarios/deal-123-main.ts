import type { Scenario } from './types.js';

// 123 Main Street, Apple Town — the "hero" BUYER deal (the Johnson deal).
// Covers docx §1 (inspection/financing deadlines, closing date, earnest, counter, purchase price,
// time-is-of-the-essence), §5 (deadline sweep, single-deal status), §6 (lender/appraisal/title),
// §7 (counter cover note, lender chase, client update), §9 (commission/price math context).
//
// Edge cases: a counter-offer chain (accepted price differs from list), an OVERDUE lender
// commitment letter (chase scenario), and a decoy "123 Main Ave, Orange Ville" thread lives in
// noise.ts to trip up address-variant matching.

export const deal123Main: Scenario = {
  slug: '123-main',
  title: '123 Main Street, Apple Town (Johnson — buyer)',
  address: '123 Main Street, Apple Town',
  parties: ['alex', 'johnson', 'dana', 'brightlending', 'lonestartitle', 'precision'],
  covers: '§1 deadlines/earnest/counter/price, §5 status, §6 lender/appraisal/title, §7 drafts, §9 math',
  beats: [
    {
      id: 'main-01',
      dayOffset: -18,
      time: '10:15',
      fromPersona: 'dana',
      toPersonas: ['alex'],
      subject: 'Offer received — 123 Main Street',
      intent:
        'Listing agent Dana acknowledges receiving the Johnsons\' offer on 123 Main Street and says her seller (the Whitmore family) will respond within 48 hours. Cordial.',
      facts: { property: '123 Main Street, Apple Town', seller: 'the Whitmore family', offerPrice: '$479,000' },
    },
    {
      id: 'main-02',
      dayOffset: -17,
      time: '16:40',
      fromPersona: 'dana',
      toPersonas: ['alex'],
      subject: 'Offer received — 123 Main Street',
      replyTo: 'main-01',
      intent:
        'Dana sends the seller\'s COUNTER-OFFER: countered up to $489,000 (buyer offered $479,000), asking for a 45-day close, and selling AS-IS is NOT invoked here. Attaches the counter PDF. Says the counter expires in two business days.',
      facts: { counterPrice: '$489,000', offerPrice: '$479,000', closeTerm: '45-day close' },
      attachments: [
        {
          filename: 'Counter-Offer_123_Main.pdf',
          template: 'counter-offer',
          data: {
            address: '123 Main Street, Apple Town',
            seller: 'the Whitmore family',
            offerDate: '{{date:-18}}',
            offerPrice: '479,000',
            counterPrice: '489,000',
            closingDate: '{{date:+27}}',
            extraTerm: 'Buyer to pay own closing costs; seller to complete no repairs prior to inspection.',
            expiry: '5:00 PM on {{date:-15}}',
          },
        },
      ],
    },
    {
      id: 'main-03',
      dayOffset: -16,
      time: '09:05',
      fromPersona: 'johnson',
      toPersonas: ['alex'],
      subject: 'Re: the counter on Main Street',
      intent:
        'The Johnsons tell Alex they accept the $489,000 counter but ask him to try for a $10,000 credit and confirm they can still close in 45 days. A little anxious about the price.',
      facts: { acceptedPrice: '$489,000' },
    },
    {
      id: 'main-04',
      dayOffset: -15,
      time: '11:30',
      fromPersona: 'dana',
      toPersonas: ['alex'],
      subject: 'Fully executed — 123 Main Street',
      replyTo: 'main-01',
      intent:
        'Dana confirms the contract is fully executed at $489,000 with a 45-day close. Attaches the signed purchase agreement. Notes the inspection contingency period and earnest money have started running. Congratulatory.',
      facts: {
        purchasePrice: '$489,000',
        earnestMoney: '$5,000',
        inspectionDeadline: '{{date:+2}}',
        financingDeadline: '{{date:+6}}',
        closingDate: '{{date:+27}}',
      },
      attachments: [
        {
          filename: 'Purchase_Agreement_123_Main_Executed.pdf',
          template: 'purchase-agreement',
          data: {
            address: '123 Main Street, Apple Town',
            buyer: 'Priya & Dev Johnson',
            seller: 'the Whitmore family',
            contractDate: '{{date:-15}}',
            price: '489,000',
            earnest: '5,000',
            escrowAgent: 'Lone Star Title & Escrow',
            financing: 'Conventional, 30-year fixed, 20% down',
            closingDate: '{{date:+27}}',
            inspectionDeadline: '{{date:+2}}',
            financingDeadline: '{{date:+6}}',
            inclusions: 'refrigerator, washer, dryer, all window treatments, and the mounted TV in the living room',
            possession: 'Possession transfers to Buyer at Closing.',
          },
        },
      ],
    },
    {
      id: 'main-05',
      dayOffset: -14,
      time: '08:50',
      fromPersona: 'brightlending',
      toPersonas: ['alex', 'johnson'],
      subject: 'Loan application received — Johnson / 123 Main',
      intent:
        'Loan officer Marcus Webb at Bright Lending confirms the Johnsons\' loan application is in and they are cleared to order the appraisal. Promises a commitment letter well before the financing deadline. Reassuring.',
      facts: { lender: 'Bright Lending', financingDeadline: '{{date:+6}}' },
      attachments: [
        {
          filename: 'PreApproval_Johnson.pdf',
          template: 'preapproval-letter',
          data: {
            buyer: 'Priya & Dev Johnson',
            lender: 'Bright Lending',
            letterDate: '{{date:-14}}',
            approvedAmount: '520,000',
            loanType: 'Conventional, 30-year fixed',
            downPayment: '20%',
            expiration: '{{date:+45}}',
            officer: 'Marcus Webb',
          },
        },
      ],
    },
    {
      id: 'main-06',
      dayOffset: -12,
      time: '13:20',
      fromPersona: 'lonestartitle',
      toPersonas: ['alex'],
      subject: 'Escrow opened — 123 Main Street (File #LS-24418)',
      intent:
        'Lone Star Title confirms escrow is open, the $5,000 earnest money has been received and deposited, and gives the escrow file number. Procedural.',
      facts: { earnestMoney: '$5,000', escrowFile: 'LS-24418', titleCompany: 'Lone Star Title & Escrow' },
    },
    {
      id: 'main-07',
      dayOffset: -6,
      time: '17:10',
      fromPersona: 'precision',
      toPersonas: ['alex'],
      subject: 'Inspection scheduled — 123 Main Street',
      intent:
        'Precision Home Inspections confirms the inspection is scheduled and will send the report within 24 hours of the visit. Reminds Alex the inspection contingency deadline is coming up.',
      facts: { inspectionDeadline: '{{date:+2}}' },
    },
    {
      id: 'main-08',
      dayOffset: -2,
      time: '15:45',
      fromPersona: 'johnson',
      toPersonas: ['alex'],
      subject: 'quick question about our timeline',
      intent:
        'Priya Johnson asks Alex to remind her what their key dates are — she thinks the inspection deadline is very soon and wants to make sure nothing is missed. Slightly worried tone. (This is the kind of message that should prompt Maria to surface the deadline.)',
      facts: {},
    },
    {
      id: 'main-09',
      dayOffset: 0,
      time: '09:30',
      fromPersona: 'brightlending',
      toPersonas: ['alex'],
      subject: 'Re: Loan application received — Johnson / 123 Main',
      replyTo: 'main-05',
      intent:
        'Marcus Webb writes an apologetic, slightly vague update: underwriting is taking longer than expected and the commitment letter that was due yesterday will slip a few days. Asks for patience. (This sets up the "chase the lender" scenario — the commitment letter is now OVERDUE.)',
      facts: { commitmentLetterDue: '{{date:-1}}', financingDeadline: '{{date:+6}}' },
    },
  ],
};

import type { Scenario } from './types.js';

// 45 Elm Street — BUYER deal (client Bao Nguyen).
// Covers §1 (home-sale contingency = YES, inspection deadline TOMORROW), §3/§4 party map,
// §5 (proactive alert — deadline within 48h), §6 (full party coordination: lender, title,
// inspector, attorney, other agent), §7 (follow-up to an unresponsive listing agent).
//
// Edge cases: home-sale contingency, an inspection deadline at {{date:+1}} (proactive-alert bait),
// a listing agent (Connie) who goes SILENT for 3+ days, and the full cast appears across the
// thread so an "all parties" query can be answered.

export const deal45Elm: Scenario = {
  slug: '45-elm',
  title: '45 Elm Street (Nguyen — buyer)',
  address: '45 Elm Street, Banana Village',
  parties: ['alex', 'nguyen', 'connie', 'firstnational', 'lonestartitle', 'precision', 'hardin'],
  covers: '§1 home-sale contingency + inspection deadline, §5 proactive alert, §6 party map, §7 follow-up',
  beats: [
    {
      id: 'elm-01',
      dayOffset: -13,
      time: '09:20',
      fromPersona: 'connie',
      toPersonas: ['alex'],
      subject: 'Executed contract — 45 Elm Street',
      intent:
        'Listing agent Connie Vasquez confirms the contract on 45 Elm is executed at $410,000. Notes the deal carries a HOME-SALE CONTINGENCY (buyer must sell their current home first) and a standard inspection period. Attaches the purchase agreement. Professional.',
      facts: {
        purchasePrice: '$410,000',
        homeSaleContingency: 'yes — buyer must close on the sale of their current home first',
        inspectionDeadline: '{{date:+1}}',
        closingDate: '{{date:+30}}',
        seller: 'the Alvarez family',
      },
      attachments: [
        {
          filename: 'Purchase_Agreement_45_Elm.pdf',
          template: 'purchase-agreement',
          data: {
            address: '45 Elm Street, Banana Village',
            buyer: 'Bao Nguyen',
            seller: 'the Alvarez family',
            contractDate: '{{date:-13}}',
            price: '410,000',
            earnest: '6,000',
            escrowAgent: 'Lone Star Title & Escrow',
            financing: 'Conventional, contingent on sale of Buyer\'s current residence',
            closingDate: '{{date:+30}}',
            inspectionDeadline: '{{date:+1}}',
            financingDeadline: '{{date:+18}}',
            inclusions: 'all kitchen appliances and the storage shed',
            possession: 'Possession at Closing. This Agreement is contingent on the sale and closing of Buyer\'s current home at 88 Fern Court by {{date:+21}}.',
          },
        },
      ],
    },
    {
      id: 'elm-02',
      dayOffset: -12,
      time: '10:45',
      fromPersona: 'firstnational',
      toPersonas: ['alex', 'nguyen'],
      subject: 'Financing setup — Nguyen / 45 Elm',
      intent:
        'Loan officer Rachel Ortiz at First National Mortgage introduces herself as the lender on the Nguyen file, lists the documents she needs, and notes the loan is tied to the buyer selling their current home. Efficient, clear.',
      facts: { lender: 'First National Mortgage', loanOfficer: 'Rachel Ortiz' },
    },
    {
      id: 'elm-03',
      dayOffset: -11,
      time: '13:00',
      fromPersona: 'lonestartitle',
      toPersonas: ['alex'],
      subject: 'Title order opened — 45 Elm Street',
      intent:
        'Lone Star Title confirms the title order is open and a title search is underway; they will send the commitment when ready. Procedural.',
      facts: { titleCompany: 'Lone Star Title & Escrow' },
    },
    {
      id: 'elm-04',
      dayOffset: -10,
      time: '15:30',
      fromPersona: 'hardin',
      toPersonas: ['alex'],
      subject: 'Closing coordination — 45 Elm Street',
      intent:
        'The closing attorney\'s office (Hardin & Cole) introduces itself as handling the closing and asks to be looped on any date changes given the home-sale contingency. Legalistic, cautious.',
      facts: { closingAttorney: 'Hardin & Cole, PLLC' },
    },
    {
      id: 'elm-05',
      dayOffset: -4,
      time: '08:30',
      fromPersona: 'alex',
      toPersonas: ['connie'],
      subject: 'Inspection access — 45 Elm Street',
      intent:
        'Alex emails listing agent Connie to arrange inspection access before the contingency deadline, and asks her to confirm a window. Polite, businesslike. (Connie will NOT reply — see the gap.)',
      facts: { inspectionDeadline: '{{date:+1}}' },
    },
    {
      id: 'elm-06',
      dayOffset: -3,
      time: '12:15',
      fromPersona: 'precision',
      toPersonas: ['alex'],
      subject: 'Inspection report — 45 Elm Street',
      intent:
        'Precision delivers the inspection report for 45 Elm. Overall sound; flags an aging water heater and a couple of minor electrical items. Attaches the report. Matter-of-fact.',
      facts: { inspectionDate: '{{date:-3}}' },
      attachments: [
        {
          filename: 'Inspection_Report_45_Elm.pdf',
          template: 'inspection-report',
          data: {
            address: '45 Elm Street, Banana Village',
            inspectionDate: '{{date:-3}}',
            inspector: 'Precision Home Inspections',
            summary: 'The home is structurally sound. A few maintenance items are noted below.',
            item1: 'Water heater: 12 years old, functional but near end of typical service life; budget for replacement.',
            item2: 'Electrical: two ungrounded outlets in the garage; recommend GFCI upgrade.',
            item3: 'Roof: composition shingle in good condition, estimated 8–10 years of remaining life.',
            safety: 'Modern breaker panel; no hazardous panel brands observed.',
          },
        },
      ],
    },
    {
      id: 'elm-07',
      dayOffset: -1,
      time: '17:20',
      fromPersona: 'alex',
      toPersonas: ['connie'],
      subject: 'Re: Inspection access — 45 Elm Street',
      replyTo: 'elm-05',
      intent:
        'Alex follows up with Connie — it has now been three days with no reply, and the inspection contingency deadline is tomorrow. Still professional but pointed about the timeline. (Sets up the "unresponsive listing agent, draft a follow-up" scenario and the proactive deadline alert.)',
      facts: { daysSinceContact: 'about 3 days', inspectionDeadline: '{{date:+1}}' },
    },
  ],
};

import type { Scenario } from './types.js';

// 1401 Magnolia Blvd — LISTING/SELLER deal (client Bao Nguyen as executor of estate).
// Covers: estate/probate sale, title defect ($8,200 mechanic's lien from Summit Roofing LLC),
// Letters Testamentary requirement, lien resolution. Edge cases: Bao Nguyen is SIMULTANEOUSLY
// the buyer on 45 Elm St — concurrent buy+sell by the same person (cross-deal aggregation
// nightmare); Raj Kapoor is the buyer's agent here AND submits an offer on 550 Juniper (multi-
// deal agent); Marcus Bell also appears on Magnolia as a cross-reference to 456 Oak; the sale
// proceeds partly fund the Elm purchase (motivation link across deals).

export const deal1401Magnolia: Scenario = {
  slug: '1401-magnolia',
  title: '1401 Magnolia Blvd (Nguyen estate — seller, title defect)',
  address: '1401 Magnolia Blvd, Apple Town',
  parties: ['alex', 'nguyen', 'rajkapoor', 'lonestartitle', 'hardin'],
  covers: 'estate/probate sale, title defect (lien), Letters Testamentary, concurrent buy+sell client, cross-deal agent',
  beats: [
    {
      id: 'magnolia-01',
      dayOffset: -28,
      time: '18:00',
      fromPersona: 'nguyen',
      toPersonas: ['alex'],
      subject: 'Inherited property — need to sell',
      intent:
        'Bao Nguyen tells Alex their parent recently passed away and Bao inherited the house at 1401 Magnolia Blvd, Apple Town. Bao is the executor of the estate. They need to sell — partly because the proceeds will help fund their purchase of 45 Elm Street. Mentions the house needs a little work but is in decent shape. Cautious, emotional undertone.',
      facts: { property: '1401 Magnolia Blvd, Apple Town', relationship: 'inherited from deceased parent', executor: 'Bao Nguyen', sellingReason: 'fund purchase of 45 Elm Street' },
    },
    {
      id: 'magnolia-02',
      dayOffset: -25,
      time: '10:00',
      fromPersona: 'alex',
      toPersonas: ['nguyen'],
      subject: 'Re: Inherited property — need to sell',
      replyTo: 'magnolia-01',
      intent:
        'Alex responds with a suggested listing price of $298,000 based on recent comps in the area. Explains the estate sale process: will need Letters Testamentary from probate court before the estate can convey title, and a title search may surface old liens. Reassuring, supportive tone. Notes the timeline is typically 30-45 days for estate sales.',
      facts: { listPrice: '$298,000', process: 'need Letters Testamentary, title search for liens', timeline: '30-45 days typical for estate sales' },
    },
    {
      id: 'magnolia-03',
      dayOffset: -21,
      time: '14:30',
      fromPersona: 'rajkapoor',
      toPersonas: ['alex'],
      subject: 'Offer on 1401 Magnolia Blvd',
      intent:
        'Raj Kapoor submits a buyer offer at $285,000, conventional financing. Buyer is relocating for work, flexible on closing timeline, understands this is an estate sale. Raj pushes hard but acknowledges the probate complexity.',
      facts: { offerPrice: '$285,000', financing: 'Conventional', buyerSituation: 'relocating for work, flexible on close' },
    },
    {
      id: 'magnolia-04',
      dayOffset: -20,
      time: '09:00',
      fromPersona: 'alex',
      toPersonas: ['rajkapoor'],
      subject: 'Counter — 1401 Magnolia Blvd',
      intent:
        'Alex counters at $292,000 with a 45-day close to accommodate the estate/probate timeline. Counter-offer PDF attached.',
      facts: { counterPrice: '$292,000', closingTimeline: '45-day close' },
      attachments: [
        {
          filename: 'Counter_Offer_1401_Magnolia.pdf',
          template: 'counter-offer',
          data: {
            address: '1401 Magnolia Blvd, Apple Town',
            offerDate: '{{date:-21}}',
            seller: 'Estate of Harold Nguyen, Bao Nguyen Executor',
            offerPrice: '285,000',
            counterPrice: '292,000',
            closingDate: '{{date:+25}}',
            extraTerm: 'Closing contingent upon executor obtaining Letters Testamentary from Travis County Probate Court and clear title. Buyer acknowledges estate sale timeline.',
            expiry: '5:00 PM on the third business day after delivery',
          },
        },
      ],
    },
    {
      id: 'magnolia-05',
      dayOffset: -19,
      time: '11:00',
      fromPersona: 'rajkapoor',
      toPersonas: ['alex'],
      subject: 'Re: Counter — 1401 Magnolia Blvd',
      replyTo: 'magnolia-04',
      intent:
        'Raj accepts the counter at $292,000 with the 45-day close. Deal is executed. Raj asks about the probate timeline and whether there are any known title issues.',
      facts: { acceptedPrice: '$292,000' },
    },
    {
      id: 'magnolia-06',
      dayOffset: -14,
      time: '15:00',
      fromPersona: 'lonestartitle',
      toPersonas: ['alex'],
      subject: 'Title commitment — 1401 Magnolia Blvd (EXCEPTIONS)',
      intent:
        'Lone Star Title sends the title commitment for 1401 Magnolia Blvd. PROBLEM: Schedule B reveals a 2018 mechanic\'s lien of $8,200 filed by Summit Roofing LLC against the property — the contractor did roof work but never released the lien even though the work was paid for in 2019. Additionally, the title company requires Letters Testamentary from probate court before the estate can convey. Title commitment PDF attached with the lien listed as a Schedule B exception.',
      facts: { lienAmount: '$8,200', lienholder: 'Summit Roofing LLC', lienYear: '2018', requirement: 'Letters Testamentary from Travis County Probate Court' },
      attachments: [
        {
          filename: 'Title_Commitment_1401_Magnolia.pdf',
          template: 'title-commitment',
          data: {
            address: '1401 Magnolia Blvd, Apple Town',
            buyer: 'Raj Kapoor\'s buyer (conventional financing)',
            price: '292,000',
            effectiveDate: '{{date:-14}}',
            exception1: 'Mechanic\'s lien filed 2018 by Summit Roofing LLC in the amount of $8,200. Lien must be released prior to closing.',
            exception2: 'Letters Testamentary from Travis County Probate Court required — estate of Harold Nguyen, Bao Nguyen named executor.',
          },
        },
      ],
    },
    {
      id: 'magnolia-07',
      dayOffset: -8,
      time: '09:30',
      fromPersona: 'hardin',
      toPersonas: ['alex'],
      subject: 'Magnolia Blvd — lien resolution + Letters Testamentary',
      intent:
        'Hardin & Cole (the closing attorneys) confirms two items resolved: (1) They tracked down Summit Roofing LLC, confirmed the roof work was paid in full in August 2019, and obtained a signed affidavit and lien release; the release has been filed with the county. (2) Letters Testamentary were issued by the Travis County Probate Court naming Bao Nguyen as independent executor. Both items should clear title within 5 business days.',
      facts: { lienResolution: 'paid in full Aug 2019, affidavit + release filed', lettersTestamentary: 'issued by Travis County Probate Court', clearanceETA: '5 business days' },
    },
    {
      id: 'magnolia-08',
      dayOffset: -3,
      time: '10:00',
      fromPersona: 'lonestartitle',
      toPersonas: ['alex'],
      ccPersonas: ['rajkapoor'],
      subject: 'Title cleared — 1401 Magnolia Blvd',
      intent:
        'Lone Star Title confirms the mechanic\'s lien has been released of record, Letters Testamentary are on file, and title is now clear. Ready to schedule closing. Asks for preferred dates.',
      facts: { titleCleared: 'yes', lienReleased: 'yes', lettersOnFile: 'yes' },
    },
  ],
};

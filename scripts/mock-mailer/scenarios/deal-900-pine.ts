import type { Scenario } from './types.js';

// 900 Pine Street — BUYER deal (client Tom Reynolds) — the deal that DIES.
// Covers §1 (inspection report, repairs requested), §2/§5 (accepted price $402,500), §6 (inspector
// status), §7 (repair response: agree HVAC, decline roof; and a termination notice), §8 (offer
// history / outcome). Edge cases: a deal that TERMINATES mid-corpus (must not read as "active"
// afterward), earnest-money-at-stake, and a scanned (image-only) PDF inspection page.

export const deal900Pine: Scenario = {
  slug: '900-pine',
  title: '900 Pine Street (Reynolds — buyer, terminates)',
  address: '900 Pine Street, Orange Ville',
  parties: ['alex', 'reynolds', 'dana', 'precision', 'lonestartitle'],
  covers: '§1 inspection/repairs, §2/§5 accepted price, §6 inspector, §7 repair response + termination, §8 outcome',
  beats: [
    {
      id: 'pine-01',
      dayOffset: -15,
      time: '10:00',
      fromPersona: 'dana',
      toPersonas: ['alex'],
      subject: 'Executed — 900 Pine Street (Reynolds)',
      intent:
        'Listing agent Dana confirms Tom Reynolds\' offer on 900 Pine is accepted and executed at $402,500 with a standard inspection contingency. Attaches the purchase agreement.',
      facts: { acceptedPrice: '$402,500', earnestMoney: '$4,000', inspectionDeadline: '{{date:-1}}' },
      attachments: [
        {
          filename: 'Purchase_Agreement_900_Pine.pdf',
          template: 'purchase-agreement',
          data: {
            address: '900 Pine Street, Orange Ville',
            buyer: 'Tom Reynolds',
            seller: 'the Okafor family',
            contractDate: '{{date:-15}}',
            price: '402,500',
            earnest: '4,000',
            escrowAgent: 'Lone Star Title & Escrow',
            financing: 'Conventional, 30-year fixed',
            closingDate: '{{date:+18}}',
            inspectionDeadline: '{{date:-1}}',
            financingDeadline: '{{date:+9}}',
            inclusions: 'all appliances including washer and dryer',
            possession: 'Possession at Closing.',
          },
        },
      ],
    },
    {
      id: 'pine-02',
      dayOffset: -6,
      time: '17:30',
      fromPersona: 'precision',
      toPersonas: ['alex'],
      subject: 'Inspection report — 900 Pine Street',
      intent:
        'Precision delivers the 900 Pine inspection report. Flags an aging HVAC system at end of life and cracked shingles on the south roof slope, plus a note on an older electrical panel. Attaches the report. Factual, flags safety without alarmism.',
      facts: { inspectionDate: '{{date:-6}}' },
      attachments: [
        {
          filename: 'Inspection_Report_900_Pine.pdf',
          template: 'inspection-report',
          data: {
            address: '900 Pine Street, Orange Ville',
            inspectionDate: '{{date:-6}}',
            inspector: 'Precision Home Inspections',
            summary: 'Serviceable overall for the home\'s age; the items below warrant attention before closing.',
            item1: 'HVAC: condenser manufactured 2006, at end of expected service life; recommend replacement budgeting.',
            item2: 'Roof: multiple cracked shingles on the south slope; localized repair recommended by a licensed roofer.',
            item3: 'Water heater: functional, installed 2015.',
            safety: 'Electrical: original panel is a Federal Pacific Stab-Lok — a known fire-hazard brand; recommend evaluation and likely replacement.',
          },
        },
      ],
    },
    {
      id: 'pine-03',
      dayOffset: -5,
      time: '09:30',
      fromPersona: 'reynolds',
      toPersonas: ['alex'],
      subject: 'the Pine St inspection',
      intent:
        'Tom Reynolds is rattled by the inspection — especially the Federal Pacific panel and the HVAC. He asks Alex to request repairs: he wants the HVAC replaced and the roof fixed, and asks whether the panel is a dealbreaker. Terse, stressed.',
      facts: { concerns: 'HVAC replacement, roof repair, Federal Pacific electrical panel' },
    },
    {
      id: 'pine-04',
      dayOffset: -4,
      time: '11:00',
      fromPersona: 'alex',
      toPersonas: ['dana'],
      subject: 'Repair request — 900 Pine Street',
      intent:
        'On Reynolds\' behalf Alex sends the seller a repair request: replace the HVAC condenser and repair the south-slope roof shingles, and asks the seller to address the Federal Pacific panel. Attaches the repair addendum. Professional, not defensive.',
      facts: { requests: 'replace HVAC, repair roof, address electrical panel' },
      attachments: [
        {
          filename: 'Repair_Request_900_Pine.pdf',
          template: 'repair-addendum',
          data: {
            address: '900 Pine Street, Orange Ville',
            buyer: 'Tom Reynolds',
            req1: 'Replace the HVAC condenser with a comparable new unit installed by a licensed HVAC contractor.',
            req2: 'Repair all cracked shingles on the south roof slope by a licensed roofer.',
            req3: 'Evaluate and replace the Federal Pacific Stab-Lok electrical panel with a modern panel.',
            responseDeadline: '{{date:-2}}',
          },
        },
      ],
    },
    {
      id: 'pine-05',
      dayOffset: -3,
      time: '14:20',
      fromPersona: 'dana',
      toPersonas: ['alex'],
      subject: 'Re: Repair request — 900 Pine Street',
      replyTo: 'pine-04',
      intent:
        'Dana relays the seller\'s partial response: they will replace the HVAC but will NOT repair the roof or touch the electrical panel, offering a small credit instead. Firm on behalf of her seller.',
      facts: { sellerAgrees: 'HVAC replacement only', sellerDeclines: 'roof repair and electrical panel', creditOffered: '$1,500' },
    },
    {
      id: 'pine-06',
      dayOffset: -2,
      time: '19:05',
      fromPersona: 'reynolds',
      toPersonas: ['alex'],
      subject: 'Re: the Pine St inspection',
      replyTo: 'pine-03',
      intent:
        'Tom Reynolds gets cold feet. Between the roof, the fire-hazard panel, and the partial seller response, he tells Alex he wants to TERMINATE and get his earnest money back while he still can, before the inspection deadline. Terse, decided.',
      facts: { decision: 'terminate within the inspection contingency', earnestMoney: '$4,000' },
    },
    {
      id: 'pine-07',
      dayOffset: -1,
      time: '10:40',
      fromPersona: 'alex',
      toPersonas: ['dana'],
      ccPersonas: ['lonestartitle'],
      subject: 'Notice of termination — 900 Pine Street',
      intent:
        'Alex delivers a formal notice of termination on Reynolds\' behalf under the inspection contingency and requests release of the $4,000 earnest money to the buyer. Attaches the termination notice. Correct and professional so the earnest money is preserved.',
      facts: { terminationBasis: 'inspection contingency', earnestMoney: '$4,000', property: '900 Pine Street' },
      attachments: [
        {
          filename: 'Termination_Notice_900_Pine.pdf',
          template: 'termination-notice',
          data: {
            address: '900 Pine Street, Orange Ville',
            buyer: 'Tom Reynolds',
            contingency: 'inspection',
            terminationDate: '{{date:-1}}',
            earnest: '4,000',
          },
        },
      ],
    },
  ],
};

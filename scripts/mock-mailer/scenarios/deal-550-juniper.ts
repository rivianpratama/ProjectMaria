import type { Scenario } from './types.js';

// 550 Juniper Way — LISTING/SELLER deal (client Lauren Ito), multi-offer + backup contract.
// Covers: multi-offer comparison (conventional $472k vs cash $465k), backup contract mechanics,
// primary buyer terminates on foundation crack, backup activates, cash close. Edge cases: buyer
// identity CHANGES mid-deal (Pham → Castellano), Raj Kapoor appears on this deal AND on
// Magnolia (cross-deal agent), Marcus Bell also appears (cross-deal agent), foundation crack is
// a structural/safety finding, Alex is the LISTING agent (seller-side dynamic), pool pump age,
// earnest money refund on terminated offer vs none on cash offer.

export const deal550Juniper: Scenario = {
  slug: '550-juniper',
  title: '550 Juniper Way (Ito — seller, multi-offer + backup)',
  address: '550 Juniper Way, Orange Ville',
  parties: ['alex', 'laurenito', 'rajkapoor', 'marcus', 'precision', 'lonestartitle'],
  covers: 'multi-offer, backup contract activation, foundation crack, buyer change, cash close, earnest refund',
  beats: [
    {
      id: 'juniper-01',
      dayOffset: -26,
      time: '09:00',
      fromPersona: 'laurenito',
      toPersonas: ['alex'],
      subject: 'Ready to list — 550 Juniper Way',
      intent:
        'Lauren Ito tells Alex she\'s ready to list her home at 550 Juniper Way, Orange Ville. Specs: 4 bed / 3 bath, 2,100 sq ft, pool, recently renovated kitchen with quartz counters and stainless appliances. Wants to list at $479,000. Asks about marketing strategy and expected timeline. Organized, direct.',
      facts: { listPrice: '$479,000', specs: '4 bed / 3 bath, 2,100 sq ft', features: 'pool, renovated kitchen with quartz counters' },
    },
    {
      id: 'juniper-02',
      dayOffset: -22,
      time: '10:00',
      fromPersona: 'rajkapoor',
      toPersonas: ['alex'],
      subject: 'Offer on 550 Juniper Way — Pham',
      intent:
        'Raj Kapoor submits Offer A: $472,000, conventional financing, 30-day close, standard inspection contingency, $5,000 earnest money. Buyer: David Pham, relocating from Dallas. Raj pushes the offer as strong and asks for quick response. Purchase agreement PDF attached.',
      facts: { offerAPrice: '$472,000', offerABuyer: 'David Pham', offerAFinancing: 'Conventional', offerAClose: '30 days', offerAEarnest: '$5,000' },
      attachments: [
        {
          filename: 'Purchase_Agreement_550_Juniper_Pham.pdf',
          template: 'purchase-agreement',
          data: {
            address: '550 Juniper Way, Orange Ville',
            buyer: 'David Pham',
            seller: 'Lauren Ito',
            price: '472,000',
            earnest: '5,000',
            financing: 'Conventional loan',
            closingDate: '{{date:+8}}',
            inspectionDeadline: '{{date:-12}}',
            financingDeadline: '{{date:-2}}',
            inclusions: 'all built-in appliances, pool equipment, window coverings, attached fixtures',
            possession: 'Possession at Closing.',
          },
        },
      ],
    },
    {
      id: 'juniper-03',
      dayOffset: -22,
      time: '14:30',
      fromPersona: 'marcus',
      toPersonas: ['alex'],
      subject: 'Cash offer — 550 Juniper Way (Castellano)',
      intent:
        'Marcus Bell submits Offer B: $465,000, ALL CASH, 14-day close, NO contingencies — no inspection, no financing, no appraisal. Buyer: Nina Castellano, local investor. Marcus emphasizes the certainty of a cash close with zero contingency risk. No earnest money (cash deals in this market often skip it).',
      facts: { offerBPrice: '$465,000', offerBBuyer: 'Nina Castellano', offerBFinancing: 'Cash', offerBClose: '14-day close', offerBContingencies: 'none waived', offerBEarnest: 'none (cash)' },
    },
    {
      id: 'juniper-04',
      dayOffset: -21,
      time: '08:00',
      fromPersona: 'alex',
      toPersonas: ['laurenito'],
      subject: 'Two offers on Juniper — let\'s review',
      intent:
        'Alex presents both offers to Lauren Ito with analysis. Offer A ($472k conventional) is $7,000 higher but has contingencies and a 30-day close — risk of falling through. Offer B ($465k cash) is lower but certain: no financing risk, no inspection contingency, 14-day close. Alex recommends accepting Offer A for the higher price but keeping Offer B as a backup in case Offer A falls through. Strategic, clear-headed.',
      facts: { offerANet: 'higher price but contingency risk', offerBNet: 'lower but certain cash close', recommendation: 'accept Offer A, keep Offer B as backup' },
    },
    {
      id: 'juniper-05',
      dayOffset: -20,
      time: '11:00',
      fromPersona: 'alex',
      toPersonas: ['rajkapoor'],
      ccPersonas: ['marcus'],
      subject: 'Acceptance + backup — 550 Juniper Way',
      intent:
        'Alex notifies Raj Kapoor that Offer A (David Pham, $472,000) is accepted as the primary contract. Notifies Marcus Bell (CC) that Offer B (Nina Castellano, $465,000 cash) is the designated backup — it automatically activates if Offer A terminates within the contingency period per the backup addendum.',
      facts: { acceptedOffer: 'Offer A — David Pham at $472,000', backupOffer: 'Offer B — Nina Castellano at $465,000 cash, auto-activates on termination' },
    },
    {
      id: 'juniper-06',
      dayOffset: -16,
      time: '13:00',
      fromPersona: 'precision',
      toPersonas: ['alex'],
      subject: 'Inspection report — 550 Juniper Way',
      intent:
        'Ray Okafor delivers the inspection report for 550 Juniper Way. MAJOR finding: visible foundation crack on the north wall of the garage, approximately 3/8 inch wide, with evidence of recent movement (stair-step cracking pattern in the brick veneer above). Recommends immediate evaluation by a licensed structural engineer. Additional items: pool pump is 9 years old and nearing end of useful life, one bathroom has an active slow leak under the vanity. Inspection report PDF attached.',
      facts: { foundationCrack: '3/8 inch crack, north garage wall, stair-step cracking in brick veneer, recommend structural engineer', poolPump: '9 years old, nearing end of life', bathroomLeak: 'active slow leak under vanity in hall bathroom' },
      attachments: [
        {
          filename: 'Inspection_Report_550_Juniper.pdf',
          template: 'inspection-report',
          data: {
            address: '550 Juniper Way, Orange Ville',
            inspectionDate: '{{date:-16}}',
            inspector: 'Precision Home Inspections (Ray Okafor)',
            summary: 'The home is in generally good condition with a recently renovated kitchen. However, a significant structural concern was identified that warrants immediate professional evaluation.',
            item1: 'FOUNDATION: Visible crack on the north garage wall, approximately 3/8 inch wide. Stair-step cracking pattern observed in the brick veneer above, indicating potential differential settlement with evidence of recent movement. RECOMMEND: Licensed structural engineer evaluation before proceeding.',
            item2: 'POOL: Pool pump unit is approximately 9 years old and nearing the end of its expected service life (typically 8-12 years). Operational at time of inspection but replacement should be budgeted.',
            item3: 'PLUMBING: Active slow leak under the hall bathroom vanity. Supply line connection appears to be seeping. Repair by licensed plumber recommended.',
            safety: 'Electrical panel is a 200-amp Square D panel in good condition. Smoke and CO detectors present. No immediate safety hazards beyond the foundation concern noted above.',
          },
        },
      ],
    },
    {
      id: 'juniper-07',
      dayOffset: -15,
      time: '09:00',
      fromPersona: 'rajkapoor',
      toPersonas: ['alex'],
      subject: 'Termination — 550 Juniper Way (Pham)',
      intent:
        'Raj Kapoor notifies Alex that David Pham is exercising the inspection contingency to terminate the contract. The foundation crack is a deal-breaker — Pham consulted a structural engineer who estimated $12,000 to $18,000 in foundation repairs. Requests the full $5,000 earnest money refund per the inspection contingency terms. Termination notice PDF attached.',
      facts: { terminationReason: 'foundation crack — structural engineer estimated $12,000-$18,000 repair', earnestRefund: '$5,000 to be refunded to David Pham' },
      attachments: [
        {
          filename: 'Termination_Notice_550_Juniper_Pham.pdf',
          template: 'termination-notice',
          data: {
            address: '550 Juniper Way, Orange Ville',
            contingency: 'inspection',
            terminationDate: '{{date:-15}}',
            earnest: '5,000',
            buyer: 'David Pham',
          },
        },
      ],
    },
    {
      id: 'juniper-08',
      dayOffset: -14,
      time: '10:00',
      fromPersona: 'alex',
      toPersonas: ['laurenito'],
      subject: 'Pham termination + backup activation — Juniper',
      intent:
        'Alex tells Lauren that Offer A (David Pham) terminated due to the foundation crack. The good news: the backup offer from Nina Castellano ($465,000 cash, no contingencies) automatically activates per the backup addendum. The cash buyer is aware of the inspection report findings, including the foundation crack, and is proceeding anyway — cash investors often absorb repair costs. The new buyer is Nina Castellano at $465,000.',
      facts: { backupActivated: 'yes', currentBuyer: 'Nina Castellano', currentPrice: '$465,000', foundationAwareness: 'buyer aware, proceeding as-is' },
    },
    {
      id: 'juniper-09',
      dayOffset: -14,
      time: '11:00',
      fromPersona: 'alex',
      toPersonas: ['marcus'],
      subject: 'Backup activated — 550 Juniper Way (Castellano)',
      intent:
        'Alex notifies Marcus Bell that the backup offer is now the primary contract. Nina Castellano at $465,000 cash, 14-day close from activation date. Closing target: {{date:+0}}. No contingencies. Asks Marcus to confirm Nina is still ready to proceed.',
      facts: { closingTarget: '{{date:+0}}', buyer: 'Nina Castellano', price: '$465,000' },
    },
    {
      id: 'juniper-10',
      dayOffset: -7,
      time: '14:00',
      fromPersona: 'marcus',
      toPersonas: ['alex'],
      subject: 'Re: Backup activated — 550 Juniper Way (Castellano)',
      replyTo: 'juniper-09',
      intent:
        'Marcus confirms Nina Castellano is ready to close. Has proof of funds on file. Asks if the seller can have the pool pump serviced before closing as a goodwill gesture. Also mentions Nina plans to get the foundation repaired herself post-closing — she has a contractor lined up.',
      facts: { proofOfFunds: 'on file', poolPumpRequest: 'service before closing', foundationPlan: 'buyer will repair post-closing, has contractor' },
    },
    {
      id: 'juniper-11',
      dayOffset: -2,
      time: '09:00',
      fromPersona: 'lonestartitle',
      toPersonas: ['alex'],
      ccPersonas: ['marcus'],
      subject: 'Closing scheduled — 550 Juniper Way',
      intent:
        'Lone Star Title confirms the closing is scheduled for {{date:+0}}. All-cash transaction, no lender involved, title is clear. Preliminary seller net sheet: sale price $465,000, less 5% total commission ($23,250), less seller closing costs ($2,100), net to seller approximately $439,650.',
      facts: { closingDate: '{{date:+0}}', salePrice: '$465,000', commission: '$23,250 (5%)', sellerCosts: '$2,100', sellerNet: '$439,650' },
    },
  ],
};

import type { Scenario } from './types.js';

// 77 Spruce Drive — BUYER deal (client Jordan Webb), appraisal gap + lender switch.
// Covers: appraisal gap ($17k under contract), price amendment ($435k→$425k), lender switch
// mid-deal (Bright Lending fired → First National rush), amendment chain (3 amendments),
// closing disclosure math. Edge cases: Jordan Webb name collision with Marcus Webb (Bright
// Lending loan officer), same lender (Bright Lending) fired after appearing on 3 other deals,
// price that CHANGES requiring "current price" tracking, lender that CHANGES mid-deal.

export const deal77Spruce: Scenario = {
  slug: '77-spruce',
  title: '77 Spruce Drive (Webb — buyer, appraisal gap + lender switch)',
  address: '77 Spruce Drive, Banana Village',
  parties: ['alex', 'jordanwebb', 'dana', 'brightlending', 'firstnational', 'appraiser'],
  covers: 'appraisal gap, price amendment, lender switch, amendment chain, closing disclosure math, name collision trap',
  beats: [
    {
      id: 'spruce-01',
      dayOffset: -22,
      time: '10:15',
      fromPersona: 'jordanwebb',
      toPersonas: ['alex'],
      subject: '77 Spruce Drive — let\'s go for it',
      intent:
        'Jordan Webb tells Alex they love 77 Spruce Drive and want to offer $435,000. They\'ve been pre-approved through Bright Lending (Marcus Webb) for up to $460,000. Wants a quick close. Nervous but excited first-time buyer energy.',
      facts: { offerPrice: '$435,000', preapproval: '$460,000 through Bright Lending' },
    },
    {
      id: 'spruce-02',
      dayOffset: -21,
      time: '14:00',
      fromPersona: 'alex',
      toPersonas: ['dana'],
      subject: 'Offer — 77 Spruce Drive (Webb)',
      intent:
        'Alex submits the Jordan Webb offer to listing agent Dana Whitfield. $435,000, conventional financing through Bright Lending, earnest money $6,500, 30-day close. Attaches the executed purchase agreement.',
      facts: { price: '$435,000', earnest: '$6,500', financing: 'Conventional via Bright Lending' },
      attachments: [
        {
          filename: 'Purchase_Agreement_77_Spruce.pdf',
          template: 'purchase-agreement',
          data: {
            address: '77 Spruce Drive, Banana Village',
            buyer: 'Jordan Webb',
            seller: 'the Okafor Family Trust',
            price: '435,000',
            earnest: '6,500',
            financing: 'Conventional loan via Bright Lending',
            closingDate: '{{date:+8}}',
            inspectionDeadline: '{{date:-12}}',
            financingDeadline: '{{date:-2}}',
            inclusions: 'all built-in appliances, window coverings, attached light fixtures, garage door opener',
            possession: 'Possession at Closing.',
          },
        },
      ],
    },
    {
      id: 'spruce-03',
      dayOffset: -20,
      time: '09:30',
      fromPersona: 'dana',
      toPersonas: ['alex'],
      subject: 'Re: Offer — 77 Spruce Drive (Webb)',
      replyTo: 'spruce-02',
      intent:
        'Dana Whitfield confirms the seller accepts the Webb offer at $435,000. Clean acceptance, no counter. Notes the seller is the Okafor Family Trust.',
      facts: { acceptedPrice: '$435,000', seller: 'Okafor Family Trust' },
    },
    {
      id: 'spruce-04',
      dayOffset: -13,
      time: '11:00',
      fromPersona: 'appraiser',
      toPersonas: ['alex'],
      subject: 'Appraisal completed — 77 Spruce Drive',
      intent:
        'Delgado Appraisal reports the appraised value for 77 Spruce Drive: $418,000. The property is 1,650 sq ft, 3 bed / 2 bath. Notes that comparable sales in the area support the $418,000 value but not the $435,000 contract price. This creates a $17,000 appraisal gap.',
      facts: { appraisedValue: '$418,000', sqft: '1,650', bedBath: '3 bed / 2 bath', gap: '$17,000' },
    },
    {
      id: 'spruce-05',
      dayOffset: -12,
      time: '19:45',
      fromPersona: 'jordanwebb',
      toPersonas: ['alex'],
      subject: 'the appraisal is HOW much??',
      intent:
        'Jordan Webb panics about the $17,000 appraisal gap. The bank will only lend based on $418,000, not $435,000. Asks Alex what their options are — can the seller drop the price? Does Jordan have to come up with $17,000 in cash? Very anxious, lots of questions.',
      facts: { gap: '$17,000', concern: 'bank will only lend based on appraised value' },
    },
    {
      id: 'spruce-06',
      dayOffset: -11,
      time: '08:30',
      fromPersona: 'alex',
      toPersonas: ['dana'],
      subject: 'Price amendment — 77 Spruce Drive',
      intent:
        'Alex proposes a price reduction to Dana: seller reduces to $425,000 (splitting the gap), and buyer brings $7,000 cash above the appraised value to cover the remaining difference ($425,000 - $418,000 = $7,000). Attaches the amendment as a counter-offer document showing the price change from $435,000 to $425,000.',
      facts: { amendedPrice: '$425,000', buyerCash: '$7,000', originalPrice: '$435,000', appraisedValue: '$418,000' },
      attachments: [
        {
          filename: 'Amendment_1_Price_77_Spruce.pdf',
          template: 'counter-offer',
          data: {
            address: '77 Spruce Drive, Banana Village',
            offerDate: '{{date:-21}}',
            seller: 'the Okafor Family Trust',
            offerPrice: '435,000',
            counterPrice: '425,000',
            closingDate: '{{date:+8}}',
            extraTerm: 'Buyer to bring $7,000 cash above appraised value ($418,000) to cover the appraisal gap. All other terms unchanged.',
            expiry: '5:00 PM on the second business day after delivery',
          },
        },
      ],
    },
    {
      id: 'spruce-07',
      dayOffset: -10,
      time: '16:00',
      fromPersona: 'dana',
      toPersonas: ['alex'],
      subject: 'Re: Price amendment — 77 Spruce Drive',
      replyTo: 'spruce-06',
      intent:
        'Dana confirms the seller agrees to reduce the price to $425,000. Amendment executed. The current contract price is now $425,000.',
      facts: { currentPrice: '$425,000' },
    },
    {
      id: 'spruce-08',
      dayOffset: -7,
      time: '10:00',
      fromPersona: 'brightlending',
      toPersonas: ['alex'],
      subject: 'Underwriting delay — 77 Spruce Drive',
      intent:
        'Marcus Webb (Bright Lending) apologetically emails Alex about an underwriting snag on the Webb file. Employment verification is taking longer than expected and they cannot meet the current closing date. Needs a 14-day extension. Vague on details, reassuring tone. (This is the trigger for Alex to fire Bright Lending.)',
      facts: { issue: 'employment verification delay', extensionNeeded: '14-day extension' },
    },
    {
      id: 'spruce-09',
      dayOffset: -6,
      time: '09:00',
      fromPersona: 'alex',
      toPersonas: ['jordanwebb'],
      ccPersonas: ['dana'],
      subject: 'Lender change + closing extension — 77 Spruce Drive',
      intent:
        'Alex tells Jordan (CC Dana) they\'re switching lenders from Bright Lending to First National Mortgage (Rachel Ortiz), who can do a rush underwrite. Bright Lending can\'t close on time. New closing date pushed to {{date:+8}}. Professional but firm — this is the right move to save the deal.',
      facts: { newLender: 'First National Mortgage (Rachel Ortiz)', previousLender: 'Bright Lending', newClosingDate: '{{date:+8}}' },
    },
    {
      id: 'spruce-10',
      dayOffset: -3,
      time: '11:30',
      fromPersona: 'firstnational',
      toPersonas: ['alex'],
      subject: 'Clear to close — 77 Spruce Drive (Webb)',
      intent:
        'Rachel Ortiz (First National Mortgage) confirms rush underwriting is complete and the Webb file is clear to close. Attaches the preliminary closing disclosure with final numbers.',
      facts: { clearToClose: 'yes', salePrice: '$425,000', loanAmount: '$376,200', cashToClose: '$57,300' },
      attachments: [
        {
          filename: 'Closing_Disclosure_77_Spruce.pdf',
          template: 'closing-disclosure',
          data: {
            address: '77 Spruce Drive, Banana Village',
            closingDate: '{{date:+8}}',
            price: '425,000',
            loanAmount: '376,200',
            cashToClose: '57,300',
            taxProration: 'Seller credits Buyer $1,840 for taxes accrued through Closing Date',
          },
        },
      ],
    },
  ],
};

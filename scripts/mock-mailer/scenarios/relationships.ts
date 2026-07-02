import type { Scenario } from './types.js';

// Client-history / relationship scenarios and a stalled deal.
// Covers §8 (prior deal history, last-contact date, offer history), §5 (stalled deal).
//
// NOTE on timing: live SMTP delivery stamps arrival = now, so genuinely-OLD mail (a 2019 deal, a
// "last contact 4 months ago") can't be created by sending in real time. Two of these threads are
// therefore framed as RECENT re-engagements that REFERENCE the past in their content (works live).
// For true elapsed-time scenarios (stalled >1 week, last-contact months ago), run with --phase drip
// over real days, or use the optional IMAP backfill (see README "Seeding genuinely-old mail").

export const relMartinez: Scenario = {
  slug: 'rel-martinez',
  title: 'Martinez — repeat client re-engaging (§8 prior deal history)',
  parties: ['alex', 'martinez'],
  covers: '§8 prior deal history / repeat client',
  beats: [
    {
      id: 'martinez-01',
      dayOffset: -3,
      time: '19:30',
      fromPersona: 'martinez',
      toPersonas: ['alex'],
      subject: 'It\'s been a while!',
      intent:
        'Sofia Martinez reconnects warmly: Alex helped her family BUY their current home at 14 Cypress Court back in 2019, and now they\'re ready to sell it and move up. She asks to set up a listing appointment. Familiar, friendly. (Answers "have I worked with the Martinez family before?" → yes, 2019 purchase of 14 Cypress Court.)',
      facts: { priorDeal: 'purchase of 14 Cypress Court in 2019', intent: 'now wants to sell and move up' },
    },
  ],
};

export const relChen: Scenario = {
  slug: 'rel-chen',
  title: 'Sarah Chen — past lead (§8 last-contact / preferences)',
  parties: ['alex', 'chen'],
  covers: '§8 last contact date + stated preferences recall',
  beats: [
    {
      id: 'chen-01',
      dayOffset: -95,
      time: '11:00',
      fromPersona: 'chen',
      toPersonas: ['alex'],
      subject: 'Thinking about buying next year',
      intent:
        'Sarah Chen, a lead, tells Alex what she\'s looking for: a 3-bedroom single-family home under $400,000, in the Apple Town school district, with a yard for a dog, ideally move-in ready. Says she probably won\'t be ready until next year. Polite, exploratory. (Records her stated preferences for later recall.)',
      facts: {
        preferences: '3-bedroom single-family under $400,000, Apple Town schools, yard for a dog, move-in ready',
        timeline: 'not ready until next year',
      },
    },
    {
      id: 'chen-02',
      dayOffset: -90,
      time: '09:15',
      fromPersona: 'alex',
      toPersonas: ['chen'],
      subject: 'Re: Thinking about buying next year',
      replyTo: 'chen-01',
      intent:
        'Alex replies warmly, says he\'ll keep an eye out and will check back in. Friendly, low-pressure. (This is the LAST contact with Sarah Chen — useful for "when did I last email Sarah Chen?")',
      facts: {},
    },
  ],
};

export const relWillow: Scenario = {
  slug: 'rel-willow',
  title: '200 Willow Court — STALLED deal (§5 stalled)',
  address: '200 Willow Court, Banana Village',
  parties: ['alex', 'marcus', 'brightlending'],
  covers: '§5 stalled deal (no activity for over a week)',
  beats: [
    {
      id: 'willow-01',
      dayOffset: -24,
      time: '10:30',
      fromPersona: 'marcus',
      toPersonas: ['alex'],
      subject: 'Executed — 200 Willow Court',
      intent:
        'Buyer-agent Marcus confirms the contract on Alex\'s Willow Court listing is executed at $340,000, inspection period underway. Businesslike.',
      facts: { acceptedPrice: '$340,000', property: '200 Willow Court' },
    },
    {
      id: 'willow-02',
      dayOffset: -11,
      time: '14:00',
      fromPersona: 'brightlending',
      toPersonas: ['alex'],
      subject: 'Appraisal ordered — 200 Willow Court',
      intent:
        'Bright Lending notes the appraisal was ordered and they\'re waiting on the buyer to return a couple of documents. Slightly vague. (This is the LAST activity on Willow Court — after this the thread goes silent, so it should surface as a stalled deal with no recent activity.)',
      facts: { lastActivity: 'appraisal ordered, waiting on buyer docs' },
    },
  ],
};

export const relationshipScenarios: Scenario[] = [relMartinez, relChen, relWillow];

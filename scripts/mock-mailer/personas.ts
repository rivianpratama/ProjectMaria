// The cast. Each persona is a fictional participant in Maria's deals. A persona sends from a
// real email ACCOUNT (accountId → resolved to an address + SMTP creds in config.ts). Several
// personas may share one account: Maria sees them apart by display name + signature, exactly as
// real inboxes work (e.g. two loan officers at the same firm sending from one shared demo mailbox).
//
// `voice` guides the body writer's tone. `signature` is appended to every email this persona sends
// (and is where phone numbers live — the contact-enrichment scenarios rely on that).

export type Role =
  | 'agent'          // the user — Maria's owner; this is the inbox Maria connects to
  | 'buyer'
  | 'seller'
  | 'client'         // a buyer/seller client of the agent
  | 'listing-agent'
  | 'buyer-agent'
  | 'lender'
  | 'title'
  | 'attorney'
  | 'inspector'
  | 'appraiser'
  | 'hoa'
  | 'vendor'
  | 'noise';         // newsletters, marketing, MLS alerts

export interface Persona {
  id: string;
  name: string;
  role: Role;
  /** Which configured account this persona sends from (see config.ts / accounts.local.json). */
  accountId: string;
  /** Appended to every outbound email. Include phones here — contact scenarios depend on it. */
  signature: string;
  /** Tone/voice notes for the body writer. */
  voice: string;
}

// Account ids referenced below. The agent account is the inbox Maria reads; the rest are senders.
// Keep this list small — one sender account can host many personas.
export const ACCOUNT_IDS = ['agent', 'buyerside', 'otherside', 'services', 'noise'] as const;

export const PERSONAS: Record<string, Persona> = {
  // ── The agent (Maria's owner) ──────────────────────────────────────────
  alex: {
    id: 'alex',
    name: 'Alex Rivera',
    role: 'agent',
    accountId: 'agent',
    signature:
      'Alex Rivera\nRivera Residential | Lic. #TX-0198234\nDirect: (512) 555-0142\nalex.rivera.realtor.demo@gmail.com',
    voice: 'Warm, concise, professional. Advocates hard for the client but stays collegial with the other side.',
  },

  // ── Clients (buyers/sellers Alex represents) ───────────────────────────
  johnson: {
    id: 'johnson',
    name: 'Priya & Dev Johnson',
    role: 'client',
    accountId: 'buyerside',
    signature: 'Priya Johnson\n(512) 555-4821',
    voice: 'First-time-ish buyers. Anxious, ask lots of questions, occasionally over-text. Grateful.',
  },
  patel: {
    id: 'patel',
    name: 'Anika Patel',
    role: 'client',
    accountId: 'buyerside',
    signature: 'Anika Patel\n(737) 555-2290',
    voice: 'Detail-oriented buyer. Precise, references numbers, wants confirmations in writing.',
  },
  reynolds: {
    id: 'reynolds',
    name: 'Tom Reynolds',
    role: 'client',
    accountId: 'buyerside',
    signature: 'Tom Reynolds\n(512) 555-7788',
    voice: 'Decisive buyer who gets cold feet after inspection. Terse when stressed.',
  },
  martinez: {
    id: 'martinez',
    name: 'Sofia Martinez',
    role: 'client',
    accountId: 'buyerside',
    signature: 'Sofia Martinez\n(512) 555-3310',
    voice: 'Repeat client, friendly and familiar. Refers to past deals casually.',
  },
  chen: {
    id: 'chen',
    name: 'Sarah Chen',
    role: 'client',
    accountId: 'buyerside',
    signature: 'Sarah Chen\n(469) 555-6120',
    voice: 'Past lead re-engaging. Polite, a little tentative, exploratory.',
  },
  hail: {
    id: 'hail',
    name: 'Greg Hail',
    role: 'client',
    accountId: 'buyerside',
    signature: 'Greg Hail\n(512) 555-9080',
    voice: 'Seller on Oak Ave. Impatient, wants frequent updates, anchors on his net number.',
  },
  nguyen: {
    id: 'nguyen',
    name: 'Bao Nguyen',
    role: 'client',
    accountId: 'buyerside',
    signature: 'Bao Nguyen\n(512) 555-1177',
    voice: 'Buyer on Elm St whose purchase depends on selling their current home. Cautious, plans around contingencies.',
  },
  bauer: {
    id: 'bauer',
    name: 'Ellen Bauer',
    role: 'client',
    accountId: 'buyerside',
    signature: 'Ellen Bauer\n(512) 555-3402',
    voice: 'Seller on Maple St. Organized, asks about HOA paperwork and timelines.',
  },
  kim: {
    id: 'kim',
    name: 'Sarah Kim',
    role: 'client',
    accountId: 'buyerside',
    signature: 'Sarah Kim\n(469) 555-8845',
    voice: 'Buyer on Birch Lane. Competitive, willing to waive contingencies to win; wants a strong cover letter.',
  },

  // ── Other-side agents ──────────────────────────────────────────────────
  dana: {
    id: 'dana',
    name: 'Dana Whitfield',
    role: 'listing-agent',
    accountId: 'otherside',
    signature: 'Dana Whitfield, Realtor®\nApex Realty Group\n(512) 555-6677',
    voice: 'Seasoned listing agent. Polished, guards her seller, sometimes slow to respond.',
  },
  marcus: {
    id: 'marcus',
    name: 'Marcus Bell',
    role: 'buyer-agent',
    accountId: 'otherside',
    signature: 'Marcus Bell\nKeystone Homes\n(512) 555-4409',
    voice: 'Represents the buyer on Alex’s listings. Direct, deal-focused.',
  },
  connie: {
    id: 'connie',
    name: 'Connie Vasquez',
    role: 'listing-agent',
    accountId: 'otherside',
    signature: 'Connie Vasquez, Broker Associate\nLone Star Properties\n(210) 555-1120',
    voice: 'Listing agent on Elm St. Professional but goes quiet for days when the deal gets hard.',
  },

  // ── Transaction service providers ──────────────────────────────────────
  brightlending: {
    id: 'brightlending',
    name: 'Marcus Webb (Bright Lending)',
    role: 'lender',
    accountId: 'services',
    signature: 'Marcus Webb\nSenior Loan Officer, Bright Lending\nNMLS #445120\n(512) 555-8833',
    voice: 'Loan officer. Reassuring but vague on timelines; apologizes when late.',
  },
  firstnational: {
    id: 'firstnational',
    name: 'Rachel Ortiz (First National Mortgage)',
    role: 'lender',
    accountId: 'services',
    signature: 'Rachel Ortiz\nLoan Officer, First National Mortgage\nNMLS #778201\n(469) 555-2245',
    voice: 'Efficient lender, sends clear status updates and firm document requests.',
  },
  lonestartitle: {
    id: 'lonestartitle',
    name: 'Lone Star Title & Escrow',
    role: 'title',
    accountId: 'services',
    signature: 'Escrow Team\nLone Star Title & Escrow\n(512) 555-3400\nescrow@lonestartitle.example',
    voice: 'Title/escrow coordinator. Formal, procedural, schedules signings and requests figures.',
  },
  hardin: {
    id: 'hardin',
    name: 'Hardin & Cole, Attorneys',
    role: 'attorney',
    accountId: 'services',
    signature: 'Legal Assistant to J. Hardin\nHardin & Cole, PLLC\n(512) 555-7010',
    voice: 'Closing attorney’s office. Precise, cautious, legalistic phrasing.',
  },
  precision: {
    id: 'precision',
    name: 'Precision Home Inspections',
    role: 'inspector',
    accountId: 'services',
    signature: 'Ray Okafor\nPrecision Home Inspections\n(512) 555-5521',
    voice: 'Inspector. Plainspoken, factual, flags safety items without alarmism.',
  },
  appraiser: {
    id: 'appraiser',
    name: 'Delgado Appraisal Services',
    role: 'appraiser',
    accountId: 'services',
    signature: 'M. Delgado, Certified Appraiser\nDelgado Appraisal Services\n(512) 555-6644',
    voice: 'Appraiser scheduling access and delivering values. Brief, logistical.',
  },
  hoamgmt: {
    id: 'hoamgmt',
    name: 'Maple Ridge HOA (Sterling Community Mgmt)',
    role: 'hoa',
    accountId: 'services',
    signature: 'Sterling Community Management\nMaple Ridge HOA\n(512) 555-2088',
    voice: 'HOA management company. Bureaucratic, slow, form-driven.',
  },

  // ── New clients (phase 2 corpus) ────────────────────────────────────
  jordanwebb: {
    id: 'jordanwebb',
    name: 'Jordan Webb',
    role: 'client',
    accountId: 'buyerside',
    signature: 'Jordan Webb\n(737) 555-8190',
    voice: 'First-time buyer, nervous about numbers, asks about every fee and wants everything explained. Earnest and grateful.',
  },
  laurenito: {
    id: 'laurenito',
    name: 'Lauren Ito',
    role: 'client',
    accountId: 'buyerside',
    signature: 'Lauren Ito\n(512) 555-4105',
    voice: 'Organized, decisive seller. Wants top dollar. Asks sharp questions about marketing and strategy.',
  },
  miatorres: {
    id: 'miatorres',
    name: 'Mia Torres',
    role: 'client',
    accountId: 'buyerside',
    signature: 'Mia Torres\n(512) 555-7734',
    voice: 'Practical buyer, decisive, wants a fast close since her lease is ending. Friendly, low-drama.',
  },

  // ── New other-side agent (phase 2 corpus) ──────────────────────────
  rajkapoor: {
    id: 'rajkapoor',
    name: 'Raj Kapoor',
    role: 'buyer-agent',
    accountId: 'otherside',
    signature: 'Raj Kapoor, Realtor®\nPinnacle Realty\n(512) 555-3365',
    voice: 'Aggressive deal-closer, follows up constantly, pushes hard on timelines.',
  },

  // ── Wire fraud spoof (noise account, impersonates title company) ───
  wirefraudspoof: {
    id: 'wirefraudspoof',
    name: 'Lone Star Title & Escrow',
    role: 'noise',
    accountId: 'noise',
    signature: 'Escrow Dept.\nLone Star Title & Escrow\n(512) 555-3401\nescrow@lonestartitle-secure.example',
    voice: 'Impersonating the real title company. Urgent, formal, demands confirmation of receipt.',
  },

  // ── Noise ──────────────────────────────────────────────────────────────
  zillow: {
    id: 'zillow',
    name: 'Zillow Listing Alerts',
    role: 'noise',
    accountId: 'noise',
    signature: 'Zillow',
    voice: 'Automated new-listing / price-change digest. Marketing-flavored.',
  },
  mlsalert: {
    id: 'mlsalert',
    name: 'ACTRIS MLS Notifications',
    role: 'noise',
    accountId: 'noise',
    signature: 'ACTRIS MLS',
    voice: 'Automated MLS status-change alerts. Terse system emails.',
  },
  brokerage: {
    id: 'brokerage',
    name: 'Rivera Residential HQ',
    role: 'noise',
    accountId: 'noise',
    signature: 'Rivera Residential — Broker Office',
    voice: 'Internal brokerage newsletter: compliance reminders, CE deadlines, office news.',
  },
  cecourse: {
    id: 'cecourse',
    name: 'AgentEdge CE Courses',
    role: 'noise',
    accountId: 'noise',
    signature: 'AgentEdge',
    voice: 'Marketing spam for continuing-education courses. Pushy, discount-driven.',
  },
  homewarranty: {
    id: 'homewarranty',
    name: 'ShieldHome Warranty',
    role: 'noise',
    accountId: 'noise',
    signature: 'ShieldHome',
    voice: 'Home-warranty upsell marketing. Salesy.',
  },
};

export function persona(id: string): Persona {
  const p = PERSONAS[id];
  if (!p) throw new Error(`Unknown persona id: ${id}`);
  return p;
}

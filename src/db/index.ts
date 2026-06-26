// Barrel re-export of the data layer.
export * from './types.js';
export { getSupabase, driver } from './client.js';

export * from './repositories/conversations.js';
export * from './repositories/profiles.js';
export * from './repositories/deals.js';
export * from './repositories/properties.js';
export * from './repositories/contacts.js';
export * from './repositories/deadlines.js';
export * from './repositories/reminders.js';
export * from './repositories/automations.js';
export * from './repositories/contractFacts.js';
export * from './repositories/tokens.js';
export * from './repositories/oauth.js';
export * from './repositories/workflows.js';
export * from './repositories/memory.js';
export * from './repositories/tokenUsage.js';

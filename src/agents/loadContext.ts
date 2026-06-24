import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Persona bodies live in Context.md next to each agent. Read once at startup.
// Resolves under both `tsx` (src/agents/...) and `node dist` (dist/agents/...)
// because the build copies the .md files into dist. Throws on a missing file so
// we fail fast at boot rather than serving a persona-less agent.
// (This project compiles to CommonJS, so __dirname is the right resolver here.)
export function loadContext(agent: 'convo' | 'ops'): string {
  const path = join(__dirname, agent, 'Context.md');
  try {
    const body = readFileSync(path, 'utf8').trim();
    if (!body) throw new Error('empty');
    return body;
  } catch {
    throw new Error(`[agents] Missing Context.md for "${agent}" at ${path}. Did the build copy step run (npm run build / copy:context)?`);
  }
}

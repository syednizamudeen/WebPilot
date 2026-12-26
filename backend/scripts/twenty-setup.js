#!/usr/bin/env node
// Phase 2 — configure Twenty CRM for WebPilot (custom Company fields + sales pipeline).
// Safe to re-run: existing fields are skipped.
//
//   cd backend
//   node --env-file=../.env scripts/twenty-setup.js                       # fields + Opportunity stages
//   node --env-file=../.env scripts/twenty-setup.js --no-opportunity-stages  # fields only
//
// Needs TWENTY_API_KEY in the root .env, created in Twenty → Settings → Developers → API keys, role Admin
// with a role that has the "Data model" permission (e.g. Admin). See twenty/NOTES.md.
import { config } from '../src/config/index.js';
import { createTwentyClient } from '../src/services/twenty/client.js';
import { runTwentySetup } from '../src/services/twenty/setup.js';

const configureOpportunityStages = !process.argv.includes('--no-opportunity-stages');

if (!config.TWENTY_API_KEY) {
  console.error('TWENTY_API_KEY is empty. Create an API key in Twenty (Settings → Developers → API keys, role Admin),');
  console.error('put it in the root .env as TWENTY_API_KEY=..., then run this again.');
  process.exit(1);
}

// Data-model changes can take a while on the Twenty side, so allow a longer timeout.
const client = createTwentyClient({ apiUrl: config.TWENTY_API_URL, apiKey: config.TWENTY_API_KEY, timeoutMs: 60000 });

console.log(`Configuring Twenty at ${config.TWENTY_API_URL} ...`);
try {
  const result = await runTwentySetup({ request: client.request, log: console.log, configureOpportunityStages });
  console.log('\nSummary');
  console.log(`  created fields : ${result.created.length ? result.created.join(', ') : '(none)'}`);
  console.log(`  already there  : ${result.skipped.length ? result.skipped.join(', ') : '(none)'}`);
  if (result.typeMismatches.length) console.log(`  TYPE MISMATCH  : ${result.typeMismatches.join('; ')}`);
  console.log(`  opportunity stages: ${result.opportunityStages}`);
  if (result.manualSteps.length) {
    console.log('\nManual steps still needed:');
    for (const step of result.manualSteps) console.log(`  - ${step}`);
  }
  process.exitCode = result.typeMismatches.length ? 2 : 0;
} catch (err) {
  console.error(`\nTwenty setup failed: ${err.message}`);
  if (err.status === 401 || err.status === 403) {
    console.error('Check TWENTY_API_KEY, and that the key\'s role has the "Data model" permission (e.g. Admin).');
  } else if (err.status == null) {
    console.error('Is Twenty running? Try: docker compose ps twentycrm-server');
  }
  process.exitCode = 1;
}

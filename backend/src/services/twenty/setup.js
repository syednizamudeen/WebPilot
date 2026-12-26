// Phase 2: configures Twenty's data model for WebPilot through the metadata REST API.
// Safe to run many times: fields that already exist are skipped, never changed.
import { randomUUID } from 'node:crypto';
import { COMPANY_CUSTOM_FIELDS, PIPELINE_STAGES } from './fields.js';

const PAGE_LIMIT = 50;
const MAX_PAGES = 40;

export const OPPORTUNITY_STAGE_MANUAL_STEPS = [
  'In Twenty open Settings → Data model → Opportunities → Stage.',
  `Replace the options with, in this order: ${PIPELINE_STAGES.map((s) => s.label).join(', ')}.`,
  'Set "Discovered" as the default option, then Save.',
];

// Handles both response shapes Twenty uses for /rest/metadata/objects
// (legacy `{ data: { objects } }` and new `{ data: [...] }`).
export async function listObjects(request) {
  const objects = [];
  let startingAfter;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const res = await request('GET', '/rest/metadata/objects', {
      query: { limit: PAGE_LIMIT, starting_after: startingAfter },
    });
    const items = Array.isArray(res?.data) ? res.data : (res?.data?.objects ?? []);
    objects.push(...items);
    if (!res?.pageInfo?.hasNextPage || items.length === 0) break;
    startingAfter = res.pageInfo.endCursor ?? items[items.length - 1].id;
  }
  return objects;
}

const withOptionIds = (options) =>
  options.map((option, position) => ({ id: randomUUID(), ...option, position }));

function fieldBody(objectMetadataId, def) {
  const body = {
    objectMetadataId,
    name: def.name,
    label: def.label,
    type: def.type,
    description: def.description,
    icon: def.icon,
    isNullable: true,
  };
  if (def.options) body.options = withOptionIds(def.options);
  if (def.defaultValue !== undefined) body.defaultValue = def.defaultValue;
  return body;
}

function sameStages(options) {
  const active = (options ?? [])
    .filter((o) => o.isActive !== false)
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    .map((o) => o.value);
  return active.length === PIPELINE_STAGES.length && active.every((v, i) => v === PIPELINE_STAGES[i].value);
}

/**
 * @param {{ request: Function, log?: Function, configureOpportunityStages?: boolean }} opts
 * @returns {Promise<{ created: string[], skipped: string[], typeMismatches: string[], opportunityStages: string, manualSteps: string[] }>}
 */
export async function runTwentySetup({ request, log = () => {}, configureOpportunityStages = true }) {
  const result = { created: [], skipped: [], typeMismatches: [], opportunityStages: 'not-attempted', manualSteps: [] };

  const objects = await listObjects(request);
  const company = objects.find((o) => o.nameSingular === 'company');
  if (!company) throw new Error('Twenty has no "company" object — is this a fresh, fully set-up workspace?');
  const existing = new Map((company.fields ?? []).map((f) => [f.name, f]));

  for (const def of COMPANY_CUSTOM_FIELDS) {
    const found = existing.get(def.name);
    if (found) {
      if (found.type !== def.type) {
        result.typeMismatches.push(`${def.name} (exists as ${found.type}, expected ${def.type})`);
        log(`!  Company.${def.name} already exists with type ${found.type} (expected ${def.type}) — left unchanged`);
      } else {
        log(`=  Company.${def.name} already exists — skipped`);
      }
      result.skipped.push(def.name);
      continue;
    }
    await request('POST', '/rest/metadata/fields', { body: fieldBody(company.id, def) });
    result.created.push(def.name);
    log(`+  Company.${def.name} created (${def.type})`);
  }

  if (!configureOpportunityStages) {
    result.opportunityStages = 'skipped-by-flag';
    return result;
  }

  const opportunity = objects.find((o) => o.nameSingular === 'opportunity');
  const stage = opportunity?.fields?.find((f) => f.name === 'stage');
  if (!stage) {
    result.opportunityStages = 'manual';
    result.manualSteps.push(...OPPORTUNITY_STAGE_MANUAL_STEPS);
    log('!  Opportunity.stage field not found — configure the pipeline manually (see twenty/NOTES.md)');
    return result;
  }
  if (sameStages(stage.options)) {
    result.opportunityStages = 'already-configured';
    log('=  Opportunity stages already match the 13 WebPilot stages — skipped');
    return result;
  }

  // Reuse ids of options whose value already exists so Twenty keeps them.
  const existingIds = new Map((stage.options ?? []).map((o) => [o.value, o.id]));
  const options = PIPELINE_STAGES.map((s, position) => ({
    id: existingIds.get(s.value) ?? randomUUID(),
    value: s.value,
    label: s.label,
    color: s.color,
    position,
  }));
  try {
    await request('PATCH', `/rest/metadata/fields/${stage.id}`, {
      body: { options, defaultValue: `'${PIPELINE_STAGES[0].value}'` },
    });
    result.opportunityStages = 'updated';
    log('+  Opportunity stages replaced with the 13 WebPilot stages');
  } catch (err) {
    result.opportunityStages = 'manual';
    result.manualSteps.push(...OPPORTUNITY_STAGE_MANUAL_STEPS);
    log(`!  Twenty refused to change Opportunity stages (${err.message}). Do it by hand:`);
    for (const step of OPPORTUNITY_STAGE_MANUAL_STEPS) log(`     - ${step}`);
  }
  return result;
}

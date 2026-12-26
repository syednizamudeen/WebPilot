import { describe, expect, it, vi } from 'vitest';
import { runTwentySetup, listObjects } from '../../src/services/twenty/setup.js';
import { COMPANY_CUSTOM_FIELDS, PIPELINE_STAGES } from '../../src/services/twenty/fields.js';
import { TwentyError } from '../../src/services/twenty/http.js';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';
const STAGE_FIELD_ID = '22222222-2222-4222-8222-222222222222';

const standardStageOptions = ['NEW', 'SCREENING', 'MEETING', 'PROPOSAL', 'CUSTOMER'].map((value, position) => ({
  id: `00000000-0000-4000-8000-00000000000${position}`,
  value,
  label: value,
  color: 'gray',
  position,
}));

function objectsResponse({ companyFields = [], stageOptions = standardStageOptions, legacy = true } = {}) {
  const objects = [
    { id: COMPANY_ID, nameSingular: 'company', fields: [{ name: 'name', type: 'TEXT' }, { name: 'domainName', type: 'LINKS' }, ...companyFields] },
    { id: 'opp', nameSingular: 'opportunity', fields: [{ id: STAGE_FIELD_ID, name: 'stage', type: 'SELECT', options: stageOptions }] },
  ];
  return legacy ? { data: { objects }, pageInfo: { hasNextPage: false } } : { data: objects, pageInfo: { hasNextPage: false } };
}

// Fake `request(method, path, opts)`; returns canned metadata, records writes.
function fakeRequest(objectsRes, { failStagePatch = false } = {}) {
  const writes = [];
  const request = vi.fn(async (method, path, opts = {}) => {
    if (method === 'GET' && path === '/rest/metadata/objects') return objectsRes;
    writes.push({ method, path, body: opts.body });
    if (method === 'PATCH' && failStagePatch) throw new TwentyError('Twenty PATCH → 400: nope', { status: 400 });
    return { data: { createOneField: { id: 'x' } } };
  });
  return { request, writes };
}

describe('twenty setup script', () => {
  it('creates every custom Company field and configures the 13 opportunity stages', async () => {
    const { request, writes } = fakeRequest(objectsResponse());
    const result = await runTwentySetup({ request });

    const fieldWrites = writes.filter((w) => w.method === 'POST');
    expect(fieldWrites.map((w) => w.body.name)).toEqual(COMPANY_CUSTOM_FIELDS.map((f) => f.name));
    for (const w of fieldWrites) {
      expect(w.path).toBe('/rest/metadata/fields');
      expect(w.body.objectMetadataId).toBe(COMPANY_ID);
    }

    const status = fieldWrites.find((w) => w.body.name === 'webpilotStatus').body;
    expect(status.type).toBe('SELECT');
    expect(status.options.map((o) => o.value)).toEqual(PIPELINE_STAGES.map((s) => s.value));
    expect(status.options).toHaveLength(13);
    for (const [i, o] of status.options.entries()) {
      expect(o.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(o.position).toBe(i);
      expect(o.value).toMatch(/^[A-Z0-9]+(_[A-Z0-9]+)*$/); // Twenty requires UPPER_SNAKE_CASE
    }

    const stagePatch = writes.find((w) => w.method === 'PATCH');
    expect(stagePatch.path).toBe(`/rest/metadata/fields/${STAGE_FIELD_ID}`);
    expect(stagePatch.body.options.map((o) => o.value)).toEqual(PIPELINE_STAGES.map((s) => s.value));
    expect(stagePatch.body.defaultValue).toBe("'DISCOVERED'");

    expect(result.created).toHaveLength(COMPANY_CUSTOM_FIELDS.length);
    expect(result.opportunityStages).toBe('updated');
  });

  it('is idempotent: skips fields and stages that already exist', async () => {
    const companyFields = COMPANY_CUSTOM_FIELDS.map((f) => ({ name: f.name, type: f.type }));
    const stageOptions = PIPELINE_STAGES.map((s, position) => ({ id: `id-${position}`, value: s.value, position }));
    const { request, writes } = fakeRequest(objectsResponse({ companyFields, stageOptions, legacy: false }));

    const result = await runTwentySetup({ request });
    expect(writes).toHaveLength(0);
    expect(result.created).toEqual([]);
    expect(result.skipped).toHaveLength(COMPANY_CUSTOM_FIELDS.length);
    expect(result.opportunityStages).toBe('already-configured');
  });

  it('creates only the missing fields and reports type mismatches without changing them', async () => {
    const { request, writes } = fakeRequest(
      objectsResponse({ companyFields: [{ name: 'industry', type: 'SELECT' }, { name: 'auditScore', type: 'NUMBER' }] }),
    );
    const result = await runTwentySetup({ request, configureOpportunityStages: false });
    const created = writes.map((w) => w.body.name);
    expect(created).not.toContain('industry');
    expect(created).not.toContain('auditScore');
    expect(created).toHaveLength(COMPANY_CUSTOM_FIELDS.length - 2);
    expect(result.typeMismatches).toEqual(['industry (exists as SELECT, expected TEXT)']);
    expect(result.opportunityStages).toBe('skipped-by-flag');
  });

  it('falls back to manual UI steps when Twenty refuses the stage change', async () => {
    const { request } = fakeRequest(objectsResponse(), { failStagePatch: true });
    const log = vi.fn();
    const result = await runTwentySetup({ request, log });
    expect(result.opportunityStages).toBe('manual');
    expect(result.manualSteps.join(' ')).toContain('Settings → Data model → Opportunities');
  });

  it('follows metadata pagination', async () => {
    const pages = [
      { data: { objects: [{ id: 'a', nameSingular: 'person' }] }, pageInfo: { hasNextPage: true, endCursor: 'a' } },
      { data: { objects: [{ id: 'b', nameSingular: 'company' }] }, pageInfo: { hasNextPage: false } },
    ];
    const request = vi.fn(async () => pages.shift());
    const objects = await listObjects(request);
    expect(objects.map((o) => o.nameSingular)).toEqual(['person', 'company']);
    expect(request.mock.calls[1][2].query.starting_after).toBe('a');
  });
});

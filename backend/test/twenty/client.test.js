import { describe, expect, it, vi } from 'vitest';
import { fakeFetch, jsonResponse } from './helpers.js';

// Keep these unit tests independent of the local .env.
vi.mock('../../src/config/index.js', () => ({
  config: { TWENTY_API_URL: 'http://twenty.test', TWENTY_API_KEY: '' },
}));

const { createTwentyClient, twentyClient, TwentyError, toCompanyData, toPersonData, normalizeDomain } = await import(
  '../../src/services/twenty/client.js'
);

const API_KEY = 'test-key-not-a-secret';
const noSleep = vi.fn(async () => {});

function makeClient(responses, opts = {}) {
  const fake = fakeFetch(responses);
  const client = createTwentyClient({ apiUrl: 'http://twenty.test/', apiKey: API_KEY, fetchImpl: fake.fetchImpl, sleep: noSleep, ...opts });
  return { client, ...fake };
}

const business = {
  name: 'Kopi Corner Pte Ltd',
  domain: 'kopicorner.sg',
  websiteUrl: 'https://www.kopicorner.sg/home',
  industry: 'F&B',
  leadSource: 'Manual research',
  webpilotStatus: 'QUALIFIED',
  auditStatus: 'COMPLETED',
  auditScore: 62,
  proposalStatus: 'READY',
  proposalPackage: 'CARE_BASIC',
  lastContactedAt: new Date('2026-12-01T02:00:00Z'),
  doNotContact: false,
  webpilotBusinessId: 'b-123',
};

describe('twenty client — configuration', () => {
  it('default twentyClient is not configured without an API key', () => {
    expect(twentyClient.isConfigured).toBe(false);
  });

  it('refuses to call Twenty without an API key', async () => {
    const { client, calls } = makeClient([], { apiKey: '' });
    await expect(client.upsertCompany(business)).rejects.toThrow(/not configured/);
    expect(calls).toHaveLength(0);
  });

  it('sends the API key as a Bearer token and never puts it in the URL', async () => {
    const { client, calls } = makeClient([
      jsonResponse(200, { data: { companies: [] } }),
      jsonResponse(200, { data: { companies: [] } }),
      jsonResponse(201, { data: { createCompany: { id: 'c-1' } } }),
    ]);
    await client.upsertCompany(business);
    for (const call of calls) {
      expect(call.headers.Authorization).toBe(`Bearer ${API_KEY}`);
      expect(call.url.href).not.toContain(API_KEY);
    }
  });
});

describe('field mapping', () => {
  it('maps WebPilot company fields to Twenty fields', () => {
    const data = toCompanyData({ ...business, sourceUrl: 'https://directory.example/kopi', collectedAt: '2026-11-30' });
    expect(data).toEqual({
      name: 'Kopi Corner Pte Ltd',
      domainName: { primaryLinkUrl: 'kopicorner.sg', primaryLinkLabel: '' },
      websiteUrl: { primaryLinkUrl: 'https://www.kopicorner.sg/home', primaryLinkLabel: '' },
      leadSourceUrl: { primaryLinkUrl: 'https://directory.example/kopi', primaryLinkLabel: '' },
      industry: 'F&B',
      leadSource: 'Manual research',
      dataCollectedAt: '2026-11-30T00:00:00.000Z',
      webpilotStatus: 'QUALIFIED',
      auditStatus: 'COMPLETED',
      auditScore: 62,
      proposalStatus: 'READY',
      proposalPackage: 'CARE_BASIC',
      lastContactedAt: '2026-12-01T02:00:00.000Z',
      doNotContact: false,
      webpilotBusinessId: 'b-123',
    });
  });

  it('omits undefined fields so Twenty keeps its current values', () => {
    const data = toCompanyData({ name: 'X', webpilotBusinessId: 'b-1' });
    expect(data).toEqual({ name: 'X', webpilotBusinessId: 'b-1' });
  });

  it('derives the domain from the website URL when no domain is given', () => {
    expect(toCompanyData({ name: 'X', websiteUrl: 'HTTPS://WWW.Example.COM.sg/about?x=1', webpilotBusinessId: 'b' }).domainName)
      .toEqual({ primaryLinkUrl: 'example.com.sg', primaryLinkLabel: '' });
    expect(normalizeDomain('http://user@www.shop.sg:8080/path')).toBe('shop.sg');
  });

  it('rejects unknown pipeline stage values before calling Twenty', () => {
    expect(() => toCompanyData({ name: 'X', webpilotBusinessId: 'b', webpilotStatus: 'WON' })).toThrow(/webpilotStatus/);
    expect(() => toCompanyData({ name: 'X', webpilotBusinessId: 'b', auditStatus: 'DONE' })).toThrow(/auditStatus/);
  });

  it('maps a person (name split, lowercase email, Singapore phone default)', () => {
    expect(toPersonData({ companyId: 'c-1', name: 'Tan Ah Kow', email: ' Owner@KopiCorner.SG ', phone: '6123 4567' })).toEqual({
      companyId: 'c-1',
      name: { firstName: 'Tan', lastName: 'Ah Kow' },
      emails: { primaryEmail: 'owner@kopicorner.sg' },
      phones: { primaryPhoneNumber: '6123 4567', primaryPhoneCountryCode: 'SG', primaryPhoneCallingCode: '+65' },
    });
    expect(toPersonData({ companyId: 'c-1', phone: '+44 20 7946 0000' }).phones).toEqual({ primaryPhoneNumber: '+44 20 7946 0000' });
  });
});

describe('upsertCompany', () => {
  it('creates a company when no match exists', async () => {
    const { client, calls } = makeClient([
      jsonResponse(200, { data: { companies: [] }, totalCount: 0 }),
      jsonResponse(200, { data: { companies: [] }, totalCount: 0 }),
      jsonResponse(201, { data: { createCompany: { id: 'c-new' } } }),
    ]);
    await expect(client.upsertCompany(business)).resolves.toEqual({ id: 'c-new', created: true });

    expect(calls.map((c) => c.method)).toEqual(['GET', 'GET', 'POST']);
    expect(calls[0].url.pathname).toBe('/rest/companies');
    expect(calls[0].url.searchParams.get('filter')).toBe('webpilotBusinessId[eq]:"b-123"');
    expect(calls[1].url.searchParams.get('filter')).toBe('domainName.primaryLinkUrl[eq]:"kopicorner.sg"');
    expect(calls[2].url.pathname).toBe('/rest/companies');
    expect(calls[2].body.webpilotBusinessId).toBe('b-123');
    expect(calls[2].body.webpilotStatus).toBe('QUALIFIED');
  });

  it('updates by stored twentyCompanyId without searching', async () => {
    const { client, calls } = makeClient([jsonResponse(200, { data: { updateCompany: { id: 'c-9' } } })]);
    await expect(client.upsertCompany({ ...business, twentyCompanyId: 'c-9' })).resolves.toEqual({ id: 'c-9', created: false });
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe('PATCH');
    expect(calls[0].url.pathname).toBe('/rest/companies/c-9');
  });

  it('falls back to searching when the stored id was deleted in Twenty (404)', async () => {
    const { client, calls } = makeClient([
      jsonResponse(404, { statusCode: 404, messages: ['Record not found'], error: 'NOT_FOUND' }),
      jsonResponse(200, { data: { companies: [{ id: 'c-found', webpilotBusinessId: 'b-123' }] } }),
      jsonResponse(200, { data: { updateCompany: { id: 'c-found' } } }),
    ]);
    await expect(client.upsertCompany({ ...business, twentyCompanyId: 'c-gone' })).resolves.toEqual({ id: 'c-found', created: false });
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      'PATCH /rest/companies/c-gone',
      'GET /rest/companies',
      'PATCH /rest/companies/c-found',
    ]);
  });

  it('updates the company found by webpilotBusinessId', async () => {
    const { client, calls } = makeClient([
      jsonResponse(200, { data: { companies: [{ id: 'c-7', webpilotBusinessId: 'b-123' }] } }),
      jsonResponse(200, { data: { updateCompany: { id: 'c-7' } } }),
    ]);
    await expect(client.upsertCompany(business)).resolves.toEqual({ id: 'c-7', created: false });
    expect(calls[1].method).toBe('PATCH');
    expect(calls[1].body.auditScore).toBe(62);
  });

  it('claims a hand-made Twenty company with the same domain', async () => {
    const { client, calls } = makeClient([
      jsonResponse(200, { data: { companies: [] } }),
      jsonResponse(200, { data: { companies: [{ id: 'c-manual', webpilotBusinessId: '' }] } }),
      jsonResponse(200, { data: { updateCompany: { id: 'c-manual' } } }),
    ]);
    await expect(client.upsertCompany(business)).resolves.toEqual({ id: 'c-manual', created: false });
    expect(calls[2].url.pathname).toBe('/rest/companies/c-manual');
  });

  it('does not overwrite a domain match that belongs to another WebPilot business (409)', async () => {
    const { client, calls } = makeClient([
      jsonResponse(200, { data: { companies: [] } }),
      jsonResponse(200, { data: { companies: [{ id: 'c-other', webpilotBusinessId: 'b-999' }] } }),
    ]);
    const err = await client.upsertCompany(business).catch((e) => e);
    expect(err).toBeInstanceOf(TwentyError);
    expect(err.status).toBe(409);
    expect(calls).toHaveLength(2);
  });

  it('validates required input', async () => {
    const { client } = makeClient([]);
    await expect(client.upsertCompany({ webpilotBusinessId: 'b' })).rejects.toThrow(/name is required/);
    await expect(client.upsertCompany({ name: 'X' })).rejects.toThrow(/webpilotBusinessId is required/);
  });
});

describe('retries and errors', () => {
  it('retries on 429 (honouring Retry-After) and then succeeds', async () => {
    const sleep = vi.fn(async () => {});
    const { client, calls } = makeClient(
      [
        jsonResponse(429, { messages: ['Too many requests'] }, { 'Retry-After': '2' }),
        jsonResponse(200, { data: { updateCompany: { id: 'c-1' } } }),
      ],
      { sleep },
    );
    await expect(client.upsertCompany({ ...business, twentyCompanyId: 'c-1' })).resolves.toEqual({ id: 'c-1', created: false });
    expect(calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(2000);
  });

  it('retries on 5xx with exponential backoff, then gives up with TwentyError', async () => {
    const sleep = vi.fn(async () => {});
    const { client, calls } = makeClient(
      Array.from({ length: 4 }, () => jsonResponse(503, { message: 'Service Unavailable' })),
      { sleep, maxRetries: 3, retryBaseMs: 100 },
    );
    const err = await client.upsertCompany({ ...business, twentyCompanyId: 'c-1' }).catch((e) => e);
    expect(err).toBeInstanceOf(TwentyError);
    expect(err.status).toBe(503);
    expect(calls).toHaveLength(4);
    const waits = sleep.mock.calls.map(([ms]) => ms);
    expect(waits[0]).toBeGreaterThanOrEqual(100);
    expect(waits[1]).toBeGreaterThanOrEqual(200);
    expect(waits[2]).toBeGreaterThanOrEqual(400);
  });

  it('does not retry 4xx errors and exposes status + Twenty message', async () => {
    const { client, calls } = makeClient([
      jsonResponse(400, { statusCode: 400, messages: ['Invalid field webpilotStatus'], error: 'BAD_REQUEST' }),
    ]);
    const err = await client.upsertCompany({ ...business, twentyCompanyId: 'c-1' }).catch((e) => e);
    expect(err).toBeInstanceOf(TwentyError);
    expect(err.status).toBe(400);
    expect(err.message).toContain('Invalid field webpilotStatus');
    expect(err.message).not.toContain(API_KEY);
    expect(calls).toHaveLength(1);
  });

  it('treats 401/403 as non-retryable', async () => {
    const { client, calls } = makeClient([jsonResponse(403, { messages: ['Missing authentication token'] })]);
    const err = await client.upsertCompany({ ...business, twentyCompanyId: 'c-1' }).catch((e) => e);
    expect(err.status).toBe(403);
    expect(calls).toHaveLength(1);
  });

  it('retries network errors for idempotent calls only', async () => {
    const { client: getClient, calls: getCalls } = makeClient([
      new TypeError('fetch failed'),
      jsonResponse(200, { data: { companies: [] } }),
      jsonResponse(200, { data: { companies: [] } }),
      new TypeError('fetch failed'), // POST: must NOT be retried (could duplicate)
    ]);
    const err = await getClient.upsertCompany(business).catch((e) => e);
    expect(err).toBeInstanceOf(TwentyError);
    expect(err.status).toBeNull();
    expect(getCalls.map((c) => c.method)).toEqual(['GET', 'GET', 'GET', 'POST']);
  });

  it('times out slow requests', async () => {
    const hang = (url, init) =>
      new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    const client = createTwentyClient({ apiUrl: 'http://twenty.test', apiKey: API_KEY, fetchImpl: hang, timeoutMs: 20, maxRetries: 0 });
    await expect(client.upsertCompany({ ...business, twentyCompanyId: 'c-1' })).rejects.toThrow(/timed out after 20 ms/);
  });
});

describe('upsertPerson', () => {
  it('creates a person linked to the company', async () => {
    const { client, calls } = makeClient([
      jsonResponse(200, { data: { people: [] } }),
      jsonResponse(201, { data: { createPerson: { id: 'p-1' } } }),
    ]);
    await expect(client.upsertPerson({ companyId: 'c-1', name: 'Siti', email: 'siti@shop.sg' })).resolves.toEqual({ id: 'p-1', created: true });
    expect(calls[0].url.searchParams.get('filter')).toBe('emails.primaryEmail[eq]:"siti@shop.sg"');
    expect(calls[1].url.pathname).toBe('/rest/people');
    expect(calls[1].body).toEqual({
      companyId: 'c-1',
      name: { firstName: 'Siti', lastName: '' },
      emails: { primaryEmail: 'siti@shop.sg' },
    });
  });

  it('updates an existing person found by email', async () => {
    const { client, calls } = makeClient([
      jsonResponse(200, { data: { people: [{ id: 'p-5', companyId: 'c-1' }] } }),
      jsonResponse(200, { data: { updatePerson: { id: 'p-5' } } }),
    ]);
    await expect(client.upsertPerson({ companyId: 'c-1', email: 'siti@shop.sg' })).resolves.toEqual({ id: 'p-5', created: false });
    expect(calls[1].method).toBe('PATCH');
    expect(calls[1].url.pathname).toBe('/rest/people/p-5');
  });

  it('refuses to move a person who belongs to another company (409)', async () => {
    const { client } = makeClient([jsonResponse(200, { data: { people: [{ id: 'p-5', companyId: 'c-other' }] } })]);
    await expect(client.upsertPerson({ companyId: 'c-1', email: 'siti@shop.sg' })).rejects.toMatchObject({ status: 409 });
  });

  it('retries without the phone when Twenty rejects the phone number', async () => {
    const { client, calls } = makeClient([
      jsonResponse(400, { messages: ['Provided phone number is invalid 12'] }),
      jsonResponse(200, { data: { updatePerson: { id: 'p-2' } } }),
    ]);
    await expect(client.upsertPerson({ twentyPersonId: 'p-2', companyId: 'c-1', name: 'Siti', phone: '12' })).resolves.toEqual({
      id: 'p-2',
      created: false,
      phoneRejected: true,
    });
    expect(calls[0].body.phones).toBeDefined();
    expect(calls[1].body.phones).toBeUndefined();
  });

  it('requires companyId and some contact detail', async () => {
    const { client } = makeClient([]);
    await expect(client.upsertPerson({ name: 'X' })).rejects.toThrow(/companyId/);
    await expect(client.upsertPerson({ companyId: 'c-1' })).rejects.toThrow(/name, email or phone/);
  });
});

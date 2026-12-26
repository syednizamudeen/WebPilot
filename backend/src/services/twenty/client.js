// Twenty CRM client (docs/architecture.md §6.1). Creates or updates one Company
// (with WebPilot's custom summary fields) and one Person per business.
//
// De-duplication, in order:
//   1. the stored Twenty record id (twentyCompanyId / twentyPersonId)
//   2. Company: custom field webpilotBusinessId, then the built-in unique domainName
//      Person:  primary email
// A domain/email match that already belongs to a DIFFERENT WebPilot business or
// company is not overwritten: a TwentyError with status 409 is thrown for manual review.
import { config } from '../../config/index.js';
import { createTwentyHttp, TwentyError } from './http.js';
import { AUDIT_STATUSES, PIPELINE_STAGES, PROPOSAL_STATUSES } from './fields.js';

export { TwentyError };

const STAGE_VALUES = new Set(PIPELINE_STAGES.map((s) => s.value));
const AUDIT_VALUES = new Set(AUDIT_STATUSES.map((s) => s.value));
const PROPOSAL_VALUES = new Set(PROPOSAL_STATUSES.map((s) => s.value));

// Same rule Twenty applies to domainName: no scheme, no "www.", no path, lowercase.
export function normalizeDomain(value) {
  if (!value) return null;
  const host = String(value)
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .split(/[/?#\\]/)[0]
    .replace(/^.*@/, '')
    .replace(/:\d+$/, '')
    .replace(/^(www\.)+/, '')
    .replace(/\.+$/, '');
  return host || null;
}

function filterValue(value) {
  const str = String(value);
  if (/["\\]/.test(str)) throw new TwentyError(`Value cannot be used in a Twenty filter: ${str}`);
  return `"${str}"`;
}

function isoDate(value, field) {
  if (value === null) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError(`${field} is not a valid date`);
  return date.toISOString();
}

function selectValue(value, allowed, field) {
  if (value === null) return null;
  if (!allowed.has(value)) throw new TypeError(`${field} "${value}" is not one of: ${[...allowed].join(', ')}`);
  return value;
}

const link = (url) => ({ primaryLinkUrl: url, primaryLinkLabel: '' });

// WebPilot input → Twenty Company record body. `undefined` = leave unchanged in Twenty,
// `null` = clear (scalar fields only; null for domain/websiteUrl/sourceUrl is ignored).
export function toCompanyData(input) {
  const data = { name: input.name };
  const set = (key, value) => {
    if (value !== undefined) data[key] = value;
  };

  const domain = normalizeDomain(input.domain) ?? normalizeDomain(input.websiteUrl);
  if (domain) data.domainName = link(domain);
  if (input.websiteUrl) data.websiteUrl = link(input.websiteUrl);
  if (input.sourceUrl) data.leadSourceUrl = link(input.sourceUrl);

  set('industry', input.industry);
  set('leadSource', input.leadSource);
  if (input.collectedAt !== undefined) data.dataCollectedAt = isoDate(input.collectedAt, 'collectedAt');
  if (input.webpilotStatus !== undefined) data.webpilotStatus = selectValue(input.webpilotStatus, STAGE_VALUES, 'webpilotStatus');
  if (input.auditStatus !== undefined) data.auditStatus = selectValue(input.auditStatus, AUDIT_VALUES, 'auditStatus');
  if (input.auditScore !== undefined) data.auditScore = input.auditScore === null ? null : Number(input.auditScore);
  if (input.proposalStatus !== undefined) data.proposalStatus = selectValue(input.proposalStatus, PROPOSAL_VALUES, 'proposalStatus');
  set('proposalPackage', input.proposalPackage);
  if (input.lastContactedAt !== undefined) data.lastContactedAt = isoDate(input.lastContactedAt, 'lastContactedAt');
  if (input.nextFollowUpAt !== undefined) data.nextFollowUpAt = isoDate(input.nextFollowUpAt, 'nextFollowUpAt');
  set('customerStatus', input.customerStatus);
  if (input.doNotContact !== undefined && input.doNotContact !== null) data.doNotContact = Boolean(input.doNotContact);
  data.webpilotBusinessId = String(input.webpilotBusinessId);
  return data;
}

// WebPilot input → Twenty Person record body.
export function toPersonData(input) {
  const data = {};
  if (input.companyId) data.companyId = input.companyId;
  if (input.name) {
    const [firstName, ...rest] = String(input.name).trim().split(/\s+/);
    data.name = { firstName, lastName: rest.join(' ') };
  }
  if (input.email) data.emails = { primaryEmail: String(input.email).trim().toLowerCase() };
  if (input.phone) {
    const number = String(input.phone).trim();
    // Local numbers are assumed to be Singaporean; "+..." numbers carry their own country code.
    data.phones = number.startsWith('+')
      ? { primaryPhoneNumber: number }
      : { primaryPhoneNumber: number, primaryPhoneCountryCode: 'SG', primaryPhoneCallingCode: '+65' };
  }
  return data;
}

export function createTwentyClient({ apiUrl, apiKey, fetchImpl = globalThis.fetch, timeoutMs = 15000, ...httpOptions }) {
  const http = createTwentyHttp({ apiUrl, apiKey, fetchImpl, timeoutMs, ...httpOptions });

  async function findFirst(plural, filter) {
    const res = await http.request('GET', `/rest/${plural}`, { query: { filter, limit: 1 } });
    return res?.data?.[plural]?.[0] ?? null;
  }

  // PATCH by id; returns null when the record no longer exists (deleted in Twenty).
  async function updateIfExists(plural, id, data) {
    try {
      await http.request('PATCH', `/rest/${plural}/${encodeURIComponent(id)}`, { body: data });
      return { id };
    } catch (err) {
      if (err instanceof TwentyError && err.status === 404) return null;
      throw err;
    }
  }

  async function create(plural, singular, data) {
    const res = await http.request('POST', `/rest/${plural}`, { body: data });
    const record = res?.data?.[`create${singular}`];
    if (!record?.id) throw new TwentyError(`Twenty POST /rest/${plural} returned no record id`, { body: res });
    return { id: record.id };
  }

  async function upsertCompany(input) {
    if (!input?.name) throw new TypeError('upsertCompany: name is required');
    if (!input.webpilotBusinessId) throw new TypeError('upsertCompany: webpilotBusinessId is required');
    const data = toCompanyData(input);

    if (input.twentyCompanyId) {
      const updated = await updateIfExists('companies', input.twentyCompanyId, data);
      if (updated) return { ...updated, created: false };
    }

    let existing = await findFirst('companies', `webpilotBusinessId[eq]:${filterValue(data.webpilotBusinessId)}`);
    if (!existing && data.domainName) {
      existing = await findFirst('companies', `domainName.primaryLinkUrl[eq]:${filterValue(data.domainName.primaryLinkUrl)}`);
      if (existing?.webpilotBusinessId && existing.webpilotBusinessId !== data.webpilotBusinessId) {
        throw new TwentyError(
          `Twenty company ${existing.id} with domain ${data.domainName.primaryLinkUrl} is already linked to another WebPilot business; review manually`,
          { status: 409 },
        );
      }
    }
    if (existing) {
      await http.request('PATCH', `/rest/companies/${encodeURIComponent(existing.id)}`, { body: data });
      return { id: existing.id, created: false };
    }
    return { ...(await create('companies', 'Company', data)), created: true };
  }

  async function writePerson(input, data) {
    if (input.twentyPersonId) {
      const updated = await updateIfExists('people', input.twentyPersonId, data);
      if (updated) return { ...updated, created: false };
    }
    if (data.emails?.primaryEmail) {
      const existing = await findFirst('people', `emails.primaryEmail[eq]:${filterValue(data.emails.primaryEmail)}`);
      if (existing) {
        if (existing.companyId && data.companyId && existing.companyId !== data.companyId) {
          throw new TwentyError(
            `Twenty person ${existing.id} with this email belongs to another company; review manually`,
            { status: 409 },
          );
        }
        await http.request('PATCH', `/rest/people/${encodeURIComponent(existing.id)}`, { body: data });
        return { id: existing.id, created: false };
      }
    }
    return { ...(await create('people', 'Person', data)), created: true };
  }

  async function upsertPerson(input) {
    if (!input?.companyId) throw new TypeError('upsertPerson: companyId is required');
    if (!input.name && !input.email && !input.phone) throw new TypeError('upsertPerson: name, email or phone is required');
    const data = toPersonData(input);
    try {
      return await writePerson(input, data);
    } catch (err) {
      // A phone number Twenty cannot parse should not block the whole contact.
      if (err instanceof TwentyError && err.status === 400 && data.phones && /phone|calling code|country code/i.test(err.message)) {
        const { phones: _dropped, ...withoutPhone } = data;
        return { ...(await writePerson(input, withoutPhone)), phoneRejected: true };
      }
      throw err;
    }
  }

  return {
    isConfigured: http.isConfigured,
    upsertCompany,
    upsertPerson,
    request: http.request, // escape hatch for scripts (e.g. twenty-setup.js)
  };
}

export const twentyClient = createTwentyClient({
  apiUrl: config.TWENTY_API_URL,
  apiKey: config.TWENTY_API_KEY,
});

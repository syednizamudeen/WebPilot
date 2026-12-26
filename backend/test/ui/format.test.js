// Pure helpers used by the dashboard (backend/public/js/format.js).
import { describe, it, expect } from 'vitest';
import {
  formatMoney, scoreTone, widthClass, parseHash, matchRoute, detailMessages, statusInfo, formatConfidence, humanize, syncErrorText,
} from '../../public/js/format.js';

describe('dashboard format helpers', () => {
  it('formats SGD cents as S$', () => {
    expect(formatMoney(7900, 'SGD')).toBe('S$79.00');
    expect(formatMoney(1234567)).toBe('S$12,345.67');
    expect(formatMoney(null)).toBe('—');
    expect(formatMoney(500, 'USD')).toBe('USD 5.00');
  });

  it('maps scores to tones', () => {
    expect(scoreTone(95)).toBe('good');
    expect(scoreTone(60)).toBe('ok');
    expect(scoreTone(10)).toBe('poor');
    expect(scoreTone(null)).toBe('none');
  });

  it('maps proportions to width classes', () => {
    expect(widthClass(0, 10)).toBe('w0');
    expect(widthClass(10, 10)).toBe('w100');
    expect(widthClass(1, 1000)).toBe('w5');
  });

  it('parses hashes and matches routes', () => {
    const { path, query } = parseHash('#/businesses/abc?status=AUDITED&page=2');
    expect(path).toBe('/businesses/abc');
    expect(query.get('status')).toBe('AUDITED');
    expect(parseHash('').path).toBe('/overview');
    expect(matchRoute('/businesses/:id', '/businesses/abc')).toEqual({ id: 'abc' });
    expect(matchRoute('/businesses/:id', '/proposals/abc')).toBeNull();
    expect(matchRoute('/businesses/add', '/businesses/add')).toEqual({});
  });

  it('turns API error details into readable lines', () => {
    expect(detailMessages(['Recipient is suppressed'])).toEqual(['Recipient is suppressed']);
    expect(detailMessages([{ path: ['email'], message: 'Invalid email' }])).toEqual(['email: Invalid email']);
    expect(detailMessages(undefined)).toEqual([]);
  });

  it('has plain-language labels', () => {
    expect(statusInfo('PENDING_APPROVAL').label).toBe('Waiting for your approval');
    expect(statusInfo('SOMETHING_NEW').label).toBe('Something new');
    expect(formatConfidence(0.82)).toBe('82% sure');
    expect(humanize('business.sync_requested')).toBe('Business sync requested');
  });

  it('explains Twenty sync errors in plain language', () => {
    expect(syncErrorText('Twenty person 1a2b with this email belongs to another company; review manually')).toMatch(/already uses this business email/);
    expect(syncErrorText('Twenty company 1a2b with domain a.sg is already linked to another WebPilot business; review manually')).toMatch(/different WebPilot business/);
    expect(syncErrorText('Twenty GET /rest/companies failed: fetch failed')).toMatch(/could not reach Twenty/);
    expect(syncErrorText('Twenty GET /rest/companies → 401: Token invalid')).toMatch(/API key/);
    expect(syncErrorText('Something else')).toBe('Something else');
  });
});

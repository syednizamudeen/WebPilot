// Normalisation helpers shared by CSV import and the businesses API.
import { z } from 'zod';

export class NormaliseError extends Error {}

const emailSchema = z.email();

/** Trim; empty → null. */
export function clean(value, maxLength = 500) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > maxLength) throw new NormaliseError(`value longer than ${maxLength} characters`);
  return text;
}

/**
 * Normalise a website URL. Adds https:// when no scheme is given, lower-cases
 * the host, drops the fragment. Only http(s) is accepted.
 * @returns {{ websiteUrl: string, domain: string } | null}
 */
export function normaliseWebsite(raw, label = 'website_url') {
  let text = clean(raw, 2048);
  if (!text) return null;
  if (text.startsWith('//')) text = `https:${text}`;
  else if (!/^https?:\/\//i.test(text)) {
    // "mailto:", "javascript:", "ftp://" … are refused; "example.com:8080" is a host:port.
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) throw new NormaliseError(`${label} must be an http(s) URL`);
    text = `https://${text}`;
  }
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new NormaliseError(`${label} is not a valid URL`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new NormaliseError(`${label} must be an http(s) URL`);
  }
  if (url.username || url.password) throw new NormaliseError(`${label} must not contain credentials`);
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname.includes('.')) throw new NormaliseError(`${label} has no valid domain`);
  const path = url.pathname === '/' ? '' : url.pathname;
  const port = url.port ? `:${url.port}` : '';
  return {
    websiteUrl: `${url.protocol}//${hostname}${port}${path}${url.search}`,
    domain: hostname.replace(/^www\./, ''),
  };
}

/** Optional http(s) URL (e.g. source_url); returns the normalised URL or null. */
export function normaliseUrl(raw, label) {
  return normaliseWebsite(raw, label)?.websiteUrl ?? null;
}

export function normaliseEmail(raw, label = 'business_email') {
  const text = clean(raw, 320);
  if (!text) return null;
  const email = text.toLowerCase();
  if (!emailSchema.safeParse(email).success) throw new NormaliseError(`${label} is not a valid email address`);
  return email;
}

export function normaliseDate(raw, label = 'date_collected') {
  const text = clean(raw, 64);
  if (!text) return null;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw new NormaliseError(`${label} is not a valid date (use YYYY-MM-DD)`);
  return date;
}

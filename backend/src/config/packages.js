// Care-plan packages offered in proposals (Phase 6).
//
// IMPORTANT: these prices and allowances are UNVALIDATED HYPOTHESES taken from the
// project handover (§2). They are not tested market prices. Review and adjust them
// before quoting a real customer.
//
// Rules:
//  * Prices and scope come ONLY from this file. The AI may suggest a package code;
//    it never sets a price, allowance or contract term.
//  * Every allowance is capped. Nothing here is "unlimited".
//  * Amounts are in cents (SGD) to avoid floating-point rounding.

const COMMON_EXCLUSIONS = Object.freeze([
  'New features, new pages beyond the allowance, or a redesign (quoted separately)',
  'Writing new copy, photography or design assets',
  'Hosting, domain, email and third-party licence or plugin fees (paid by the client)',
  'Fixing problems caused by the hosting provider, third-party services or changes made by others',
  'E-commerce, booking or payment system development',
  'Legal, privacy (PDPA) or accessibility compliance certification of any kind',
  'Guaranteed search rankings, traffic, leads or sales',
]);

const EMERGENCY_WORK = Object.freeze({
  // Placeholder: set a real hourly rate before selling.
  hourlyRateCents: null,
  note: 'Urgent work outside the allowance is quoted and agreed in writing before it starts. Rate to be confirmed.',
});

export const PACKAGES = Object.freeze([
  Object.freeze({
    code: 'basic',
    name: 'Basic Care',
    monthlyPriceCents: 7900, // S$79 — unvalidated hypothesis
    currency: 'SGD',
    scope: Object.freeze({
      summary: 'Light monthly maintenance for a small brochure website.',
      pagesCovered: 5,
      contentChanges: Object.freeze({ perMonth: 1, maxMinutesEach: 30, rollsOver: false }),
      healthChecks: 'One automated website health check per month, with a short summary.',
      responseWindow: 'Reply within 3 business days (Mon–Fri, Singapore time).',
      backups: 'Monthly backup of site files and content where the hosting allows it; 3 most recent kept.',
      hostingResponsibility: 'Client keeps the hosting and domain accounts. We work with access the client provides.',
      includes: Object.freeze([
        'Monthly health check (performance, mobile, basic SEO, broken links)',
        '1 small content change per month (up to 30 minutes)',
        'Monthly backup where hosting allows',
      ]),
      exclusions: COMMON_EXCLUSIONS,
      emergencyWork: EMERGENCY_WORK,
      minimumTermMonths: 3,
    }),
  }),
  Object.freeze({
    code: 'business',
    name: 'Business Care',
    monthlyPriceCents: 14900, // S$149 — unvalidated hypothesis
    currency: 'SGD',
    scope: Object.freeze({
      summary: 'More frequent checks and a defined monthly support allowance for an active business website.',
      pagesCovered: 15,
      contentChanges: Object.freeze({ perMonth: 3, maxMinutesEach: 30, rollsOver: false }),
      healthChecks: 'Automated website health check every two weeks, with a monthly summary.',
      responseWindow: 'Reply within 2 business days (Mon–Fri, Singapore time).',
      backups: 'Weekly backup of site files and content where the hosting allows it; 4 most recent kept.',
      hostingResponsibility: 'Client keeps the hosting and domain accounts. We work with access the client provides.',
      includes: Object.freeze([
        'Fortnightly health check (performance, mobile, accessibility basics, SEO, broken links)',
        'Up to 3 small content changes per month (up to 30 minutes each)',
        'Weekly backup where hosting allows',
        'Plugin / CMS updates on the covered site, tested on the main pages',
      ]),
      exclusions: COMMON_EXCLUSIONS,
      emergencyWork: EMERGENCY_WORK,
      minimumTermMonths: 3,
    }),
  }),
  Object.freeze({
    code: 'growth',
    name: 'Growth Care',
    monthlyPriceCents: 24900, // S$249 — unvalidated hypothesis
    currency: 'SGD',
    scope: Object.freeze({
      summary: 'Broader monitoring and a larger, still capped, monthly improvement allowance.',
      pagesCovered: 30,
      contentChanges: Object.freeze({ perMonth: 6, maxMinutesEach: 45, rollsOver: false }),
      healthChecks: 'Automated website health check every week, with a monthly report and priorities.',
      responseWindow: 'Reply within 1 business day (Mon–Fri, Singapore time).',
      backups: 'Weekly backup of site files and content where the hosting allows it; 8 most recent kept.',
      hostingResponsibility: 'Client keeps the hosting and domain accounts. We work with access the client provides.',
      includes: Object.freeze([
        'Weekly health check (performance, mobile, accessibility basics, SEO, broken links)',
        'Up to 6 content or small improvement changes per month (up to 45 minutes each)',
        'Weekly backup where hosting allows',
        'Plugin / CMS updates on the covered site, tested on the main pages',
        'Monthly report with the next recommended improvements',
      ]),
      exclusions: COMMON_EXCLUSIONS,
      emergencyWork: EMERGENCY_WORK,
      minimumTermMonths: 3,
    }),
  }),
]);

export const PACKAGE_CODES = Object.freeze(PACKAGES.map((p) => p.code));

/** Package used when neither the operator nor the AI picked a valid one. */
export const DEFAULT_PACKAGE_CODE = 'business';

/** Returns the configured package for `code`, or undefined. */
export function getPackage(code) {
  return PACKAGES.find((p) => p.code === code);
}

export function isPackageCode(code) {
  return typeof code === 'string' && PACKAGE_CODES.includes(code);
}

/** "S$149.00" style display for a price in cents. */
export function formatPrice(cents, currency = 'SGD') {
  const symbol = currency === 'SGD' ? 'S$' : `${currency} `;
  return `${symbol}${(cents / 100).toFixed(2)}`;
}

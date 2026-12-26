// What WebPilot stores in Twenty CRM. Used by both the API client (field mapping)
// and scripts/twenty-setup.js (creates these fields). Only SUMMARY data lives in
// Twenty; detailed audit findings stay in WebPilot PostgreSQL.
//
// Twenty rules (v2.74): field names are camelCase; select option values must be
// UPPER_SNAKE_CASE; option colors must be one of Twenty's tag colors.

// The 13 sales stages from the handover (§6 Phase 2). Values match Prisma's LeadStatus.
export const PIPELINE_STAGES = Object.freeze([
  { value: 'DISCOVERED', label: 'Discovered', color: 'gray' },
  { value: 'NEEDS_REVIEW', label: 'Needs review', color: 'yellow' },
  { value: 'QUALIFIED', label: 'Qualified', color: 'sky' },
  { value: 'AUDIT_PENDING', label: 'Audit pending', color: 'orange' },
  { value: 'AUDITED', label: 'Audited', color: 'blue' },
  { value: 'PROPOSAL_READY', label: 'Proposal ready', color: 'purple' },
  { value: 'APPROVED_FOR_OUTREACH', label: 'Approved for outreach', color: 'turquoise' },
  { value: 'CONTACTED', label: 'Contacted', color: 'blue' },
  { value: 'INTERESTED', label: 'Interested', color: 'green' },
  { value: 'NEGOTIATING', label: 'Negotiating', color: 'pink' },
  { value: 'CUSTOMER', label: 'Customer', color: 'green' },
  { value: 'LOST', label: 'Lost', color: 'gray' },
  { value: 'DO_NOT_CONTACT', label: 'Do not contact', color: 'red' },
]);

// Values match Prisma's AuditStatus / ProposalStatus enums.
export const AUDIT_STATUSES = Object.freeze([
  { value: 'QUEUED', label: 'Queued', color: 'gray' },
  { value: 'RUNNING', label: 'Running', color: 'blue' },
  { value: 'COMPLETED', label: 'Completed', color: 'green' },
  { value: 'FAILED', label: 'Failed', color: 'red' },
]);

export const PROPOSAL_STATUSES = Object.freeze([
  { value: 'DRAFT', label: 'Draft', color: 'gray' },
  { value: 'READY', label: 'Ready', color: 'green' },
  { value: 'FAILED', label: 'Failed', color: 'red' },
  { value: 'ARCHIVED', label: 'Archived', color: 'gray' },
]);

// Custom fields created on Twenty's standard "Company" object.
// The built-in `domainName` field (Twenty stores just the bare domain) is used for the
// domain; `websiteUrl` keeps the full URL the audit runs against.
export const COMPANY_CUSTOM_FIELDS = Object.freeze([
  { name: 'websiteUrl', label: 'Website URL', type: 'LINKS', icon: 'IconWorldWww', description: 'Full website address that WebPilot audits.' },
  { name: 'industry', label: 'Industry', type: 'TEXT', icon: 'IconBuildingFactory2', description: 'Industry / category.' },
  { name: 'leadSource', label: 'Lead source', type: 'TEXT', icon: 'IconSourceCode', description: 'Where this lead came from (source name).' },
  { name: 'leadSourceUrl', label: 'Lead source URL', type: 'LINKS', icon: 'IconLink', description: 'Page the business details were collected from (provenance).' },
  { name: 'dataCollectedAt', label: 'Data collected on', type: 'DATE_TIME', icon: 'IconCalendarEvent', description: 'When the lead details were collected (provenance).' },
  { name: 'webpilotStatus', label: 'WebPilot stage', type: 'SELECT', icon: 'IconProgress', description: 'Sales pipeline stage, kept in sync by WebPilot.', options: PIPELINE_STAGES },
  { name: 'auditStatus', label: 'Audit status', type: 'SELECT', icon: 'IconReportSearch', description: 'Status of the latest website audit.', options: AUDIT_STATUSES },
  { name: 'auditScore', label: 'Audit score', type: 'NUMBER', icon: 'IconGauge', description: 'Overall score of the latest audit (0-100). Details live in WebPilot.' },
  { name: 'proposalStatus', label: 'Proposal status', type: 'SELECT', icon: 'IconFileText', description: 'Status of the latest proposal.', options: PROPOSAL_STATUSES },
  { name: 'proposalPackage', label: 'Proposal package', type: 'TEXT', icon: 'IconPackage', description: 'Package code of the latest proposal.' },
  { name: 'lastContactedAt', label: 'Last contacted', type: 'DATE_TIME', icon: 'IconMailForward', description: 'When outreach was last sent.' },
  { name: 'nextFollowUpAt', label: 'Next follow-up', type: 'DATE_TIME', icon: 'IconCalendarDue', description: 'When to follow up next.' },
  { name: 'customerStatus', label: 'Customer status', type: 'TEXT', icon: 'IconUserCheck', description: 'Customer / maintenance status (e.g. active, paused, cancelled).' },
  { name: 'doNotContact', label: 'Do not contact', type: 'BOOLEAN', icon: 'IconBan', description: 'Never send outreach to this business.', defaultValue: false },
  { name: 'webpilotBusinessId', label: 'WebPilot business ID', type: 'TEXT', icon: 'IconKey', description: 'Link to the WebPilot record. Do not edit.' },
]);

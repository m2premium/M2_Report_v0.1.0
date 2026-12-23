export interface TermsSection {
  readonly id: string;
  readonly order: number;
  readonly heading: string;
  readonly body: string;
}

export const DEFAULT_TERMS_VERSION_CODE = 'M2-TC-2026-V1';
export const DEFAULT_PRIVACY_POLICY_VERSION = 'M2-PRIV-2026-V1';
export const DEFAULT_LOCATION_POLICY_VERSION = 'M2-LOC-2026-V1';

export const DEFAULT_TERMS_TITLE =
  'M2 Report Terms & Conditions, Privacy & Location Policy';

export const DEFAULT_TERMS_SUMMARY =
  'Governing operational terms for M2 Report subscriptions, the 25-calendar-day grace period, tenant responsibilities, privacy, audit logging, and separate GPS location consent.';

export const DEFAULT_TERMS_SECTIONS: readonly TermsSection[] = [
  {
    id: 'service-description',
    order: 1,
    heading: '1. M2 Report Service Description',
    body: 'M2 Report is a multi-tenant reporting, validation, field data collection, analysis, attendance, and submission workflow platform. Organizations operate inside isolated workspaces managed by an assigned Team Admin and authorized Organization Users, overseen by platform governance controls.',
  },
  {
    id: 'subscription-plans',
    order: 2,
    heading: '2. Subscription Plans, Duration, User Limits, and Pricing',
    body: 'M2 Report offers three official subscription tiers with fixed permitted durations: M2 Starter (1 Month: 25 Organization Users; 2 Months: 50 Organization Users), M2 Professional (3 Months: 100 Organization Users; 6 Months: 200 Organization Users), and M2 VIP (9 Months: 300 Organization Users; 12 Months: 500 Organization Users). The Team Admin account does not count toward the Organization User limit. Pricing and currency (NGN or USD) are configured by the Super Admin. When a subscription is approved or assigned, its approved user limit is snapshotted so later changes to default plan limits do not silently alter existing subscriptions.',
  },
  {
    id: 'grace-period',
    order: 3,
    heading: '3. Automatic 25-Day Free Grace Period',
    body: 'Every official subscription includes an automatic 25-calendar-day free grace period calculated in UTC immediately after the paid expiration date (for example, if a paid subscription expires on 1 January, the grace period runs from 2 January through 26 January). No payment charge or renewal transaction is created during the grace period, and the grace period does not extend the paid duration. Team Admin retains normal authorized administrative access during the grace period while seeing remaining grace days. Full Team Admin administrative restrictions take effect only after the grace period ends.',
  },
  {
    id: 'organization-responsibilities',
    order: 4,
    heading: '4. Organization Responsibilities',
    body: 'Each Organization is responsible for ensuring its personnel use M2 Report lawfully, keeping contact and billing details accurate, managing internal authorization policies, and obtaining any organization-specific notices or approvals required by applicable local law or organizational policy. [CONFIGURABLE: Organization-specific compliance statement or registration details.]',
  },
  {
    id: 'team-admin-responsibilities',
    order: 5,
    heading: '5. Team Admin Responsibilities',
    body: 'The Team Admin is responsible for managing Organization User accounts, assigning accurate roles and permissions, reviewing incoming validation, collection, and report submissions, safeguarding Organization UID and password credentials, and initiating verified subscription renewals before the grace period ends. Team Admin accounts remain exclusively responsible for uploading accepted organization reports to the central server.',
  },
  {
    id: 'organization-user-responsibilities',
    order: 6,
    heading: '6. Organization User Responsibilities',
    body: 'Organization Users must use their assigned credentials solely for authorized work within their Organization workspace, submit accurate data and reports, protect confidential information they view or upload, and immediately report suspected credential exposure to their Team Admin.',
  },
  {
    id: 'data-ownership',
    order: 7,
    heading: '7. Data Ownership and Confidentiality',
    body: 'Each Organization retains ownership of the records, reports, field submissions, and uploaded files created within its isolated tenant workspace. M2 Report enforces tenant isolation so one Organization cannot access another Organization’s data. Authorized personnel must treat platform records as confidential and access only data permitted for their assigned role.',
  },
  {
    id: 'data-privacy',
    order: 8,
    heading: '8. Data Privacy and Permitted Processing',
    body: 'Personal and operational data entered into M2 Report (such as user identifiers, contact details, role assignments, submissions, attendance records, and audit events) is processed solely to provide, secure, operate, and support the platform’s requested modules. Any jurisdiction-specific privacy notices, regulatory obligations, or data protection officer designations must be maintained by the platform operator or Organization. [CONFIGURABLE: Applicable privacy law and data controller contact details.]',
  },
  {
    id: 'gps-location-purposes',
    order: 9,
    heading: '9. GPS and Location Tracking Purposes',
    body: 'Location data may be collected only when a user actively uses features that genuinely require geographic verification, specifically the Attendance & GPS module (to confirm clock-in/clock-out presence within an assigned Local Government Area) and the Geo-Biometric Verification module. Location data consists of geographic coordinates, accuracy metadata, and capture timestamps.',
  },
  {
    id: 'attendance-verification',
    order: 10,
    heading: '10. Attendance and Location Verification',
    body: 'When enabled by the Organization, Attendance & GPS verifies clock-in and clock-out events against the Organization’s configured Work LGA. Location captures are recorded as single-event checks tied to the specific attendance or verification action. Continuous background location tracking is not performed unless a separately documented, necessary, and explicitly authorized feature requires it.',
  },
  {
    id: 'device-permissions-consent',
    order: 11,
    heading: '11. Device Permissions and Separate Location Consent',
    body: 'Accepting these Terms & Conditions does NOT automatically grant device GPS permission. M2 Report does not request GPS access merely because a Team Admin or user signs in. Device location permission is requested only when a user explicitly initiates a location-dependent action after reviewing its stated purpose and giving separate consent. If device permission is denied or withdrawn, only location-dependent verification actions become unavailable while non-location modules continue operating normally.',
  },
  {
    id: 'authentication-security',
    order: 12,
    heading: '12. Authentication and Account Security',
    body: 'Users must authenticate using authorized credentials (such as Organization UID, assigned emergency UID, or authorized email and password). Passwords are stored as secure cryptographic hashes and are never recorded in plain text inside consent, audit, or submission logs. Sessions expire and can be revoked by security policies. Users must not share credentials or attempt to bypass authentication or role controls.',
  },
  {
    id: 'audit-logs',
    order: 13,
    heading: '13. Audit Logs and System Monitoring',
    body: 'M2 Report records security, authentication, subscription lifecycle, submission workflow, permission changes, and Terms acceptance events in tamper-evident audit logs using trusted server timestamps. Audit records are used for operational accountability, troubleshooting, and security oversight and are accessible only to authorized roles within appropriate tenant boundaries.',
  },
  {
    id: 'storage-backup-recovery',
    order: 14,
    heading: '14. Data Storage, Backup, and Recovery',
    body: 'Organization records, submissions, audit histories, and subscription transactions are persisted in the platform database. Expired subscriptions do not trigger deletion of user accounts, uploaded files, historical submissions, or audit records. Retention durations and recovery schedules follow platform configuration and Organization policy. [CONFIGURABLE: Backup schedule and data retention period.]',
  },
  {
    id: 'file-uploads-submissions',
    order: 15,
    heading: '15. File Uploads and Submissions',
    body: 'All Organization User validation, collection, and report submissions are delivered exclusively to their Organization’s Team Admin inbox and remain preserved until processed. Team Admin may accept, reject, edit (with versioning), download, or explicitly upload accepted reports to the central server. Users must upload only authorized, lawful files relevant to their assigned duties.',
  },
  {
    id: 'acceptable-use',
    order: 16,
    heading: '16. Acceptable Use and Prohibited Activities',
    body: 'Users must not attempt unauthorized cross-tenant access, interfere with platform security or availability, circumvent subscription or permission controls, inject malicious code, falsify attendance or field records, or misuse personal or location data obtained through the platform.',
  },
  {
    id: 'renewal-restricted-access',
    order: 17,
    heading: '17. Subscription Renewal and Restricted Access',
    body: 'If a paid subscription expires and the 25-calendar-day grace period concludes without verified payment renewal, Team Admin administrative mutations (such as creating or editing users, changing permissions, modifying organization settings, and approving/editing/uploading submissions) are restricted server-side. Team Admin retains login access, Billing & Subscription, payment history, renewal actions, organization info, and a read-only incoming submission inbox. Organization Users continue logging in, using permitted modules, and submitting work to Team Admin without interruption. Full Team Admin access is automatically restored after verified payment approval.',
  },
  {
    id: 'suspension-termination',
    order: 18,
    heading: '18. Suspension and Termination',
    body: 'Super Admin may suspend an Organization or subscription for verified policy violations, security risks, or unresolved billing issues, with reasons recorded in the audit trail. Subscription expiration alone does not suspend Organization User accounts or delete Organization records. Termination or archival processes preserve required audit and payment histories according to configured retention policies.',
  },
  {
    id: 'privacy-rights-contacts',
    order: 19,
    heading: '19. Privacy Rights, Consent Withdrawal, and Support Contacts',
    body: 'Users may manage or withdraw device location permissions at any time through their browser/device settings or inside the relevant feature consent controls, and may request review or correction of profile data through their Team Admin. Location records are retained according to Organization policy and accessed only by authorized Organization Admins and Platform Super Admins where required for governance. For legal, privacy, or billing inquiries, contact the configured platform operator or Organization administrator. [CONFIGURABLE: Support Email, Privacy Officer Contact, Legal Mailing Address, and Jurisdiction.]',
  },
];

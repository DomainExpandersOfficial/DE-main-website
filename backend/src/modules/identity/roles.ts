export const ROLE_DEFINITIONS = [
  { key: 'owner', description: 'Manages roles, invitations, account suspension, and final approvals.' },
  { key: 'admin', description: 'Publishes and restores CMS revisions and manages site settings.' },
  { key: 'editor', description: 'Creates and edits CMS drafts and uploads media; cannot publish.' },
  { key: 'sales', description: 'Handles assigned leads, meetings, notes, and conversions.' },
  { key: 'marketing', description: 'Manages marketing campaigns and subscriptions.' },
  { key: 'developer', description: 'Updates assigned client projects and internal delivery tasks.' },
  { key: 'hr', description: 'Manages job openings, applications, and private resumes.' },
  { key: 'finance', description: 'Approves quotes and invoices; reconciles payments and refunds.' },
  { key: 'client', description: 'Reads, approves, and downloads authorized organization records only.' },
] as const;

export type RoleKey = (typeof ROLE_DEFINITIONS)[number]['key'];

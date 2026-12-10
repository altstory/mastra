import { t as studioT } from '@/lib/i18n';

/** The words for each decision and its outcome, for products that name them differently. */
export interface ToolApprovalLabels {
  pending: string;
  approve: string;
  decline: string;
  approved: string;
  declined: string;
}

export const defaultToolApprovalLabels: ToolApprovalLabels = {
  get pending() {
    return studioT('Approval required');
  },
  get approve() {
    return studioT('Approve');
  },
  get decline() {
    return studioT('Decline');
  },
  get approved() {
    return studioT('Approved');
  },
  get declined() {
    return studioT('Declined');
  },
};

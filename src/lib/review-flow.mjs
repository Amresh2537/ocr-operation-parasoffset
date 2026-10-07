import { rowIssues } from './review-issues.mjs';

// These confirmations belong to the fresh ERP save challenge, not source matching.
export const sourceReviewIssue = problem => problem.code !== 'qty_over_pending' && !problem.code.startsWith('erp_warning_');

export function reviewSourceProblems(original, current, context = {}) {
  return [...new Map([...rowIssues(original), ...rowIssues(current, context)].map(problem => [problem.code, problem])).values()];
}

export function sourceReviewInputs(row, card, remark, original = row) {
  return reviewSourceProblems(original, row, { card }).filter(sourceReviewIssue).map(problem => ({
    code: problem.code, remark, confirmed: true,
    ...(problem.code === 'job_no_missing' ? { action: Number(row.jobNumber) > 0 ? 'enter_job_no' : 'confirm_by_name' } : {}),
  }));
}

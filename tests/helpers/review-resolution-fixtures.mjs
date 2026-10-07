import { rowIssues, stampResolutions, warningIssues } from '../../src/lib/review-issues.mjs';
import { applyProductionPolicy } from '../../src/lib/production-policy.mjs';
export function mockResolutionInputs(problems) {
  return problems.map(problem => ({ code: problem.code, confirmed: true, remark: 'Mock reviewer checked original source carefully', action: 'enter_job_no', override: true }));
}
export function approveMockEvidence(row, { warnings = [], card } = {}) {
  const canonical = applyProductionPolicy({ ...row, shiftConfirmedByReviewer: true });
  const problems = rowIssues(canonical, { card, warnings });
  Object.assign(row, canonical, { issueResolutions: stampResolutions(problems, mockResolutionInputs(problems), canonical, { id: 'mock-reviewer', name: 'Mock reviewer' }) });
}
export const mockWarnings = warningIssues;

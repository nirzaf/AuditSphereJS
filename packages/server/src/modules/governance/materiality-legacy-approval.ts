// Serialize the exact current scoped approval inside its command transaction.
// Validate all numeric tokens first. A mismatch must abort the command, not round money.
export function legacyMaterialityApprovalJson(assessmentId: string, approvedByUserId: string, receipt: {
  assessmentId: string; approvedByUserId: string | null; state: string;
  planningMateriality: string; tolerableError: string; sadThreshold: string;
}): string | null {
  const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const decimal = /^(?:0|[1-9][0-9]{0,21})\.[0-9]{6}$/;
  const { planningMateriality, tolerableError, sadThreshold } = receipt;
  if (!guid.test(assessmentId) || !guid.test(approvedByUserId) ||
      receipt.assessmentId !== assessmentId || receipt.approvedByUserId !== approvedByUserId ||
      receipt.state !== 'APPROVED' || ![planningMateriality, tolerableError, sadThreshold].every(value => decimal.test(value)))
    return null;
  return '{"value":{"assessmentId":' + JSON.stringify(assessmentId) +
    ',"overallMateriality":' + planningMateriality + ',"performanceMateriality":' + tolerableError +
    ',"clearlyTrivialThreshold":' + sadThreshold + ',"status":"APPROVED"}}';
}

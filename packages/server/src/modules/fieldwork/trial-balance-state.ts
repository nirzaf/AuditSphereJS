/** CURRENT §5 permits TB ingestion in planning before a final TB is required to start fieldwork. */
export function canEditTrialBalance(state: string) {
  return state === 'PORTAL_ACTIVE_PLANNING' || state === 'FIELDWORK_EXECUTION';
}

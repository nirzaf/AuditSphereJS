// Parts of the application an operator can switch off on the server. They are on unless the value is exactly `false`
// (docs/parity D-P86). `.env.example` describes them.
const on = (name: string) => process.env[name] !== 'false';

/** Tasks, task templates, reminder rules, the time tracker and statutory milestones. */
export const workflowExperience = () => on('WORKFLOW_EXPERIENCE_ENABLED');
/** Reminders about a task that somebody asked for and reviewed. */
export const taskReminders = () => workflowExperience() && on('NATIVE_LOCAL_TASK_REMINDERS_ENABLED');
/** A client contact answers a document request with a PDF in the portal. */
export const portalPdfUploads = () => on('NATIVE_PBC_PDF_STAGING_ENABLED');
/** A client contact passes a text request on to a colleague. */
export const requestDelegation = () => on('NATIVE_PBC_TEXT_DELEGATION_ENABLED');

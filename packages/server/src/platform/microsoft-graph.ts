export const MICROSOFT_GRAPH = Symbol('MICROSOFT_GRAPH');
/** The HTTP transport Microsoft Graph calls leave through. */
export type MicrosoftGraph = { fetch: typeof fetch };
export const microsoftGraph: MicrosoftGraph = { get fetch() { return fetch; } };

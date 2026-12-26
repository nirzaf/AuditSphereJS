import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import { DATABASE, type Database } from '../../platform/data.module.js';
import { selectedSiteConfig, sharePointSiteUrl } from '../../platform/selected-site-config.js';
import { uuidv7 } from '../../platform/uuid.js';
import { SelectedSiteBlocked, SelectedSiteThrottled, probeBoundary } from './selected-site-probe.js';
import { SELECTED_SITE_PROOF, TenantRefusal, addEvent, currentAdministrator, currentConsentAttemptId, denied, lockActor, tenantOptions,
  type TenantActor } from './tenant-administration.js';

/**
 * The second SharePoint archive has its own setup record and its own checks (D-P119). They use the consented connection of
 * the daily library but never change it, so an active daily library and a checked archive library stand side by side.
 */
type Tx = Prisma.TransactionClient;
type Client = Tx | Database;
type Library = { id: string; tenantId: string; driveId: string };
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const STARTED = 'archive-check-in-progress';
/** A started check without a result after this time was interrupted. */
const UNFINISHED_MS = 5 * 60 * 1000;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const CONNECTED = ['CONSENT_REQUIRED', 'VALIDATING', 'VERIFIED', 'ACTIVE'];

const APPLICATION = 'Microsoft did not accept the application of AuditSphere. Its ID and secret must be right, and Sites.Selected must be its only permission.';
const CONTROL_SITE = 'The unrelated site that Microsoft must refuse is not set up. The operator sets M365_SELECTED_SITE_NEGATIVE_CONTROL_URL to another site on the same SharePoint address.';
const REASONS: Record<string, string> = {
  [STARTED]: 'The check has not finished. Refresh the page, or start the check again after a few minutes.',
  'selected-resource-throttled': 'Microsoft limited the check for a moment. Try again later.',
  'selected-resource-credential-mismatch': APPLICATION, 'selected-resource-token-rejected': APPLICATION,
  'selected-resource-token-missing': APPLICATION, 'selected-resource-token-invalid': APPLICATION,
  'selected-resource-graph-unavailable': 'Microsoft could not be reached. Try again.',
  'selected-resource-graph-rejected': 'Microsoft refused to show this location. Give the application of AuditSphere access to the site, and compare the IDs.',
  'selected-resource-graph-invalid': 'Microsoft gave an answer that AuditSphere does not understand. Try again.',
  'selected-resource-site-mismatch': 'The site address and the site ID do not belong together.',
  'selected-resource-drive-mismatch': 'The library ID is not a library of this site.',
  'selected-resource-root-mismatch': 'The folder ID is not a folder of this library.',
  'selected-resource-negative-control-invalid': CONTROL_SITE,
  'selected-resource-negative-control-not-denied': 'The application can open a site that it must not see. Its access to SharePoint is too wide.',
  'archive-library-in-daily-use': 'This library is used for daily work now. Enter another one.',
};
const reason = (code: string) => REASONS[code] ?? 'The check did not pass. Start it again.';

/** The settings of the server that name a library for daily files (platform/repository.ts). */
const WORKING_DRIVES = ['SHAREPOINT_DRIVE_ID', 'ONEDRIVE_DRIVE_ID', 'M365_PRACTICE_DRIVE_ID', 'M365_TEMPLATE_ASSETS_DRIVE_ID'];

/** A library that holds daily files, or is being set up for them, never becomes the archive. */
async function usedForDailyWork(client: Client, firmId: string, driveId: string): Promise<boolean> {
  if (WORKING_DRIVES.some(name => process.env[name] === driveId)) return true;
  const where = { firmId, driveId }, select = { id: true };
  if (await client.m365FirmWorkspaceConfiguration.findFirst({ where, select }) || await client.clientWorkspace.findFirst({ where, select })
    || await client.m365RepositoryBinding.findFirst({ where, select })) return true;
  return !!await client.m365SetupDraft.findFirst({ where, select }) && !await client.m365SecondaryArchiveResource.findFirst({ where, select });
}

export const currentArchiveLibrary = (client: Client, firmId: string) =>
  client.m365ArchiveLibrary.findFirst({ where: { firmId }, orderBy: { revision: 'desc' } });

/** The consented connection of this tenant. With a transaction it is held still until the end, also for the API's own login. */
async function connectionOf(client: Client, firmId: string, tenantId: string, held?: Tx) {
  const find = () => client.m365SetupDraft.findFirst({ where: { firmId, expectedTenantId: tenantId, connectionRevisionId: { not: null } },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], select: { id: true, connectionRevisionId: true } });
  const draft = await find();
  if (!draft?.connectionRevisionId) return null;
  const id = draft.connectionRevisionId;
  if (held) {
    const [lock] = await held.$queryRaw<{ held: boolean }[]>`SELECT public.lock_m365_setup(${firmId}::uuid, ${draft.id}::uuid, ${id}::uuid) AS held`;
    const now = await find();
    if (!lock?.held || now?.id !== draft.id || now.connectionRevisionId !== id) return null;
  }
  const connection = await client.m365ConnectionRevision.findFirst({ where: { firmId, id, tenantId, consentState: 'VERIFIED', state: { in: CONNECTED } },
    select: { runtimeCredentialReference: true } });
  const consentAttemptId = await currentConsentAttemptId(client, firmId, tenantId, id);
  return connection && consentAttemptId ? { id, draftId: draft.id, consentAttemptId, credentialReference: connection.runtimeCredentialReference } : null;
}

/**
 * The newest check, if it passed in the last 24 hours with the present connection and consent; the same limits as for the
 * daily library. PostgreSQL compares the times, which keeps their full precision.
 */
async function passedCheck(client: Client, firmId: string, library: Library, now: Date, held?: Tx): Promise<string | null> {
  const connection = await connectionOf(client, firmId, library.tenantId, held);
  if (!connection) return null;
  const rows = await client.$queryRaw<{ id: string }[]>`
    WITH latest AS (
      SELECT * FROM "M365ArchiveLibraryCheck" WHERE "firmId" = ${firmId}::uuid AND "libraryId" = ${library.id}::uuid
      ORDER BY "observedAt" DESC, id DESC LIMIT 1
    )
    SELECT v.id FROM latest v
    JOIN "M365TenantConsentAttempt" c ON c.id = v."consentAttemptId" AND c."firmId" = v."firmId" AND c."consentVerifiedAt" <= v."observedAt"
    WHERE v.state = 'VERIFIED' AND v."connectionRevisionId" = ${connection.id}::uuid AND v."consentAttemptId" = ${connection.consentAttemptId}::uuid
      AND v."observedAt" BETWEEN ${new Date(now.getTime() - MAX_AGE_MS)} AND ${now}
      AND EXISTS (SELECT 1 FROM "M365IntegrationVerificationEvidence" t
        WHERE t."firmId" = v."firmId" AND t."setupDraftId" = c."setupDraftId" AND t."connectionRevisionId" = v."connectionRevisionId"
          AND t."resourceKind" = 'TENANT' AND t."resourceId" = c."expectedTenantId"::text AND t.operation = 'CONSENT' AND t.result = 'PASS'
          AND t."observedAt" = c."consentVerifiedAt" AND t."identityReference" = c."consentingObjectId"::text)`;
  return rows[0]?.id ?? null;
}

/** For an archive that was activated from this record: is it still the entered location, with a check that counts? */
export async function archiveLibraryUsable(tx: Tx, firmId: string, libraryId: string): Promise<boolean> {
  const library = await currentArchiveLibrary(tx, firmId);
  return library?.id === libraryId && !await usedForDailyWork(tx, firmId, library.driveId) && !!await passedCheck(tx, firmId, library, new Date(), tx);
}

export type ArchiveLocation = { expectedRevision: bigint; siteUrl: string; siteId: string; driveId: string; rootFolderId: string };

@Injectable()
export class ArchiveLibraryService {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  async view(actor: TenantActor, env: NodeJS.ProcessEnv = process.env) {
    await this.administrator(actor);
    const { firmId } = actor, tenantId = tenantOptions(env).tenantId, now = new Date();
    const library = await currentArchiveLibrary(this.database, firmId);
    const check = library && await this.database.m365ArchiveLibraryCheck.findFirst({ where: { firmId, libraryId: library.id },
      orderBy: [{ observedAt: 'desc' }, { id: 'desc' }], include: { observedBy: { select: { displayName: true } } } });
    const savedBy = library && await this.database.user.findUnique({ where: { id: library.savedByUserId }, select: { displayName: true } });
    const daily = !!library && await usedForDailyWork(this.database, firmId, library.driveId);
    const passed = !!library && !daily && !!await passedCheck(this.database, firmId, library, now);
    const running = check?.state === 'STARTED' && now.getTime() - check.observedAt.getTime() < UNFINISHED_MS;
    await this.administrator(actor);
    return {
      connected: !!tenantId && !!await connectionOf(this.database, firmId, tenantId), checkConfigured: this.config(env) !== null,
      library: library ? {
        id: library.id, revision: library.revision.toString(), siteUrl: library.siteUrl, siteId: library.siteId, driveId: library.driveId,
        rootFolderId: library.rootFolderId, savedAt: library.savedAt.toISOString(), savedBy: savedBy?.displayName ?? 'Administrator',
      } : null,
      check: check ? {
        state: passed ? 'PASSED' : running ? 'RUNNING' : 'NOT_PASSED', at: check.observedAt.toISOString(), by: check.observedBy.displayName ?? 'Administrator',
        message: passed ? null : daily ? reason('archive-library-in-daily-use')
          : check.state === 'VERIFIED' ? 'The check passed, but it is older than a day or the connection to Microsoft changed. Check the library again.' : reason(check.diagnosticCode),
      } : null,
    };
  }

  /** Saves a location; a change is a new revision that has to be checked. Only the setup login may write it. */
  async save(actor: TenantActor, input: ArchiveLocation, env: NodeJS.ProcessEnv = process.env): Promise<string> {
    await this.administrator(actor);
    const { firmId } = actor, tenantId = tenantOptions(env).tenantId;
    const place = { siteUrl: input.siteUrl.trim(), siteId: input.siteId.trim(), driveId: input.driveId.trim(), rootFolderId: input.rootFolderId.trim() };
    if (!tenantId) throw new TenantRefusal('m365.setup.invalid', 'The tenant of the firm is not set up on the server yet.');
    if (!sharePointSiteUrl(place.siteUrl) || [place.siteId, place.driveId, place.rootFolderId].some(value => !value || value.length > 500 || CONTROL.test(value)))
      throw new TenantRefusal('m365.setup.invalid', 'Enter the exact HTTPS address of the SharePoint site, the site ID, the library ID and the folder ID.');
    return this.database.$transaction(async tx => {
      await lockActor(tx, actor);
      const current = await currentArchiveLibrary(tx, firmId);
      if ((current?.revision ?? 0n) !== input.expectedRevision) throw new TenantRefusal('revision.stale', 'Somebody else changed the archive library. Refresh and look at it again.');
      if (await usedForDailyWork(tx, firmId, place.driveId)) throw new TenantRefusal('gate.blocked', reason('archive-library-in-daily-use'));
      if (current && current.tenantId === tenantId && (Object.keys(place) as (keyof typeof place)[]).every(key => current[key] === place[key])) return current.id;
      const now = new Date(), id = uuidv7();
      await tx.m365ArchiveLibrary.create({ data: { id, firmId, revision: input.expectedRevision + 1n, tenantId, ...place, savedByUserId: actor.userId, savedAt: now } });
      await addEvent(tx, actor, 'ARCHIVE_LIBRARY_SAVED', now, { oldState: current?.id ?? 'NONE', newState: id, targetTenantId: tenantId,
        reason: `Administrator entered the library for archive copies: ${place.siteUrl}`, result: 'SAVED' });
      return id;
    });
  }

  /**
   * Reads the location at Microsoft and makes sure that an unrelated site is refused. The started check is stored first, so an
   * interrupted repeat never leaves an older pass usable. The first pass makes the library available for archive copies.
   */
  async check(actor: TenantActor, libraryId: string, env: NodeJS.ProcessEnv = process.env): Promise<true> {
    await this.administrator(actor);
    const { firmId } = actor, config = this.config(env);
    if (!config) throw new TenantRefusal('gate.blocked', CONTROL_SITE);
    const id = uuidv7();
    const target = await this.database.$transaction(async tx => {
      const { library, connection } = await this.checkable(tx, actor, libraryId, config.tenantId);
      await tx.m365ArchiveLibraryCheck.create({ data: { id, firmId, libraryId, connectionRevisionId: connection.id, consentAttemptId: connection.consentAttemptId,
        state: 'STARTED', diagnosticCode: STARTED, observedByUserId: actor.userId, observedAt: new Date() } });
      return { library, connection };
    });
    let refusal: string | null = null;
    try {
      const { library, connection } = target;
      await probeBoundary(config, { tenantId: library.tenantId, credentialReference: connection.credentialReference, siteUrl: library.siteUrl,
        siteId: library.siteId, driveId: library.driveId, rootFolderId: library.rootFolderId });
    } catch (error) {
      if (error instanceof SelectedSiteThrottled) refusal = 'selected-resource-throttled';
      else if (error instanceof SelectedSiteBlocked) refusal = error.code;
      else throw error;
    }
    const outcome = await this.database.$transaction(async tx => {
      const { library, connection } = await this.checkable(tx, actor, libraryId, config.tenantId);
      const newest = await tx.m365ArchiveLibraryCheck.findFirst({ where: { firmId, libraryId }, orderBy: [{ observedAt: 'desc' }, { id: 'desc' }], select: { id: true } });
      if (newest?.id !== id || connection.id !== target.connection.id || connection.consentAttemptId !== target.connection.consentAttemptId)
        throw new TenantRefusal('revision.stale', 'Another check was started or the connection changed. Refresh and look at the result.');
      const now = new Date(), code = refusal ?? (await usedForDailyWork(tx, firmId, library.driveId) ? 'archive-library-in-daily-use' : SELECTED_SITE_PROOF);
      const passed = code === SELECTED_SITE_PROOF, result = uuidv7();
      await tx.m365ArchiveLibraryCheck.create({ data: { id: result, firmId, libraryId, connectionRevisionId: connection.id, consentAttemptId: connection.consentAttemptId,
        state: passed ? 'VERIFIED' : 'REFUSED', diagnosticCode: code, observedByUserId: actor.userId, observedAt: now } });
      await addEvent(tx, actor, 'ARCHIVE_LIBRARY_CHECKED', now, { oldState: 'STARTED', newState: passed ? 'VERIFIED' : 'REFUSED', targetTenantId: library.tenantId,
        reason: 'Administrator requested the exact resource and unrelated-site denial checks of the archive library', result: code });
      if (passed && !await tx.m365SecondaryArchiveResource.findFirst({ where: { firmId, draftId: library.id }, select: { id: true } })) {
        await tx.m365SecondaryArchiveResource.create({ data: { id: uuidv7(), firmId, draftId: library.id, draftRevision: library.revision, connectionRevisionId: connection.id,
          capabilityVerificationId: result, tenantId: library.tenantId, siteId: library.siteId, driveId: library.driveId, rootFolderId: library.rootFolderId,
          displayUrl: library.siteUrl, accessProfile: 'APP_MEDIATED', activatedByUserId: actor.userId, activatedAt: now } });
        await addEvent(tx, actor, 'SECONDARY_ARCHIVE_RESOURCE_ACTIVATED', now, { oldState: 'VERIFIED', newState: 'ARCHIVE_RESOURCE_ACTIVE',
          reason: `The checked library can receive archive copies: ${library.siteUrl}`, result: 'ACTIVATED', targetTenantId: library.tenantId });
      }
      return code;
    });
    // The refusal is stored before it is reported.
    if (outcome !== SELECTED_SITE_PROOF) throw new TenantRefusal('gate.blocked', reason(outcome));
    return true;
  }

  private config(env: NodeJS.ProcessEnv) { try { return selectedSiteConfig(env); } catch { return null; } }

  private async administrator(actor: TenantActor) {
    if (!await currentAdministrator(actor, this.database)) throw denied();
  }

  private async checkable(tx: Tx, actor: TenantActor, libraryId: string, tenantId: string) {
    await lockActor(tx, actor);
    const library = await currentArchiveLibrary(tx, actor.firmId);
    if (!library || library.id !== libraryId) throw new TenantRefusal('revision.stale', 'The archive library changed. Refresh and look at it again.');
    const connection = library.tenantId === tenantId ? await connectionOf(tx, actor.firmId, tenantId, tx) : null;
    if (!connection) throw new TenantRefusal('gate.blocked', 'Microsoft 365 is not connected for this library. Connect the tenant first.');
    return { library, connection };
  }
}

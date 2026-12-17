import type { Prisma } from '../generated/prisma/client.js';
import { db } from './db.js';
import { readableUiScope } from './ui-scope.js';
import { currentSessionFirm, type StaffSessionActor } from './staff-session.js';
import { lockStaffSession, requireStaffSession } from './staff-session-lock.js';
import { UiError } from './ui-errors.js';

/**
 * The signed-in user's own profile (source UserProfileService). Full name and email come from
 * the identity provider and are read-only here; the other details are optional and only the
 * user can change them. No request can read or change another user's profile.
 *
 * The source listed the actor's role-grant names. This application grants per engagement, so
 * the profile lists the distinct engagement roles the user currently holds on readable
 * engagements in the session firm (docs/parity C01).
 */
export type UserProfileView = {
  userId: string; userType: 'Staff' | 'Client'; roles: string[]; fullName: string; email: string;
  position: string | null; gender: string | null; dateOfBirth: string | null; mobileNumber: string | null;
  joinedDate: string | null; revision: number; updatedAt: string | null;
};

export const PROFILE_GENDERS = ['FEMALE', 'MALE', 'OTHER', 'PREFER_NOT_TO_SAY'] as const;
const POSITION_MAX = 120;
const MOBILE_MAX = 24;
const EARLIEST_DATE = '1900-01-01';
const MOBILE_PATTERN = /^\+?[0-9][0-9 ()-]*[0-9]$/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const unavailable = () => new UiError(403, 'scope.denied', 'Your profile is unavailable.');
const invalid = (message: string) => new UiError(400, 'request.invalid', message);
const stale = () => new UiError(409, 'revision.stale', 'Your profile changed in another window. Reload it and apply your changes again.');
const isoDate = (value: Date | null) => value ? value.toISOString().slice(0, 10) : null;

async function currentUser(actor: StaffSessionActor, client: Prisma.TransactionClient) {
  const user = await client.user.findUnique({ where: { id: actor.userId }, select: { id: true, active: true, email: true, displayName: true } });
  return user?.active ? user : null;
}

export function userProfile(actor: StaffSessionActor): Promise<UserProfileView> {
  return readOwnProfile(actor, db);
}

async function readOwnProfile(actor: StaffSessionActor, client: Prisma.TransactionClient): Promise<UserProfileView> {
  const user = await currentUser(actor, client);
  if (!user) throw unavailable();
  const [profile, scope] = await Promise.all([
    client.userProfile.findUnique({ where: { userId: actor.userId } }),
    readableUiScope(actor, 'ENGAGEMENT_READ', new Date(), undefined, client),
  ]);
  const roles = [...new Set((scope?.engagements ?? []).map(e => e.membershipRole))].sort();
  return {
    userId: user.id, userType: actor.staff ? 'Staff' : 'Client', roles, fullName: user.displayName ?? '', email: user.email,
    position: profile?.position ?? null, gender: profile?.gender ?? null, dateOfBirth: isoDate(profile?.dateOfBirth ?? null),
    mobileNumber: profile?.mobileNumber ?? null, joinedDate: isoDate(profile?.joinedDate ?? null),
    revision: profile ? Number(profile.revision) : 0, updatedAt: profile?.updatedAt.toISOString() ?? null,
  };
}

type ProfileDetails = { position: string | null; gender: string | null; dateOfBirth: string | null; mobileNumber: string | null; joinedDate: string | null };

const clean = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw invalid('Invalid profile request.');
  const trimmed = value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
  return trimmed ? trimmed : null;
};

const optionalDate = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) throw invalid('Invalid profile request.');
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw invalid('Invalid profile request.');
  return value;
};

function uniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; message?: string; meta?: { driverAdapterError?: { cause?: { originalCode?: string } } } } | null;
  return candidate?.code === 'P2002' || candidate?.meta?.driverAdapterError?.cause?.originalCode === '23505' || /unique constraint|duplicate key/i.test(candidate?.message ?? '');
}

const digits = (value: string) => [...value].filter(c => c >= '0' && c <= '9').length;

/** Pure normalisation and validation (source UserProfileRules.Normalize). `today` is a yyyy-mm-dd date. */
export function normalizeProfile(input: Record<string, unknown>, today: string): ProfileDetails {
  const position = clean(input.position);
  const mobileNumber = clean(input.mobileNumber);
  const gender = clean(input.gender)?.toUpperCase() ?? null;
  const dateOfBirth = optionalDate(input.dateOfBirth);
  const joinedDate = optionalDate(input.joinedDate);
  if (position !== null && (position.length > POSITION_MAX || CONTROL.test(position)))
    throw invalid(`Position must be ${POSITION_MAX} characters or fewer.`);
  if (gender !== null && !(PROFILE_GENDERS as readonly string[]).includes(gender))
    throw invalid('Choose a listed gender option or leave it blank.');
  if (dateOfBirth !== null && (dateOfBirth < EARLIEST_DATE || dateOfBirth >= today))
    throw invalid('Date of birth must be a past date.');
  if (mobileNumber !== null && !(mobileNumber.length <= MOBILE_MAX && MOBILE_PATTERN.test(mobileNumber) && digits(mobileNumber) >= 7 && digits(mobileNumber) <= 15))
    throw invalid('Enter a mobile number of 7 to 15 digits, optionally starting with + and the country code.');
  if (joinedDate !== null && (joinedDate < EARLIEST_DATE || joinedDate > today))
    throw invalid('Joined date cannot be in the future.');
  if (dateOfBirth !== null && joinedDate !== null && joinedDate <= dateOfBirth)
    throw invalid('Joined date must be after the date of birth.');
  return { position, gender, dateOfBirth, mobileNumber, joinedDate };
}

export async function updateUserProfile(actor: StaffSessionActor, body: unknown, now = new Date()): Promise<UserProfileView> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Invalid profile request.');
  const input = body as Record<string, unknown>;
  // The latest calendar date anywhere, so a user ahead of UTC can still enter their own today.
  const today = new Date(now.getTime() + 14 * 3600_000).toISOString().slice(0, 10);
  const details = normalizeProfile(input, today);
  const expected = input.expectedRevision;
  if (typeof expected !== 'number' || !Number.isSafeInteger(expected)) throw invalid('Invalid profile request.');
  if (expected < 0) throw invalid('Refresh your profile and try again.');
  const data = {
    position: details.position, gender: details.gender, mobileNumber: details.mobileNumber,
    dateOfBirth: details.dateOfBirth ? new Date(`${details.dateOfBirth}T00:00:00Z`) : null,
    joinedDate: details.joinedDate ? new Date(`${details.joinedDate}T00:00:00Z`) : null,
    updatedAt: now,
  };
  return db.$transaction(async tx => {
    // Use the existing staff identity/session lock; keep the profile owned by the user,
    // but require the same session-firm resolution before and after persistence.
    await lockStaffSession(tx, actor);
    const requireCurrentActor = async () => {
      const grant = await currentSessionFirm(tx, actor.userId, new Date());
      if (grant?.firmId !== actor.firmId) throw new UiError(401, 'session.unavailable');
      if (!await currentUser(actor, tx)) throw unavailable();
    };
    await requireCurrentActor();
    if (expected === 0) {
      try {
        await tx.userProfile.create({ data: { userId: actor.userId, revision: 1n, ...data } });
      } catch (error) {
        if (uniqueViolation(error)) throw stale();
        throw error;
      }
    } else {
      const updated = await tx.userProfile.updateMany({
        where: { userId: actor.userId, revision: BigInt(expected) },
        data: { ...data, revision: { increment: 1n } },
      });
      if (updated.count === 0) throw stale();
    }
    const profile = await readOwnProfile(actor, tx);
    await requireStaffSession(tx, actor);
    await requireCurrentActor();
    return profile;
  }, { isolationLevel: 'ReadCommitted' });
}

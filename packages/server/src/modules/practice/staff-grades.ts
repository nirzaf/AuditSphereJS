// The professional grade of each person, which decides who may act as Engagement Partner or manager (docs/parity D-P82).
import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { practiceJobGrades } from '@auditsphere/contracts';
import { z } from 'zod';
import type { Prisma } from '../../generated/prisma/client.js';
import { recordSecurityEvent } from '../../platform/audit.js';
import { firmAdministrator } from '../../platform/authorization.js';
import { AccountingDate, CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import type { StaffSessionActor } from '../../platform/staff-session.js';
import { UiError } from '../../platform/ui-errors.js';

type Tx = Prisma.TransactionClient;
type Grade = (typeof practiceJobGrades)[number];
/** The role a person needs before the grade means anything. The other grades fit every role. */
const NEEDED_ROLES: Partial<Record<Grade, readonly string[]>> = { ENGAGEMENT_PARTNER: ['APPROVER'], AUDIT_MANAGER: ['REVIEWER', 'APPROVER'] };
const MOST_PEOPLE = 1000;
const input = z.strictObject({ userId: z.uuid().toLowerCase(), grade: z.enum(practiceJobGrades).nullable(), from: z.iso.date(), version: z.number().int().nonnegative(), reviewed: z.literal(true) });
const day = (value: Date) => value.toISOString().slice(0, 10);
const refused = (message: string) => new UiError(400, 'staff-grade.refused', message);

@Injectable()
export class StaffGradeService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Everybody who works in the firm, with every grade they had. Administrators have none, so nobody records their own. */
  async read(actor: StaffSessionActor) {
    return this.database.$transaction(async tx => {
      await this.administrator(actor, tx);
      const { firmId } = actor, today = day(this.clock.now());
      const [people, grades] = await Promise.all([
        tx.user.findMany({ where: { role: { not: 'ADMIN' }, active: true, OR: [{ grants: { some: { firmId, revokedAt: null } } }, { memberships: { some: { firmId } } }, { firmIdentityBindings: { some: { firmId } } }] },
          orderBy: [{ displayName: 'asc' }, { email: 'asc' }], take: MOST_PEOPLE, select: { id: true, displayName: true, email: true, role: true } }),
        tx.practiceStaffGradeAssignment.findMany({ where: { firmId }, orderBy: { effectiveFrom: 'desc' }, include: { assigner: { select: { displayName: true, email: true } } } }),
      ]);
      return { today, people: people.map(person => ({
        userId: person.id, name: person.displayName ?? person.email, email: person.email,
        grades: practiceJobGrades.filter(grade => NEEDED_ROLES[grade]?.includes(person.role) ?? true),
        history: grades.filter(row => row.userId === person.id).map(row => ({ id: row.id, grade: row.grade, from: day(row.effectiveFrom), until: row.effectiveTo && day(row.effectiveTo), version: row.version,
          recordedBy: row.assigner.displayName ?? row.assigner.email, recordedAt: row.createdAt.toISOString() })),
      })) };
    }, { isolationLevel: 'RepeatableRead' });
  }

  /** Gives a person a new grade, or none, from today or a later day. Earlier grades stay as they were. */
  async record(actor: StaffSessionActor, body: unknown) {
    const parsed = input.safeParse(body);
    if (!parsed.success) throw new UiError(400, 'request.invalid', 'Choose a person, a grade and the first day.');
    const { userId, grade, version } = parsed.data, { firmId } = actor;
    return this.database.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Firm" WHERE id = ${firmId}::uuid FOR UPDATE`;
      await this.administrator(actor, tx);
      const now = this.clock.now(), from = AccountingDate.fromISO(parsed.data.from).startOfUtcDay();
      // Grades count by UTC day. A grade dated back would make decisions valid that nobody could take then.
      if (parsed.data.from < day(now)) throw refused('A grade cannot start in the past.');
      const person = await tx.user.findFirst({ where: { id: userId, active: true, OR: [{ grants: { some: { firmId, revokedAt: null } } }, { memberships: { some: { firmId } } }, { firmIdentityBindings: { some: { firmId } } }] }, select: { role: true } });
      if (!person || person.role === 'ADMIN') throw refused('This person does not work on engagements of the firm.');
      const needed = grade && NEEDED_ROLES[grade];
      if (needed && !needed.includes(person.role)) throw refused(grade === 'ENGAGEMENT_PARTNER' ? 'Give the person the Partner role first.' : 'Give the person the manager role first.');
      const latest = await tx.practiceStaffGradeAssignment.findFirst({ where: { firmId, userId }, orderBy: { effectiveFrom: 'desc' } });
      if ((latest?.version ?? 0) !== version) throw new UiError(409, 'revision.stale', 'The grades of this person changed. Review them again.');
      const open = latest && latest.effectiveTo === null;
      if (latest && from <= latest.effectiveFrom) throw refused(`The present grade starts on ${day(latest.effectiveFrom)}. Choose a later day.`);
      if (latest?.effectiveTo && from < latest.effectiveTo) throw refused(`The present grade ends on ${day(latest.effectiveTo)}. Choose that day or a later one.`);
      if (!grade && !open) throw refused('This person has no grade to end.');
      if (grade && open && latest.grade === grade) throw refused('This person has that grade already.');
      if (open) await tx.practiceStaffGradeAssignment.update({ where: { id: latest.id, version: latest.version }, data: { effectiveTo: from, version: { increment: 1 } } });
      const created = grade && await tx.practiceStaffGradeAssignment.create({ data: { id: randomUUID(), firmId, userId, grade, effectiveFrom: from, assignedBy: actor.userId } });
      await recordSecurityEvent(tx, { actorId: actor.userId, action: grade ? 'STAFF_GRADE_RECORDED' : 'STAFF_GRADE_ENDED', detail: { firmId, userId, grade, from: parsed.data.from, assignmentId: created ? created.id : latest!.id } });
      return { recorded: true };
    });
  }

  private async administrator(actor: StaffSessionActor, tx: Tx) {
    if (!await firmAdministrator(actor, tx)) throw new UiError(403, 'scope.denied', 'Only a firm-wide administrator records staff grades.');
  }
}

// E-mails the sign-in link of a client login (R23-D08, docs/parity D-P70). The link is made here, at the moment of
// sending, and is stored nowhere: the database keeps its digest. The database functions check the login, its contact and
// the engagement again. Nothing is ever sent twice; an administrator who is told that the outcome is unknown sends a new link.
import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CLOCK } from '../../platform/clock.js';
import type { Clock } from '../../platform/clock.js';
import { DATABASE } from '../../platform/data.module.js';
import type { Database } from '../../platform/data.module.js';
import { errorClassification, type GraphMailProvider } from '../../platform/notifications.js';
import { securitySetting } from '../../platform/firm-settings.js';

export type ClientLoginMailProvider = Pick<GraphMailProvider, 'preflight' | 'send'>;
type Letter = { id: string; refusal: string | null; email: string; contact: string; client: string; firm: string };

/** The part after "#" stays in the browser: it reaches no server, log or referrer. */
export const clientPortalLink = (token: string, origin: string) => new URL(`/portal#invitation=${token}`, origin).href;
const validUntil = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Qatar', dateStyle: 'long', timeStyle: 'short' });

const textBody = ({ contact, client, firm }: Letter, link: string, expiresAt: Date) => `Dear ${contact},

${firm} works with ${client} in a client portal. You have your own login for it.

Have your phone at hand. You need a free app on it that shows six-digit sign-in codes, such as Microsoft Authenticator or Google Authenticator. Then open this link to set up the app and choose your password:
${link}

If you use the app for this portal already, you only choose a new password.

The link works once, until ${validUntil.format(expiresAt)} (Doha time). It replaces any earlier link. It is personal, so please do not forward it.

If you do not expect this message, do not open the link and tell ${firm}.
`;

@Injectable()
export class ClientLoginMailService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** One pass sends at most one e-mail, so that a slow mail service never outlasts the time reserved for another. */
  async deliver(provider: ClientLoginMailProvider | null, origin = process.env.WEB_ORIGIN) {
    const pass = { sent: 0, refused: 0, unknown: 0, deferred: 0 };
    const [{ expired }] = await this.database.$queryRaw<[{ expired: number }]>`SELECT public.expire_client_login_links(${this.clock.now()}::timestamptz) AS expired`;
    pass.unknown += expired;
    if (!provider) return pass;
    const [{ waiting }] = await this.database.$queryRaw<[{ waiting: boolean }]>`SELECT public.client_login_link_waiting() AS waiting`;
    if (!waiting) return pass;
    // Without a mail token or an address for the portal nothing has been sent: the request waits for the next pass.
    if (!origin) { pass.deferred++; return pass; }
    try { await provider.preflight(); } catch { pass.deferred++; return pass; }

    const token = randomBytes(32).toString('hex'), now = this.clock.now();
    const expiresAt = new Date(now.getTime() + await securitySetting(this.database, 'invitationDays', now) * 86_400_000);
    const [letter] = await this.database.$queryRaw<Letter[]>`SELECT * FROM public.start_client_login_link(
      ${createHash('sha256').update(token, 'utf8').digest('hex')}, ${now}::timestamptz, ${expiresAt}::timestamptz)`;
    if (!letter) return pass;
    if (letter.refusal) { pass.refused++; return pass; }

    let state: 'SENT' | 'REFUSED' | 'UNKNOWN' = 'SENT', receipt: string | null = null, code: string | null = null;
    try {
      ({ receipt } = await provider.send({ recipients: [{ email: letter.email }], subject: `${letter.firm}: your client portal login`,
        textBody: textBody(letter, clientPortalLink(token, origin), expiresAt), keepNoCopy: true }));
    } catch (error) {
      const failure = errorClassification(error);
      state = failure.definite ? 'REFUSED' : 'UNKNOWN'; code = failure.code;
    }
    const [{ recorded }] = await this.database.$queryRaw<[{ recorded: boolean }]>`SELECT public.finish_client_login_link(
      ${letter.id}::uuid, ${state}::text, ${receipt}::text, ${code}::text, ${this.clock.now()}::timestamptz) AS recorded`;
    if (recorded) pass[state === 'SENT' ? 'sent' : state === 'REFUSED' ? 'refused' : 'unknown']++;
    return pass;
  }
}

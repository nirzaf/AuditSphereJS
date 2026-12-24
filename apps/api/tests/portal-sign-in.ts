import { createHmac, randomBytes } from 'node:crypto';

process.env['PORTAL_SECOND_STEP_KEY'] ??= randomBytes(32).toString('hex');

/** Real time, or a clock that a test moves instead of waiting for the next code. */
export type Clock = { now: () => number; wait: (milliseconds: number) => Promise<unknown> };
const realTime: Clock = { now: () => Date.now(), wait: milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)) };
const step = (clock = realTime) => Math.floor(clock.now() / 30_000);
/** The six digits of one 30-second step, written from RFC 6238 apart from the code under test. */
export function clientCode(key: string, at = step()): string {
  const bits = [...key].map(letter => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('');
  const mac = createHmac('sha1', Buffer.from(bits.match(/.{8}/g)!.map(byte => parseInt(byte, 2))))
    .update(Buffer.from(at.toString(16).padStart(16, '0'), 'hex')).digest();
  const offset = mac.at(-1)! % 16;
  const number = (mac[offset]! % 128) * 2 ** 24 + mac[offset + 1]! * 2 ** 16 + mac[offset + 2]! * 2 ** 8 + mac[offset + 3]!;
  return String(number % 1_000_000).padStart(6, '0');
}
/** For a second process: the first sign-in used an earlier step for certain. */
export const nextClientCode = (key: string) => clientCode(key, step() + 1);

/** The phone of a client contact. It shows every code once and waits when the next one is too early. */
export class Phone {
  key = '';
  private used = 0;
  constructor(readonly clock = realTime) {}
  scan(key: string): void { this.key = key; this.used = 0; }
  /** The code it shows next. Without `use` it stays good: a code counts only together with the right password. */
  async code(use = true): Promise<string> {
    const next = Math.max(this.used + 1, step(this.clock)), early = (next - 1) * 30_000 - this.clock.now();
    if (early > 0) await this.clock.wait(early + 50);
    if (use) this.used = next;
    return clientCode(this.key, next);
  }
  /** Six digits that no step around now has. */
  wrong(): string {
    const near = Array.from({ length: 9 }, (_, i) => clientCode(this.key, step(this.clock) - 4 + i));
    return ['000000', '111111', '222222', '333333', '444444', '555555', '666666', '777777', '888888', '999999'].find(code => !near.includes(code))!;
  }
}

type SignIn = { sessionToken: string; csrfToken: string };
type Server = Pick<typeof import('@auditsphere/server'), 'startPortalSecondStep' | 'completePortalFirstLogin'>;
/** Finishes the sign-in with a one-time link: the app on the phone, unless it is set up already, and the password. */
export async function finishPortalSignIn(server: Server, once: SignIn, password: string, phone = new Phone()) {
  const app = await server.startPortalSecondStep(once.sessionToken, once.csrfToken);
  if (!app.ready) phone.scan(app.key);
  return { ...await server.completePortalFirstLogin(once.sessionToken, once.csrfToken, password, await phone.code(), new Date(phone.clock.now())), phone };
}

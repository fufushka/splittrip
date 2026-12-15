/**
 * Користувачі Auth для вимірів лаби 5 (architecture.md лаби 5, розд. 4.1): власники, від імені
 * яких працюють VU, — `perf-vu-01…50@example.com` (типовий) і `perf-stress@example.com`
 * (стрес). `owner_id` без FK на `auth.users`, тож решта власників генератора — без Auth.
 * Створюються через `POST /auth/v1/signup` локального Supabase, а якщо вже є — логін.
 */
import type postgres from 'postgres';

import { localSupabase } from '../supabase-env.ts';

/** Лише для локального Supabase, як `PASSWORD` у `test/api/harness.ts`; стейдж — розд. 9. */
export const PERF_PASSWORD = 'correct-horse-battery';

/** VU типового сценарію: VU *i* = власник *i* (005, п. 17). */
export const VU_OWNERS = 50;

export const STRESS_EMAIL = 'perf-stress@example.com';

export function vuEmail(vu: number): string {
  return `perf-vu-${String(vu).padStart(2, '0')}@example.com`;
}

/** Власники №1–51 генератора в порядку номерів: VU 1…50, потім власник стресу. */
export const PERF_EMAILS: readonly string[] = [
  ...Array.from({ length: VU_OWNERS }, (_, i) => vuEmail(i + 1)),
  STRESS_EMAIL,
];

export interface PerfUser {
  readonly email: string;
  readonly id: string;
  readonly accessToken: string;
}

interface AuthReply {
  readonly status: number;
  readonly json: {
    readonly access_token?: string;
    readonly user?: { readonly id: string };
    readonly error_code?: string;
  } | null;
}

async function post(base: string, apiKey: string, path: string, email: string): Promise<AuthReply> {
  const res = await fetch(`${base}/auth/v1${path}`, {
    method: 'POST',
    headers: { apikey: apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: PERF_PASSWORD }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  return { status: res.status, json: text === '' ? null : (JSON.parse(text) as AuthReply['json']) };
}

function session(email: string, reply: AuthReply): PerfUser | undefined {
  const token = reply.json?.access_token;
  const id = reply.json?.user?.id;
  if (reply.status !== 200 || token === undefined || id === undefined) return undefined;
  return { email, id, accessToken: token };
}

const failure = (step: string, email: string, reply: AuthReply): Error =>
  new Error(
    `Auth ${step} ${email}: ${String(reply.status)} ${reply.json?.error_code ?? ''}`.trimEnd(),
  );

/** Реєстрація, а якщо email уже зайнятий — логін тим самим паролем. */
async function ensureUser(base: string, apiKey: string, email: string): Promise<PerfUser> {
  const signup = await post(base, apiKey, '/signup', email);
  const created = session(email, signup);
  if (created !== undefined) return created;
  if (signup.json?.error_code !== 'user_already_exists') throw failure('signup', email, signup);
  const login = await post(base, apiKey, '/token?grant_type=password', email);
  const existing = session(email, login);
  if (existing === undefined) throw failure('login', email, login);
  return existing;
}

/** Усі 51 користувач у порядку `PERF_EMAILS`, з access-токенами. */
export async function ensurePerfUsers(): Promise<PerfUser[]> {
  const { apiUrl, anonKey } = localSupabase();
  const base = apiUrl.replace(/\/+$/, '');
  const users: PerfUser[] = [];
  for (const email of PERF_EMAILS) users.push(await ensureUser(base, anonKey, email));
  return users;
}

/**
 * Id користувачів з `auth.users` бази `postgres` у порядку `PERF_EMAILS` — без запитів до Auth
 * (і його ліміту); `undefined`, якщо когось ще немає.
 */
export async function readPerfUserIds(admin: postgres.Sql): Promise<string[] | undefined> {
  const rows = await admin<{ id: string; email: string }[]>`
    select id, email from auth.users where email in ${admin([...PERF_EMAILS])}`;
  const byEmail = new Map(rows.map((row) => [row.email, row.id]));
  const ids = PERF_EMAILS.map((email) => byEmail.get(email));
  return ids.every((id): id is string => id !== undefined) ? ids : undefined;
}

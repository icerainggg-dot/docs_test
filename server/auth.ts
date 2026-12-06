// 로그인 API 와 요청마다 사용자를 확인하는 도우미

import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { UserStore, UserError, SESSION_DAYS } from './users.ts';
import type { User } from './users.ts';
import type { OrgStore } from './org.ts';
import type { SettingsStore } from './settings.ts';

export const COOKIE = 'hwpx_sid';

declare module 'express-serve-static-core' {
  interface Request {
    user?: User;
  }
}

export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      /* 깨진 쿠키는 무시 */
    }
  }
  return out;
}

/** 요청이 같은 사이트에서 왔는지 (다른 사이트가 사용자 몰래 보내는 요청 막기) */
export function sameOrigin(origin: string | null | undefined, host: string | null | undefined): boolean {
  if (!origin) return true; // 브라우저가 아닌 도구
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export interface AuthOptions {
  users: UserStore;
  /** 가입할 때 고르는 부서 (관리자가 등록한 조직도) */
  org: OrgStore;
  /** 가입 승인 설정 */
  settings: SettingsStore;
  /** 스스로 가입할 수 있는지 */
  signup: boolean;
  /** HTTPS 에서만 쿠키를 보낸다 */
  secureCookie: boolean;
}

/** 로그인 실패 횟수 제한 (아이디+주소별, 15분에 10번) */
class Throttle {
  private readonly hits = new Map<string, { n: number; until: number }>();
  check(key: string): boolean {
    const h = this.hits.get(key);
    return !h || h.until < Date.now() || h.n < 10;
  }
  fail(key: string): void {
    const now = Date.now();
    const h = this.hits.get(key);
    if (!h || h.until < now) this.hits.set(key, { n: 1, until: now + 15 * 60_000 });
    else h.n++;
    if (this.hits.size > 10000) for (const [k, v] of this.hits) if (v.until < now) this.hits.delete(k);
  }
  clear(key: string): void {
    this.hits.delete(key);
  }
}

export function authRouter({ users, org, settings, signup, secureCookie }: AuthOptions): express.Router {
  const r = express.Router();
  const throttle = new Throttle();

  const setCookie = (res: Response, token: string): void => {
    res.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookie,
      path: '/',
      maxAge: SESSION_DAYS * 86400_000,
    });
  };

  const body = (req: Request): Record<string, string> => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(b).map(([k, v]) => [k, typeof v === 'string' ? v : '']));
  };

  /** 화면에 보낼 내 정보: 부서 경로를 붙인다 */
  const meView = async (u: User): Promise<object> => ({ ...u, dept: u.deptId ? await org.pathName(u.deptId) : '' });

  r.get('/me', async (req, res) => {
    const user = await users.userForToken(parseCookies(req.headers.cookie)[COOKIE]);
    if (!user) {
      res.status(401).json({ error: '로그인이 필요합니다.', signup });
      return;
    }
    res.json({ user: await meView(user), signup });
  });

  // 가입 화면에 필요한 것: 가입할 수 있는지, 승인이 필요한지, 고를 수 있는 부서
  r.get('/signup-info', async (req, res, next) => {
    try {
      const first = (await users.count()) === 0;
      const { signupApproval } = await settings.get();
      const depts = signup ? (await org.list()).map(({ id, name, parentId, order }) => ({ id, name, parentId, order })) : [];
      res.json({ open: signup, approval: signupApproval && !first, first, depts });
    } catch (e) {
      next(e);
    }
  });

  // 아이디(사번) 확인: 형식과 중복
  r.get('/check-username', async (req, res, next) => {
    try {
      if (!signup) throw new UserError('가입이 닫혀 있습니다.', 403);
      const problem = await users.usernameProblem(String(req.query.u ?? ''));
      res.json(problem ? { ok: false, error: problem.message } : { ok: true });
    } catch (e) {
      next(e);
    }
  });

  r.post('/signup', express.json({ limit: '10kb' }), async (req, res, next) => {
    try {
      if (!signup) throw new UserError('가입이 닫혀 있습니다. 관리자에게 계정을 요청하세요.', 403);
      const { username = '', name = '', password = '', deptId = '', title = '' } = body(req);
      // 아이디(사번) 형식·중복을 먼저 알려 준다.
      const problem = await users.usernameProblem(username);
      if (problem) throw problem;
      if (!name.trim()) throw new UserError('성명을 입력하세요.');
      // 부서는 관리자가 등록한 부서 중에서 고른다. 첫 계정(관리자)은 부서가 아직 없을 수 있다.
      const first = (await users.count()) === 0;
      const dept = deptId ? await org.get(deptId) : null;
      if (deptId && !dept) throw new UserError('고른 부서를 찾을 수 없습니다. 화면을 새로 고친 뒤 다시 고르세요.');
      if (!dept && !first) {
        throw new UserError((await org.list()).length ? '부서를 고르세요.' : '관리자가 아직 부서를 등록하지 않아 가입할 수 없습니다. 관리자에게 문의하세요.');
      }
      const { signupApproval } = await settings.get();
      const user = await users.create(username, name, password, { deptId: dept?.id ?? null, title, pending: signupApproval });
      if (user.pending) {
        res.status(202).json({ pending: true, message: '가입 신청을 받았습니다. 관리자가 승인하면 로그인할 수 있습니다.' });
        return;
      }
      setCookie(res, await users.startSession(user.id));
      res.status(201).json({ user: await meView(user) });
    } catch (e) {
      next(e);
    }
  });

  r.post('/login', express.json({ limit: '10kb' }), async (req, res, next) => {
    try {
      const { username = '', password = '' } = body(req);
      const key = `${username.trim().toLowerCase()}|${req.ip}`;
      if (!throttle.check(key)) throw new UserError('로그인 시도가 너무 많습니다. 15분 뒤에 다시 하세요.', 429);
      const checked = await users.check(username, password);
      if (!checked) {
        throttle.fail(key);
        throw new UserError('아이디나 암호가 맞지 않습니다.', 401);
      }
      throttle.clear(key);
      if ('pending' in checked) throw new UserError('가입 승인을 기다리고 있습니다. 관리자가 승인하면 로그인할 수 있습니다.', 403);
      setCookie(res, await users.startSession(checked.user.id));
      res.json({ user: await meView(checked.user) });
    } catch (e) {
      next(e);
    }
  });

  // ── 내 정보: 본인이 직위와 암호를 바꾼다 ──
  const current = async (req: Request, res: Response): Promise<User | null> => {
    const user = await users.userForToken(parseCookies(req.headers.cookie)[COOKIE]);
    if (!user) res.status(401).json({ error: '로그인이 필요합니다.' });
    return user;
  };

  r.patch('/profile', express.json({ limit: '10kb' }), async (req, res, next) => {
    try {
      const user = await current(req, res);
      if (!user) return;
      const { title } = (req.body ?? {}) as { title?: unknown };
      if (typeof title !== 'string') throw new UserError('직위를 입력하세요.');
      res.json({ user: await meView(await users.update(user.id, { title })) });
    } catch (e) {
      next(e);
    }
  });

  // 지금 암호를 확인한 뒤 바꾼다. 다른 곳의 로그인은 모두 끊기고 이 브라우저는 새로 로그인된다.
  r.post('/password', express.json({ limit: '10kb' }), async (req, res, next) => {
    try {
      const user = await current(req, res);
      if (!user) return;
      if (user.source !== 'local') throw new UserError('SSO 로 로그인하는 계정은 이곳에서 암호를 바꿀 수 없습니다.');
      const { current: now = '', next: fresh = '' } = body(req);
      const key = `pw|${user.id}`;
      if (!throttle.check(key)) throw new UserError('암호 확인을 너무 많이 틀렸습니다. 15분 뒤에 다시 하세요.', 429);
      if (!(await users.verify(user.username, now))) {
        throttle.fail(key);
        throw new UserError('지금 암호가 맞지 않습니다.', 400);
      }
      throttle.clear(key);
      if (now === fresh) throw new UserError('새 암호가 지금 암호와 같습니다.');
      await users.update(user.id, { password: fresh });
      setCookie(res, await users.startSession(user.id));
      res.json({ ok: true });
    } catch (e) {
      next(e);
    }
  });

  r.post('/logout', async (req, res) => {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) await users.endSession(token);
    res.clearCookie(COOKIE, { path: '/' });
    res.status(204).end();
  });

  return r;
}

/** 로그인한 사람만 통과시킨다. */
export function requireUser(users: UserStore) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const user = await users.userForToken(parseCookies(req.headers.cookie)[COOKIE]);
      if (!user) {
        res.status(401).json({ error: '로그인이 필요합니다.' });
        return;
      }
      req.user = user;
      next();
    } catch (e) {
      next(e);
    }
  };
}

/** 값을 바꾸는 요청은 같은 사이트에서 온 것만 받는다. */
export function checkOrigin(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next();
  if (!sameOrigin(req.headers.origin, req.headers.host)) {
    res.status(403).json({ error: '다른 사이트에서 온 요청은 받지 않습니다.' });
    return;
  }
  next();
}

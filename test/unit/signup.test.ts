import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Agent } from './server-helpers.ts';

const json = async <T>(r: Response): Promise<T> => (await r.json()) as T;
const form = (username: string, deptId: string, name = '가입자'): Record<string, string> => ({ username, name, password: 'password1234', deptId });

interface SignupInfo {
  open: boolean;
  approval: boolean;
  first: boolean;
  depts: { id: string; name: string; parentId: string | null }[];
}

test('가입: 아이디는 사번(숫자 8~10자리), 중복 불가, 부서는 관리자가 등록한 부서에서 고른다', async () => {
  const t = await startServer({ seedDept: false });
  try {
    const anon = new Agent(t.origin);
    // 첫 계정(관리자)은 부서가 아직 없어도 가입할 수 있다.
    const info0 = await json<SignupInfo>(await anon.fetch('/api/auth/signup-info'));
    assert.deepEqual([info0.open, info0.first, info0.depts.length], [true, true, 0]);
    const admin = new Agent(t.origin);
    assert.equal((await admin.json('/api/auth/signup', 'POST', form('10000001', '', '관리자'))).status, 201);

    // 관리자가 부서를 등록하기 전에는 다른 사람이 가입할 수 없다.
    const none = await anon.json('/api/auth/signup', 'POST', form('10000002', ''));
    assert.equal(none.status, 400);
    assert.match((await json<{ error: string }>(none)).error, /부서를 등록하지 않아/);

    const hq = await json<{ id: string }>(await admin.json('/api/admin/org', 'POST', { name: '기획조정실' }));
    const it = await json<{ id: string }>(await admin.json('/api/admin/org', 'POST', { name: '정보화담당관', parentId: hq.id }));
    const info = await json<SignupInfo>(await anon.fetch('/api/auth/signup-info'));
    assert.equal(info.first, false);
    assert.deepEqual(info.depts.map((d) => d.name).sort(), ['기획조정실', '정보화담당관']);
    assert.equal((info.depts[0] as Record<string, unknown>).externalId, undefined, '가입 화면에는 부서 코드를 보내지 않는다');

    // 아이디 형식
    for (const bad of ['kim', '1234567', '12345678901', '1234 5678', '１２３４５６７８', 'abc12345']) {
      const r = await anon.json('/api/auth/signup', 'POST', form(bad, it.id));
      assert.equal(r.status, 400, bad);
      assert.match((await json<{ error: string }>(r)).error, /사번/);
    }
    // 부서: 고르지 않거나 없는 부서
    assert.match((await json<{ error: string }>(await anon.json('/api/auth/signup', 'POST', form('10000002', '')))).error, /부서를 고르세요/);
    assert.equal((await anon.json('/api/auth/signup', 'POST', form('10000002', 'dnosuchdept1'))).status, 400);

    // 8자리·10자리 모두 된다. 고른 부서가 계정에 들어간다.
    const a = await json<{ user: { deptId: string; username: string } }>(await new Agent(t.origin).json('/api/auth/signup', 'POST', form('10000002', it.id)));
    assert.deepEqual([a.user.username, a.user.deptId], ['10000002', it.id]);
    assert.equal((await new Agent(t.origin).json('/api/auth/signup', 'POST', form('1000000003', hq.id))).status, 201);

    // 중복 아이디
    assert.equal((await anon.json('/api/auth/signup', 'POST', form('10000002', hq.id))).status, 409);
    assert.equal((await anon.json('/api/auth/signup', 'POST', form(' 10000002 ', hq.id))).status, 409, '앞뒤 빈칸은 무시');
    // 관리자가 만드는 계정도 사번이고 중복 불가
    assert.equal((await admin.json('/api/admin/users', 'POST', { username: 'choi', name: '최', password: 'password1234' })).status, 400);
    assert.equal((await admin.json('/api/admin/users', 'POST', { username: '10000002', name: '최', password: 'password1234' })).status, 409);

    // 아이디 확인 (가입 화면에서 입력하는 동안)
    const check = async (u: string): Promise<{ ok: boolean; error?: string }> => json(await anon.fetch(`/api/auth/check-username?u=${encodeURIComponent(u)}`));
    assert.deepEqual(await check('10000009'), { ok: true });
    assert.match((await check('10000002')).error!, /이미 사용 중/);
    assert.match((await check('123')).error!, /사번/);
  } finally {
    await t.close();
  }

  // 가입이 닫혀 있으면 부서 목록도 주지 않는다.
  const closed = await startServer({ signup: false });
  try {
    const info = await json<SignupInfo>(await new Agent(closed.origin).fetch('/api/auth/signup-info'));
    assert.deepEqual([info.open, info.depts.length], [false, 0]);
    assert.equal((await new Agent(closed.origin).fetch('/api/auth/check-username?u=10000001')).status, 403);
  } finally {
    await closed.close();
  }
});

test('가입 승인: 관리자가 켜면 승인 후에 로그인할 수 있고, 거절하면 신청이 없어진다', async () => {
  const t = await startServer();
  try {
    const admin = await new Agent(t.origin).signup('20000001', '관리자');
    const user = await new Agent(t.origin).signup('20000002', '일반');
    const dept = (await json<SignupInfo>(await new Agent(t.origin).fetch('/api/auth/signup-info'))).depts[0]!.id;

    // 설정은 관리자만
    assert.deepEqual(await json(await admin.fetch('/api/admin/settings')), { signupApproval: false, retentionDays: 0, signupOpen: true });
    assert.equal((await user.json('/api/admin/settings', 'PATCH', { signupApproval: true })).status, 403);
    assert.equal((await admin.json('/api/admin/settings', 'PATCH', { signupApproval: 'yes' })).status, 400);
    assert.deepEqual(await json(await admin.json('/api/admin/settings', 'PATCH', { signupApproval: true })), { signupApproval: true, retentionDays: 0, signupOpen: true });
    assert.equal((await json<SignupInfo>(await new Agent(t.origin).fetch('/api/auth/signup-info'))).approval, true);

    // 신청: 쿠키를 주지 않고, 로그인하면 승인 대기라고 알려 준다. 틀린 암호면 그냥 틀렸다고.
    const applicant = new Agent(t.origin);
    const r = await applicant.json('/api/auth/signup', 'POST', form('20000003', dept, '신청인'));
    assert.equal(r.status, 202);
    assert.equal((await json<{ pending: boolean }>(r)).pending, true);
    assert.equal(applicant.cookie, '');
    const login = (pw: string): Promise<Response> => new Agent(t.origin).json('/api/auth/login', 'POST', { username: '20000003', password: pw });
    const waiting = await login('password1234');
    assert.equal(waiting.status, 403);
    assert.match((await json<{ error: string }>(waiting)).error, /승인을 기다리고/);
    assert.equal((await login('wrong-password')).status, 401);
    // 승인 대기 중인 사번으로 또 신청할 수 없다. 찾기에도 나오지 않는다.
    assert.equal((await new Agent(t.origin).json('/api/auth/signup', 'POST', form('20000003', dept))).status, 409);
    assert.deepEqual((await json<{ users: unknown[] }>(await admin.fetch('/api/people?q=신청인'))).users, []);

    const list = await json<{ id: string; username: string; pending: boolean }[]>(await admin.fetch('/api/admin/users'));
    const pending = list.find((u) => u.username === '20000003')!;
    assert.equal(pending.pending, true);
    assert.equal(list.find((u) => u.username === '20000002')!.pending, false);

    // 승인 → 로그인 가능
    assert.equal((await user.fetch(`/api/admin/users/${pending.id}/approve`, { method: 'POST' })).status, 403);
    assert.equal((await admin.fetch(`/api/admin/users/${pending.id}/approve`, { method: 'POST' })).status, 200);
    assert.equal((await login('password1234')).status, 200);
    assert.equal((await admin.fetch(`/api/admin/users/${pending.id}/approve`, { method: 'POST' })).status, 409, '이미 승인됨');
    assert.equal((await admin.fetch(`/api/admin/users/${pending.id}`, { method: 'DELETE' })).status, 409, '쓰던 계정은 지우지 않는다');

    // 거절 → 신청이 없어지고 같은 사번으로 다시 신청할 수 있다.
    await new Agent(t.origin).json('/api/auth/signup', 'POST', form('20000004', dept, '거절될사람'));
    const rej = (await json<{ id: string; username: string }[]>(await admin.fetch('/api/admin/users'))).find((u) => u.username === '20000004')!;
    assert.equal((await admin.fetch(`/api/admin/users/${rej.id}`, { method: 'DELETE' })).status, 204);
    assert.equal((await new Agent(t.origin).json('/api/auth/login', 'POST', { username: '20000004', password: 'password1234' })).status, 401);
    assert.equal((await new Agent(t.origin).json('/api/auth/signup', 'POST', form('20000004', dept))).status, 202);

    // 끄면 바로 가입된다. 이미 들어온 신청은 그대로 승인을 기다린다.
    await admin.json('/api/admin/settings', 'PATCH', { signupApproval: false });
    assert.equal((await new Agent(t.origin).json('/api/auth/signup', 'POST', form('20000005', dept))).status, 201);
    assert.equal((await new Agent(t.origin).json('/api/auth/login', 'POST', { username: '20000004', password: 'password1234' })).status, 403);
  } finally {
    await t.close();
  }
});

test('가입 승인: 켜 두어도 첫 계정(관리자)은 승인 없이 가입된다', async () => {
  const t = await startServer();
  try {
    await t.srv.settings.update({ signupApproval: true });
    const info = await json<SignupInfo>(await new Agent(t.origin).fetch('/api/auth/signup-info'));
    assert.equal(info.approval, false, '첫 가입에는 승인 안내를 하지 않는다');
    const admin = await new Agent(t.origin).signup('30000001', '관리자');
    assert.equal((await admin.fetch('/api/admin/users')).status, 200);
  } finally {
    await t.close();
  }
});

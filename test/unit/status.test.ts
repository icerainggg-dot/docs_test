import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Agent, until } from './server-helpers.ts';
import { getCells } from '../../src/shared/xlsx/sheetdoc.ts';
import { cellKey } from '../../src/shared/xlsx/types.ts';

const json = async <T>(r: Response): Promise<T> => (await r.json()) as T;
const grant = (id: string, role: 'edit' | 'view' = 'edit', type: 'user' | 'dept' = 'user') => ({ type, id, role });

interface StatusRow {
  name: string;
  username: string;
  done: string | null;
  lastEdit: string | null;
}
interface DocInfo {
  id: string;
  role: string;
  myDone: string | null;
  canComplete: boolean;
}

test('내 정보: 본인이 직위와 암호를 바꾼다', async () => {
  const t = await startServer();
  try {
    const kim = await new Agent(t.origin).signup('40000001', '김가람');
    const other = new Agent(t.origin);
    await other.json('/api/auth/login', 'POST', { username: '40000001', password: 'password1234' });

    // 가입할 때 성명은 꼭, 직위는 골라서 넣는다.
    const noName = await new Agent(t.origin).json('/api/auth/signup', 'POST', { username: '40000002', name: ' ', password: 'password1234', deptId: '' });
    assert.match((await json<{ error: string }>(noName)).error, /성명/);
    const lee = await new Agent(t.origin).signup('40000003', '이나래');
    void lee;

    const r = await kim.json('/api/auth/profile', 'PATCH', { title: '주무관' });
    assert.equal(r.status, 200);
    assert.equal((await json<{ user: { title: string } }>(await kim.fetch('/api/auth/me'))).user.title, '주무관');
    assert.equal((await new Agent(t.origin).json('/api/auth/profile', 'PATCH', { title: 'x' })).status, 401);

    // 암호: 지금 암호가 틀리면 안 되고, 바꾸면 다른 곳의 로그인은 끊기고 이 브라우저는 그대로 쓴다.
    assert.equal((await kim.json('/api/auth/password', 'POST', { current: 'wrong-password', next: 'new-password-1' })).status, 400);
    assert.equal((await kim.json('/api/auth/password', 'POST', { current: 'password1234', next: 'short' })).status, 400);
    assert.equal((await kim.json('/api/auth/password', 'POST', { current: 'password1234', next: 'new-password-1' })).status, 200);
    assert.equal((await kim.fetch('/api/docs')).status, 200, '바꾼 브라우저는 계속 로그인');
    assert.equal((await other.fetch('/api/docs')).status, 401, '다른 곳의 로그인은 끊긴다');
    assert.equal((await new Agent(t.origin).json('/api/auth/login', 'POST', { username: '40000001', password: 'new-password-1' })).status, 200);
    assert.equal((await new Agent(t.origin).json('/api/auth/login', 'POST', { username: '40000001', password: 'password1234' })).status, 401);
  } finally {
    await t.close();
  }
});

test('공유: 아이디 여러 개를 쉼표로 한꺼번에 찾는다', async () => {
  const t = await startServer();
  try {
    const owner = await new Agent(t.origin).signup('50000001', '소유자');
    await new Agent(t.origin).signup('50000002', '둘째');
    await new Agent(t.origin).signup('50000003', '셋째');
    const r = await json<{ users: { username: string }[]; missing: string[] }>(await owner.fetch(`/api/people/lookup?ids=${encodeURIComponent('50000002, 50000003,59999999 ,50000002')}`));
    assert.deepEqual(r.users.map((u) => u.username), ['50000002', '50000003']);
    assert.deepEqual(r.missing, ['59999999']);
  } finally {
    await t.close();
  }
});

test('수정완료와 현황: 편집 권한을 받은 사람의 완료 여부와 최종 수정 시간', async () => {
  const t = await startServer();
  try {
    const owner = await new Agent(t.origin).signup('60000001', '박소유');
    const bob = await new Agent(t.origin).signup('60000002', '최편집');
    const carol = await new Agent(t.origin).signup('60000003', '정보기');
    const dan = await new Agent(t.origin).signup('60000004', '김부서');
    const doc = await json<{ id: string }>(await owner.fetch('/api/docs?kind=xlsx', { method: 'POST' }));

    // 부서에 준 편집 권한도 사람별로 펼쳐서 보인다. 보기 권한은 현황에 나오지 않는다.
    const dept = await json<{ id: string }>(await owner.json('/api/admin/org', 'POST', { name: '정보화팀' }));
    await owner.json(`/api/admin/users/${dan.id}`, 'PATCH', { deptId: dept.id });
    await owner.json(`/api/docs/${doc.id}/shares`, 'PUT', { grants: [grant(bob.id), grant(carol.id, 'view'), grant(dept.id, 'edit', 'dept')] });

    const status = async (a: Agent = owner): Promise<{ editors: StatusRow[] }> => json(await a.fetch(`/api/docs/${doc.id}/status`));
    assert.deepEqual((await status()).editors.map((e) => [e.name, e.done, e.lastEdit]), [
      ['김부서', null, null],
      ['최편집', null, null],
    ]);
    assert.equal((await status(carol)).editors.length, 2, '문서를 열 수 있는 사람은 현황을 본다');

    // 최편집이 고치면 최종 수정 시간이 생긴다.
    const b = bob.connect(t.port, doc.id);
    assert.equal(await b.result, 'synced');
    getCells(b.ydoc).set(cellKey(0, 'A1'), { t: 'n', v: 1 });
    await until(async () => (await status()).editors.find((e) => e.name === '최편집')!.lastEdit !== null, 3000);
    assert.equal((await status()).editors.find((e) => e.name === '김부서')!.lastEdit, null);
    // 저장된 뒤에도 남는다.
    await until(async () => !!(await (await owner.fetch(`/api/docs/${doc.id}`)).json() as { save: unknown }).save, 3000);
    assert.notEqual((await status()).editors.find((e) => e.name === '최편집')!.lastEdit, null);

    // 수정완료: 편집 권한을 받은 사람만. 누르면 열어 둔 화면은 보기 전용으로 다시 열린다.
    assert.equal((await owner.json(`/api/docs/${doc.id}/done`, 'PUT', { done: true })).status, 400, '올린 사람은 누르지 않는다');
    assert.equal((await carol.json(`/api/docs/${doc.id}/done`, 'PUT', { done: true })).status, 403, '보기 권한은 못 누른다');
    const before = await json<DocInfo>(await bob.fetch(`/api/docs/${doc.id}`));
    assert.deepEqual([before.canComplete, before.myDone], [true, null]);
    const done = await json<DocInfo>(await bob.json(`/api/docs/${doc.id}/done`, 'PUT', { done: true }));
    assert.ok(done.myDone);
    await until(() => b.closedReason === 'RoleChanged', 3000);
    b.destroy();
    const row = (await status()).editors.find((e) => e.name === '최편집')!;
    assert.equal(row.done, done.myDone);
    assert.equal((await json<DocInfo>(await owner.fetch(`/api/docs/${doc.id}`))).myDone, null, '다른 사람의 완료는 내 것이 아니다');

    // 완료한 사람의 편집은 서버가 받지 않는다.
    const ro = bob.connect(t.port, doc.id);
    assert.equal(await ro.result, 'synced');
    getCells(ro.ydoc).set(cellKey(0, 'A2'), { t: 'n', v: 2 });
    await new Promise((r) => setTimeout(r, 300));
    const check = owner.connect(t.port, doc.id);
    await check.result;
    assert.equal(getCells(check.ydoc).get(cellKey(0, 'A2')), undefined, '수정완료 뒤에는 고칠 수 없다');

    // 완료 취소 → 다시 고칠 수 있다.
    const undone = await json<DocInfo>(await bob.json(`/api/docs/${doc.id}/done`, 'PUT', { done: false }));
    assert.equal(undone.myDone, null);
    await until(() => ro.closedReason === 'RoleChanged', 3000);
    ro.destroy();
    const again = bob.connect(t.port, doc.id);
    await again.result;
    getCells(again.ydoc).set(cellKey(0, 'A3'), { t: 'n', v: 3 });
    await until(() => getCells(check.ydoc).has(cellKey(0, 'A3')), 3000);
    assert.equal((await status()).editors.find((e) => e.name === '최편집')!.done, null);
    again.destroy();
    check.destroy();
  } finally {
    await t.close();
  }
});

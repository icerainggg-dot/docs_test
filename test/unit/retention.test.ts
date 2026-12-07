import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, Agent } from './server-helpers.ts';

const json = async <T>(r: Response): Promise<T> => (await r.json()) as T;
const DAY = 86400_000;

interface Doc {
  id: string;
  keep: boolean;
  expiresAt: string | null;
}

test('보관 기간: 「계속 저장」을 고르지 않은 문서는 마지막 수정 뒤 관리자가 정한 날이 지나면 지운다', async () => {
  const t = await startServer();
  try {
    const admin = await new Agent(t.origin).signup('70000001', '관리자');
    const bob = await new Agent(t.origin).signup('70000002', '박보통');
    const mk = async (a: Agent, keep: boolean): Promise<Doc> => json(await a.fetch(`/api/docs?kind=xlsx${keep ? '&keep=1' : ''}`, { method: 'POST' }));

    const temp = await mk(bob, false);
    const kept = await mk(bob, true);
    assert.deepEqual([temp.keep, kept.keep], [false, true], '고르지 않으면 계속 저장이 아니다');
    assert.equal(temp.expiresAt, null, '자동 삭제가 꺼져 있으면(기본) 삭제 예정일이 없다');
    assert.deepEqual(await json(await bob.fetch('/api/config')), { retentionDays: 0 });

    // 이 기능 전에 만든 문서(keep 없음)는 계속 저장으로 본다.
    const legacy = await mk(bob, false);
    const { readFile, writeFile } = await import('node:fs/promises');
    const file = `${t.srv.store.dir(legacy.id)}/meta.json`;
    const raw = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    delete raw.keep;
    await writeFile(file, JSON.stringify(raw));
    assert.equal((await t.srv.store.meta(legacy.id))!.keep, true);

    // 설정은 관리자만, 0~3650 정수
    assert.equal((await bob.json('/api/admin/settings', 'PATCH', { retentionDays: 7 })).status, 403);
    for (const bad of [-1, 1.5, 4000, '30']) assert.equal((await admin.json('/api/admin/settings', 'PATCH', { retentionDays: bad })).status, 400, String(bad));
    const s = await json<{ retentionDays: number; signupApproval: boolean }>(await admin.json('/api/admin/settings', 'PATCH', { retentionDays: 30 }));
    assert.deepEqual([s.retentionDays, s.signupApproval], [30, false], '다른 설정은 그대로');

    const info = await json<Doc>(await bob.fetch(`/api/docs/${temp.id}`));
    const updated = (await t.srv.store.meta(temp.id))!.updatedAt;
    assert.equal(info.expiresAt, new Date(Date.parse(updated) + 30 * DAY).toISOString(), '마지막 수정 + 30일');
    assert.equal((await json<Doc>(await bob.fetch(`/api/docs/${kept.id}`))).expiresAt, null);

    // 계속 저장 켜기/끄기는 올린 사람만
    await bob.json(`/api/docs/${temp.id}/shares`, 'PUT', { grants: [{ type: 'user', id: admin.id, role: 'edit' }] });
    assert.equal((await admin.json(`/api/docs/${temp.id}/keep`, 'PUT', { keep: true })).status, 403);
    assert.equal((await bob.json(`/api/docs/${temp.id}/keep`, 'PUT', { keep: 'yes' })).status, 400);

    // 기간 안이면 지우지 않고, 지나면 지운다. 계속 저장·예전 문서는 남는다.
    assert.deepEqual(await t.srv.purgeExpired(Date.now() + 29 * DAY), []);
    assert.deepEqual(await t.srv.purgeExpired(Date.now() + 31 * DAY), [temp.id]);
    assert.equal((await bob.fetch(`/api/docs/${temp.id}`)).status, 404);
    for (const id of [kept.id, legacy.id]) assert.equal((await bob.fetch(`/api/docs/${id}`)).status, 200);

    // 계속 저장을 끄면 그 문서도 대상이 된다. 열어 둔 문서는 다음 차례로 미룬다.
    const off = await json<Doc>(await bob.json(`/api/docs/${kept.id}/keep`, 'PUT', { keep: false }));
    assert.ok(off.expiresAt);
    const c = bob.connect(t.port, kept.id);
    assert.equal(await c.result, 'synced');
    assert.deepEqual(await t.srv.purgeExpired(Date.now() + 31 * DAY), [], '열려 있는 동안은 지우지 않는다');
    c.destroy();
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(await t.srv.purgeExpired(Date.now() + 31 * DAY), [kept.id]);

    // 자동 삭제를 끄면(0) 아무것도 지우지 않는다.
    const temp2 = await mk(bob, false);
    await admin.json('/api/admin/settings', 'PATCH', { retentionDays: 0 });
    assert.deepEqual(await t.srv.purgeExpired(Date.now() + 9999 * DAY), []);
    assert.equal((await bob.fetch(`/api/docs/${temp2.id}`)).status, 200);
  } finally {
    await t.close();
  }
});

import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { WebDav } from '../../server/webdav.ts';
import { Reconciler } from '../../src/shared/reconciler.ts';
import { sampleHwpx } from './helpers.ts';
import { startServer, Agent } from './server-helpers.ts';

test('같은 문서의 동시 변경과 실패 후 재시도를 보존한다', async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const store = server.srv.store;
  const { id } = await store.create({
    title: 'old', owner: 'kim', kind: 'hwpx', filename: 'a.hwpx',
    base: new Uint8Array(), ydocUpdate: new Uint8Array(),
  });
  const read = t.mock.method(store, 'meta');
  read.mock.mockImplementationOnce(async () => { throw new Error('read failed'); });
  await assert.rejects(store.updateMeta(id, { title: 'failed' }), /read failed/);
  for (let i = 0; i < 20; i++) {
    await Promise.all([
      store.updateMeta(id, { title: 'title' + i }),
      store.updateMeta(id, { folderId: 'folder' + i }),
    ]);
    const meta = await store.meta(id);
    assert.equal(meta?.title, 'title' + i);
    assert.equal(meta?.folderId, 'folder' + i);
  }
});

for (const failure of ['재열기', '내용 불일치', '로컬 쓰기']) {
  test(failure + ' 실패 시 최신본을 유지하고 내보내기와 WebDAV를 막는다', async (t) => {
    const dav = new WebDav('http://localhost/');
    const put = t.mock.method(dav, 'put', async () => 'ok');
    const server = await startServer({ webdav: dav });
    t.after(() => server.close());
    const store = server.srv.store;
    const user = await new Agent(server.origin).signup('kim');
    const response = await user.fetch('/api/docs?filename=a.hwpx', { method: 'POST', body: Buffer.from(sampleHwpx()) });
    const { id } = await response.json() as { id: string };
    const latest = path.join(store.dir(id), 'latest.hwpx');
    await writeFile(latest, 'previous');
    const write = t.mock.method(store, 'saveFile');
    if (failure === '로컬 쓰기') {
      write.mock.mockImplementationOnce(async () => { throw new Error('disk full'); });
    } else {
      let calls = 0;
      t.mock.method(Reconciler.prototype, 'verify', () => {
        if (++calls === 1) return [];
        if (failure === '재열기') throw new Error('reopen failed');
        return [{ key: 'p', error: 'mismatch' }];
      });
    }
    const res = await user.fetch('/api/docs/' + id + '/export');
    assert.equal(res.status, 500);
    assert.equal(put.mock.callCount(), 0);
    assert.equal(write.mock.callCount(), failure === '로컬 쓰기' ? 1 : 0);
    assert.equal(await readFile(latest, 'utf8'), 'previous');
    assert.equal((await store.meta(id))?.save?.ok, false);
    assert.ok(await store.ydoc(id));
  });
}

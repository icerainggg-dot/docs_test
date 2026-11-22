import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { sampleHwpx, seedUpdate, makePeer, connect, cellList } from './helpers.ts';
import type { Peer } from './helpers.ts';
import * as ops from '../../src/shared/ops.ts';
import { openDocument } from '../../src/shared/rhwp-node.ts';
import { bodyRef, overlayToProps, validOverlay } from '../../src/shared/hwp-adapter.ts';
import type { ListRef } from '../../src/shared/hwp-adapter.ts';
import { renderHwpx } from '../../server/saver.ts';

const base = sampleHwpx();
const seed = seedUpdate(base);

/** rHWP 가 실제로 그리는 글꼴·크기·색 */
const look = (doc: { getCharPropertiesAt(s: number, p: number, o: number): string }, para: number, off: number): string => {
  const c = JSON.parse(doc.getCharPropertiesAt(0, para, off)) as { fontFamily: string; fontFamilies: string[]; fontSize: number; textColor: string };
  assert.ok(c.fontFamilies.every((f) => f === c.fontFamily), `모든 언어에 같은 글꼴: ${c.fontFamilies.join(',')}`);
  return `${c.fontFamily}/${c.fontSize / 100}pt/${c.textColor}`;
};

test('글꼴·글자 크기·글자 색이 다른 참여자와 저장 파일에 그대로 반영된다', () => {
  const a = makePeer(base, seed);
  const b = makePeer(base, seed);
  const sync = connect(a, b);
  ops.formatRange(a.body, 1, 0, 1, 2, { ff: '굴림', fs: 1550 });
  ops.formatRange(b.body, 1, 1, 1, 4, { col: '#0070c0' });
  sync();
  for (const p of [a, b]) {
    assert.equal(look(p.hwp, 1, 0), '굴림/15.5pt/#000000');
    assert.equal(look(p.hwp, 1, 1), '굴림/15.5pt/#0070c0');
    assert.equal(look(p.hwp, 1, 3), `${look(p.hwp, 1, 6).split('/')[0]}/${look(p.hwp, 1, 6).split('/')[1]}/#0070c0`);
    assert.deepEqual(p.rec.verify(), []);
  }

  // 늦게 온 참여자도 같게
  const late = makePeer(base, Y.encodeStateAsUpdate(a.ydoc));
  assert.equal(look(late.hwp, 1, 1), '굴림/15.5pt/#0070c0');

  // 저장한 HWPX 를 다시 열어도 같게 (글꼴은 문서 글꼴 목록에 더해진다)
  const { bytes, diffs } = renderHwpx(base, a.ydoc);
  assert.deepEqual(diffs, []);
  const reopened = openDocument(bytes);
  try {
    assert.equal(look(reopened, 1, 1), '굴림/15.5pt/#0070c0');
    assert.equal(look(reopened, 1, 0), '굴림/15.5pt/#000000');
  } finally {
    reopened.free();
  }
});

test('표 칸 안 글자에도 글꼴·크기를 입히고, 실행 취소하면 원래대로', () => {
  const p: Peer = makePeer(base, seed);
  const cell = cellList(p, 0);
  ops.insertText(cell, 0, 0, '칸글자');
  const key = [...p.lists.keys()].find((k) => p.lists.get(k) === cell)!;
  const ref = p.rec.ref(key) as ListRef;
  const before = p.rec.adapter.charProps(ref, 0, 0);
  const undo = new Y.UndoManager(p.lists, { trackedOrigins: new Set([ops.LOCAL]) });
  p.ydoc.transact(() => ops.formatRange(cell, 0, 0, 0, 3, { ff: '맑은 고딕', fs: 2000 }), ops.LOCAL);
  const after = p.rec.adapter.charProps(ref, 0, 1);
  assert.equal(after.fontFamily, '맑은 고딕');
  assert.equal(after.fontSize, 2000);
  undo.undo();
  const back = p.rec.adapter.charProps(ref, 0, 1);
  assert.equal(back.fontFamily, before.fontFamily);
  assert.equal(back.fontSize, before.fontSize);
  assert.deepEqual(p.rec.verify(), []);
});

test('서식을 정해 두고 입력하면 새 글자가 그 서식을 따른다', () => {
  const p = makePeer(base, seed);
  const at = ops.attrsAt(p.body.get(1)!, 1);
  ops.insertLines(p.body, 1, 1, '새', { ...at, fs: 2400, col: '#ff0000' });
  assert.equal(p.rec.adapter.text(bodyRef(0), 1), '둘새째 문단입니다.');
  const font = look(p.hwp, 1, 0).split('/')[0];
  assert.equal(look(p.hwp, 1, 1), `${font}/24pt/#ff0000`);
  // 앞뒤 글자는 그대로
  assert.notEqual(look(p.hwp, 1, 0).split('/')[1], '24pt');
  assert.notEqual(look(p.hwp, 1, 2).split('/')[1], '24pt');
});

test('잘못된 서식 값은 거른다 (다른 참여자가 이상한 값을 보내도 문서가 깨지지 않게)', () => {
  assert.equal(validOverlay('col', '#12abEF'), true);
  assert.equal(validOverlay('col', 'red'), false);
  assert.equal(validOverlay('fs', 1000), true);
  assert.equal(validOverlay('fs', 50), false, '1pt 보다 작다');
  assert.equal(validOverlay('fs', 409700), false, '4096pt 보다 크다');
  assert.equal(validOverlay('fs', 1000.5), false);
  assert.equal(validOverlay('ff', '  '), false);
  assert.equal(validOverlay('ff', 'x'.repeat(65)), false);
  assert.equal(validOverlay('ff', '굴\u0000림'), false);
  assert.equal(validOverlay('b', 'yes'), false);
  assert.deepEqual(overlayToProps({ ff: ' 굴림 ', fs: 5, col: 'blue', b: true }), { fontName: '굴림', bold: true });

  const p = makePeer(base, seed);
  const before = look(p.hwp, 0, 1);
  ops.formatRange(p.body, 0, 0, 0, 3, { fs: -5, col: 'javascript:', ff: '' } as never);
  assert.equal(look(p.hwp, 0, 1), before);
  assert.deepEqual(p.rec.verify(), []);
});

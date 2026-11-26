import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { sampleHwpx, seedUpdate, makePeer, connect, cellList } from './helpers.ts';
import * as ops from '../../src/shared/ops.ts';
import { openDocument } from '../../src/shared/rhwp-node.ts';
import { bodyRef, validOverlay, validIndent, indentFromPx, INDENT_PER_PX } from '../../src/shared/hwp-adapter.ts';
import type { ListRef } from '../../src/shared/hwp-adapter.ts';
import { renderHwpx } from '../../server/saver.ts';

const base = sampleHwpx();
const seed = seedUpdate(base);
const body = bodyRef(0);

const spacing = (doc: { getCharPropertiesAt(s: number, p: number, o: number): string }, para: number, off: number): number[] =>
  (JSON.parse(doc.getCharPropertiesAt(0, para, off)) as { spacings: number[] }).spacings;
const indentPx = (doc: { getParaPropertiesAt(s: number, p: number): string }, para: number): number =>
  (JSON.parse(doc.getParaPropertiesAt(0, para)) as { indent: number }).indent;

test('자간: 다른 참여자·늦게 온 참여자·저장 파일에 모든 언어 같은 값으로', () => {
  const a = makePeer(base, seed);
  const b = makePeer(base, seed);
  const sync = connect(a, b);
  ops.formatRange(a.body, 1, 0, 1, 3, { sp: -5 });
  ops.formatRange(b.body, 1, 2, 1, 5, { sp: 7 }); // 겹치는 자리: 한쪽 값으로 모인다
  sync();
  for (const p of [a, b]) assert.deepEqual(p.rec.adapter.charProps(body, 1, 0).spacings, Array(7).fill(-5));
  // 같은 서식을 겹치게 동시에 바꾸면 Yjs 규칙으로 겹친 뒤쪽 일부가 원래 값이 될 수 있다. 결과는 모두 같아야 한다.
  for (let o = 0; o < 9; o++) assert.deepEqual(spacing(a.hwp, 1, o), spacing(b.hwp, 1, o), `글자 ${o}: 두 참여자가 같은 값`);
  assert.deepEqual(spacing(a.hwp, 1, 2), Array(7).fill(7));
  assert.deepEqual(spacing(a.hwp, 1, 6), Array(7).fill(0), '고르지 않은 글자는 그대로');
  assert.deepEqual(a.rec.verify(), []);

  const late = makePeer(base, Y.encodeStateAsUpdate(a.ydoc));
  assert.deepEqual(spacing(late.hwp, 1, 2), spacing(a.hwp, 1, 2));

  const { bytes, diffs } = renderHwpx(base, a.ydoc);
  assert.deepEqual(diffs, []);
  const re = openDocument(bytes);
  try {
    for (let o = 0; o < 9; o++) assert.deepEqual(spacing(re, 1, o), spacing(a.hwp, 1, o));
  } finally {
    re.free();
  }
});

test('자간 값 검사: -50~50 정수만', () => {
  assert.equal(validOverlay('sp', -50), true);
  assert.equal(validOverlay('sp', 50), true);
  assert.equal(validOverlay('sp', 51), false);
  assert.equal(validOverlay('sp', -3.5), false);
  assert.equal(validOverlay('sp', '3'), false);
});

test('내어쓰기 값은 늘 짝수 (rHWP 가 홀수 값에서 줄 위치를 잘못 잡으므로)', () => {
  assert.equal(indentFromPx(24.1) % 2, 0);
  assert.equal(indentFromPx(24.1), 3616);
  assert.equal(validIndent(-3615), false);
  assert.equal(validIndent(-3616), true);
  // 짝수 값은 둘째 줄이 정확히 그만큼 들어간다.
  const p = makePeer(base, seed);
  ops.insertText(p.body, 1, 0, '가'.repeat(120));
  for (const px of [10, 24.1, 37.37]) {
    ops.setIndent(p.body, 1, -indentFromPx(px));
    const NONE = 0xffffffff;
    const x = (ln: number): number => (JSON.parse(p.hwp.getCursorRectOnLine(0, 1, ln, false, NONE, NONE, NONE, NONE)) as { x: number }).x;
    assert.ok(Math.abs(x(1) - x(0) - px) < 0.1, `${px}px 내어쓰기 → 둘째 줄 ${x(1) - x(0)}px`);
  }
});

test('내어쓰기: 동시편집·저장·문단 가르기·실행 취소', () => {
  const a = makePeer(base, seed);
  const b = makePeer(base, seed);
  const sync = connect(a, b);
  const before = indentPx(a.hwp, 1);
  const undo = new Y.UndoManager(a.lists, { trackedOrigins: new Set([ops.LOCAL]) });

  a.ydoc.transact(() => ops.setIndent(a.body, 1, -20 * INDENT_PER_PX), ops.LOCAL);
  sync();
  assert.equal(indentPx(a.hwp, 1), -20);
  assert.equal(indentPx(b.hwp, 1), -20, '상대 문서에도');
  assert.equal(indentPx(a.hwp, 0), before, '다른 문단은 그대로');

  // 문단을 가르면 새 문단도 같은 내어쓰기 (한/글처럼)
  undo.stopCapturing();
  ops.splitPara(b.body, 1, 4);
  sync();
  assert.equal(indentPx(a.hwp, 2), -20);
  assert.equal(indentPx(b.hwp, 2), -20);

  // 늦게 온 참여자, 저장 파일
  const late = makePeer(base, Y.encodeStateAsUpdate(a.ydoc));
  assert.equal(indentPx(late.hwp, 1), -20);
  assert.equal(indentPx(late.hwp, 2), -20);
  const { bytes, diffs } = renderHwpx(base, a.ydoc);
  assert.deepEqual(diffs, []);
  const re = openDocument(bytes);
  try {
    assert.equal(indentPx(re, 1), -20);
  } finally {
    re.free();
  }

  // 실행 취소하면 원래 값으로
  undo.undo();
  sync();
  assert.equal(indentPx(a.hwp, 1), before);
  assert.equal(indentPx(b.hwp, 1), before);
});

test('표 칸 문단에도 내어쓰기, 새 문단은 만든 때와 상관없이 같은 모양', () => {
  const a = makePeer(base, seed);
  const cell = cellList(a, 0);
  ops.insertText(cell, 0, 0, '칸 글자');
  const key = [...a.lists.keys()].find((k) => a.lists.get(k) === cell)!;
  const ref = a.rec.ref(key) as ListRef;
  ops.setIndent(cell, 0, -3000);
  assert.equal(a.rec.adapter.paraIndent(ref, 0), -3000);
  // 내어쓰기를 정한 "뒤" 에 다른 사람이 (ind 없이) 만든 새 문단 — 원본 모양이어야 한다
  const b = makePeer(base, seed);
  const sync = connect(a, b);
  sync();
  const cellB = cellList(b, 0);
  cellB.insert(1, [cellB.get(0)!.clone()]); // ind 없는 새 문단을 흉내
  (cellB.get(1)!).set('id', 'n-test');
  (cellB.get(1)!).delete('ind');
  sync();
  const late = makePeer(base, Y.encodeStateAsUpdate(a.ydoc));
  const refL = late.rec.ref(key) as ListRef;
  assert.equal(a.rec.adapter.paraIndent(ref, 1), late.rec.adapter.paraIndent(refL, 1), '실시간 참여자와 늦게 온 참여자가 같다');
  assert.equal(late.rec.adapter.paraIndent(refL, 0), -3000);
  assert.deepEqual(a.rec.verify(), []);
});

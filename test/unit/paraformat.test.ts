// 문단 모양(정렬·줄 간격·여백·문단 간격·쪽 나눔), 글자 모양(첨자·형광펜·장평), 칸 배경색, 서식 붙여넣기
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { sampleHwpx, seedUpdate, makePeer, connect, cellList, cellKeyOf } from './helpers.ts';
import * as ops from '../../src/shared/ops.ts';
import * as tops from '../../src/shared/table-ops.ts';
import { openDocument } from '../../src/shared/rhwp-node.ts';
import { bodyRef, validParaAttr, validOverlay, paraToProps, PARA_UNITS_PER_PT } from '../../src/shared/hwp-adapter.ts';
import { getTables, parseKey, tableKey } from '../../src/shared/model.ts';
import { renderHwpx } from '../../server/saver.ts';

const base = sampleHwpx();
const seed = seedUpdate(base);
const body = bodyRef(0);

type Doc = { getParaPropertiesAt(s: number, p: number): string; getCharPropertiesAt(s: number, p: number, o: number): string };
const pp = (d: Doc, i: number): Record<string, unknown> => JSON.parse(d.getParaPropertiesAt(0, i)) as Record<string, unknown>;
const cp = (d: Doc, i: number, o: number): Record<string, unknown> => JSON.parse(d.getCharPropertiesAt(0, i, o)) as Record<string, unknown>;

test('문단 모양: 다른 참여자·늦게 온 참여자·저장 파일에 같게', () => {
  const a = makePeer(base, seed);
  const b = makePeer(base, seed);
  const sync = connect(a, b);
  const pt = PARA_UNITS_PER_PT;
  ops.setParaAttrs(a.body, 1, { al: 'center', ls: 200, ml: 10 * pt, mr: 4 * pt, sb: 6 * pt, sa: 3 * pt });
  sync();
  for (const p of [a, b]) {
    const x = pp(p.hwp, 1);
    assert.equal(x.alignment, 'center');
    assert.equal(x.lineSpacing, 200);
    assert.ok(Math.abs((x.marginLeft as number) - (10 * 96) / 72) < 0.2, `왼쪽 여백 10pt → ${x.marginLeft}px`);
    // rHWP 는 문단 간격을 화면 px 의 두 배로 알려 준다 (조판과 저장은 바르다).
    assert.ok(Math.abs((x.spacingBefore as number) / 2 - (6 * 96) / 72) < 0.2, `문단 위 6pt → ${x.spacingBefore}`);
  }
  assert.equal(pp(a.hwp, 0).alignment, 'justify', '다른 문단은 그대로');
  const late = makePeer(base, Y.encodeStateAsUpdate(a.ydoc));
  assert.equal(pp(late.hwp, 1).alignment, 'center');

  const { bytes, diffs } = renderHwpx(base, a.ydoc);
  assert.deepEqual(diffs, []);
  const re = openDocument(bytes);
  try {
    const x = pp(re, 1);
    assert.equal(x.alignment, 'center');
    assert.equal(x.lineSpacing, 200);
    assert.ok(Math.abs((x.marginRight as number) - (4 * 96) / 72) < 0.2);
  } finally {
    re.free();
  }
});

test('문단 모양: 실행 취소하면 원래 모양으로, 문단을 가르면 새 문단도 같은 모양(쪽 나눔은 빼고)', () => {
  const a = makePeer(base, seed);
  const undo = new Y.UndoManager(a.lists, { trackedOrigins: new Set([ops.LOCAL]) });
  const orig = pp(a.hwp, 1);
  a.ydoc.transact(() => ops.setParaAttrs(a.body, 1, { al: 'right', ls: 250, pb: true }), ops.LOCAL);
  assert.equal(pp(a.hwp, 1).alignment, 'right');
  assert.equal(pp(a.hwp, 1).pageBreakBefore, true);
  assert.equal(a.hwp.pageCount(), 2, '문단 앞에서 쪽을 나눈다');
  undo.stopCapturing();
  a.ydoc.transact(() => ops.splitPara(a.body, 1, 3), ops.LOCAL);
  assert.equal(pp(a.hwp, 2).alignment, 'right', '새 문단도 오른쪽 정렬');
  assert.equal(pp(a.hwp, 2).pageBreakBefore, false, '쪽 나눔은 물려주지 않는다');
  undo.undo();
  undo.undo();
  const back = pp(a.hwp, 1);
  assert.equal(back.alignment, orig.alignment);
  assert.equal(back.lineSpacing, orig.lineSpacing);
  assert.equal(back.paraShapeId, orig.paraShapeId, '원래 문단 모양 번호로 정확히 돌아온다');
  assert.equal(a.hwp.pageCount(), 1);
  // 일부만 지우기: null 은 그 값만 원래대로
  ops.setParaAttrs(a.body, 1, { al: 'center', ls: 300 });
  ops.setParaAttrs(a.body, 1, { ls: null });
  assert.equal(pp(a.hwp, 1).alignment, 'center');
  assert.equal(pp(a.hwp, 1).lineSpacing, orig.lineSpacing);
  assert.deepEqual(a.rec.verify(), []);
});

test('문단 모양: 표 칸 안 문단에도', () => {
  const a = makePeer(base, seed);
  const b = makePeer(base, seed);
  const sync = connect(a, b);
  ops.setParaAttrs(cellList(a, 1), 0, { al: 'center' });
  sync();
  for (const p of [a, b]) {
    const ref = p.rec.ref(cellKeyOf(p, 1))!;
    assert.equal(p.rec.adapter.paraProps(ref, 0).alignment, 'center');
  }
  const { bytes, diffs } = renderHwpx(base, a.ydoc);
  assert.deepEqual(diffs, []);
  const re = openDocument(bytes);
  try {
    const tp = [0, 1, 2, 3].find((i) => {
      try {
        re.getTableDimensions(0, i, 0);
        return true;
      } catch {
        return false;
      }
    })!;
    const path = JSON.stringify([{ controlIndex: 0, cellIndex: 1, cellParaIndex: 0 }]);
    assert.equal((JSON.parse(re.getCellParaPropertiesAtByPath(0, tp, path)) as { alignment: string }).alignment, 'center');
  } finally {
    re.free();
  }
});

test('문단 모양 값 검사', () => {
  assert.equal(validParaAttr('al', 'center'), true);
  assert.equal(validParaAttr('al', 'middle'), false);
  assert.equal(validParaAttr('ls', 160), true);
  assert.equal(validParaAttr('ls', 49), false);
  assert.equal(validParaAttr('ls', 160.5), false);
  assert.equal(validParaAttr('ml', 2000), true);
  assert.equal(validParaAttr('ml', 2001), false, '홀수는 받지 않는다');
  assert.equal(validParaAttr('ml', -2), false);
  assert.equal(validParaAttr('pb', true), true);
  assert.equal(validParaAttr('pb', 1), false);
  assert.equal(paraToProps({ al: 'middle' as 'left' }), null, '틀린 값은 버린다');
});

test('글자 모양: 위/아래 첨자, 형광펜, 장평', () => {
  const a = makePeer(base, seed);
  const b = makePeer(base, seed);
  const sync = connect(a, b);
  ops.formatRange(a.body, 1, 0, 1, 2, { va: 'sup', hl: '#ffff00', rt: 80 });
  ops.formatRange(a.body, 1, 2, 1, 4, { va: 'sub' });
  sync();
  for (const p of [a, b]) {
    assert.equal(cp(p.hwp, 1, 0).superscript, true);
    assert.equal(cp(p.hwp, 1, 0).shadeColor, '#ffff00');
    assert.deepEqual(cp(p.hwp, 1, 0).ratios, Array(7).fill(80));
    assert.equal(cp(p.hwp, 1, 3).subscript, true);
    assert.equal(cp(p.hwp, 1, 3).superscript, false);
    assert.equal(cp(p.hwp, 1, 5).superscript, false, '고르지 않은 글자는 그대로');
  }
  ops.formatRange(a.body, 1, 0, 1, 2, { va: 'none', hl: 'none' });
  assert.equal(cp(a.hwp, 1, 0).superscript, false);
  assert.equal(cp(a.hwp, 1, 0).shadeColor, '#ffffff');
  const { bytes, diffs } = renderHwpx(base, a.ydoc);
  assert.deepEqual(diffs, []);
  const re = openDocument(bytes);
  try {
    assert.equal(cp(re, 1, 3).subscript, true);
    assert.deepEqual(cp(re, 1, 0).ratios, Array(7).fill(80));
  } finally {
    re.free();
  }
  assert.equal(validOverlay('va', 'sup'), true);
  assert.equal(validOverlay('va', 'up'), false);
  assert.equal(validOverlay('hl', 'none'), true);
  assert.equal(validOverlay('hl', 'yellow'), false);
  assert.equal(validOverlay('rt', 49), false);
  assert.equal(validOverlay('rt', 200), true);
});

test('칸 배경색: 동시편집·저장·실행 취소, 행을 넣어도 배경이 옮겨 붙지 않는다', () => {
  const a = makePeer(base, seed);
  const b = makePeer(base, seed);
  const sync = connect(a, b);
  const k0 = parseKey(cellKeyOf(a, 0));
  if (k0.type !== 'cell') throw new Error('칸 열쇠가 아닙니다');
  const tkey = tableKey(k0.ownerId, k0.ctrl);
  const fillOf = (p: typeof a, cell: number): string => {
    const ref = p.rec.ref(cellKeyOf(p, cell))!;
    const x = JSON.parse(p.hwp.getCellProperties(ref.sec, ref.parent, ref.ctrl, ref.cell)) as { fillType: string; fillColor: string };
    return x.fillType === 'none' ? 'none' : x.fillColor;
  };
  const undo = new Y.UndoManager(getTables(a.ydoc), { trackedOrigins: new Set([ops.LOCAL]) });
  a.ydoc.transact(() => tops.setCellFill(a.ydoc, tkey, [[k0.rowId, k0.colId]], '#d9d9d9'), ops.LOCAL);
  sync();
  for (const p of [a, b]) {
    assert.equal(fillOf(p, 0), '#d9d9d9');
    assert.equal(fillOf(p, 1), 'none');
  }
  // 첫 행 위아래에 행을 넣어도 칠한 칸만 칠해져 있다.
  undo.stopCapturing();
  b.ydoc.transact(() => {
    tops.insertRow(b.ydoc, tkey, 0);
    tops.insertRow(b.ydoc, tkey, 2);
  });
  sync();
  for (const p of [a, b]) {
    const ref = p.rec.ref(cellKeyOf(p, 0))!;
    const dims = JSON.parse(p.hwp.getTableDimensions(ref.sec, ref.parent, ref.ctrl)) as { cellCount: number };
    let filled = 0;
    for (let i = 0; i < dims.cellCount; i++) if ((JSON.parse(p.hwp.getCellProperties(ref.sec, ref.parent, ref.ctrl, i)) as { fillType: string }).fillType !== 'none') filled++;
    assert.equal(filled, 1, '칠한 칸은 하나');
    assert.equal(fillOf(p, 0), '#d9d9d9');
  }
  const { bytes, diffs } = renderHwpx(base, a.ydoc);
  assert.deepEqual(diffs, []);
  assert.ok(new TextDecoder().decode(bytes).length > 0);
  undo.undo();
  sync();
  assert.equal(fillOf(a, 0), 'none', '실행 취소하면 원래 배경');
  assert.equal(fillOf(b, 0), 'none');
});

test('서식 있는 붙여넣기: 글자 서식과 문단 나눔을 그대로', () => {
  const a = makePeer(base, seed);
  ops.formatRange(a.body, 0, 0, 0, 2, { b: true, col: '#ff0000' });
  const clip = ops.rangeDeltas(a.body, 0, 0, 1, 3);
  assert.equal(clip.length, 2);
  const end = ops.insertParas(a.body, 3, 0, clip);
  assert.deepEqual(end, { idx: 4, off: 3 });
  assert.equal(a.rec.adapter.text(body, 3), '동시편집 시험 문서');
  assert.equal(a.rec.adapter.text(body, 4).startsWith('둘째'), true);
  assert.equal(a.rec.adapter.charProps(body, 3, 0).textColor, '#ff0000');
  assert.equal(a.rec.adapter.charProps(body, 3, 0).bold, true);
  assert.deepEqual(a.rec.verify(), []);
});

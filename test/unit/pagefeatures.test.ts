// 편집 용지·다단·쪽 번호·머리말·꼬리말, 문단 번호·글머리표, 스타일, 칸 테두리, 그림
import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { unzipSync, strFromU8 } from 'fflate';
import { sampleHwpx, seedUpdate, makePeer, connect, cellKeyOf } from './helpers.ts';
import * as ops from '../../src/shared/ops.ts';
import * as tops from '../../src/shared/table-ops.ts';
import { openDocument } from '../../src/shared/rhwp-node.ts';
import { getSettings, getPics, getTables, settingKey, parseKey, tableKey } from '../../src/shared/model.ts';
import { validParaAttr, validPageSetup, validHeaderFooter } from '../../src/shared/hwp-adapter.ts';
import { renderHwpx } from '../../server/saver.ts';

const base = sampleHwpx();
const seed = seedUpdate(base);

type AnyDoc = Record<string, (...a: unknown[]) => string>;
const J = <T = Record<string, unknown>>(s: string): T => JSON.parse(s) as T;

/** 2x2 빨간 PNG */
const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANBAECw4ZhNQAAAABJRU5ErkJggg==', 'base64'));

function saved(ydoc: Y.Doc): { doc: AnyDoc & { free(): void; pageCount(): number }; files: Record<string, Uint8Array> } {
  const { bytes, diffs } = renderHwpx(base, ydoc);
  assert.deepEqual(diffs, []);
  return { doc: openDocument(bytes) as unknown as AnyDoc & { free(): void; pageCount(): number }, files: unzipSync(bytes) };
}

test('편집 용지·다단·쪽 번호: 다른 참여자·저장 파일에 같게, 실행 취소하면 원래대로', () => {
  const a = makePeer(base, seed);
  const b = makePeer(base, seed);
  const sync = connect(a, b);
  const undo = new Y.UndoManager(getSettings(a.ydoc), { trackedOrigins: new Set([ops.LOCAL]) });
  const orig = J(a.hwp.getPageDef(0));
  const page = { ...orig, landscape: true, marginLeft: 5669, marginRight: 5669 };
  assert.equal(validPageSetup(page), true);
  a.ydoc.transact(() => {
    getSettings(a.ydoc).set(settingKey('page', 0), page);
    getSettings(a.ydoc).set(settingKey('col', 0), 2);
    getSettings(a.ydoc).set(settingKey('pnum', 0), { pos: 5, dash: true });
  }, ops.LOCAL);
  sync();
  for (const p of [a, b]) {
    assert.equal(J(p.hwp.getPageDef(0)).landscape, true);
    assert.equal(J(p.hwp.getPageDef(0)).marginLeft, 5669);
    assert.equal(J(p.hwp.getColumnDef(0)).columnCount, 2);
    assert.deepEqual(J(p.hwp.getPageNumberPosition(0)), { ok: true, exists: true, position: 5, format: 0, dash: true });
  }
  const { doc, files } = saved(a.ydoc);
  try {
    assert.equal(J(doc.getPageDef(0)).landscape, true);
    assert.equal(J(doc.getColumnDef(0)).columnCount, 2);
    assert.match(strFromU8(files['Contents/section0.xml']!), /<hp:pageNum pos="BOTTOM_CENTER"/);
  } finally {
    doc.free();
  }
  undo.undo();
  sync();
  for (const p of [a, b]) {
    assert.deepEqual(J(p.hwp.getPageDef(0)), orig);
    assert.equal(J(p.hwp.getColumnDef(0)).columnCount, 1);
    assert.equal(J<{ position?: number }>(p.hwp.getPageNumberPosition(0)).position ?? 0, 0);
  }
  assert.equal(validPageSetup({ ...page, width: -1 }), false);
});

test('머리말·꼬리말: 여러 줄·정렬, 늦게 온 참여자, 저장, 없애기', () => {
  const a = makePeer(base, seed);
  const s = getSettings(a.ydoc);
  s.set(settingKey('hdr', 0), { text: '○○기관\n내부 검토용', align: 'center' });
  s.set(settingKey('ftr', 0), { text: '대외비', align: 'right' });
  const hf = (d: { getHeaderFooter(s: number, h: boolean, t: number): string }, h: boolean): Record<string, unknown> => J(d.getHeaderFooter(0, h, 0));
  assert.equal(hf(a.hwp, true).text, '○○기관\n내부 검토용');
  assert.equal(hf(a.hwp, true).paraCount, 2);
  assert.equal(J(a.hwp.getParaPropertiesInHf(0, true, 0, 1)).alignment, 'center');
  const late = makePeer(base, Y.encodeStateAsUpdate(a.ydoc));
  assert.equal(hf(late.hwp, false).text, '대외비');
  const { doc } = saved(a.ydoc);
  try {
    assert.equal(J(doc.getHeaderFooter(0, true, 0)).text, '○○기관\n내부 검토용');
    assert.equal(J(doc.getParaPropertiesInHf(0, false, 0, 0)).alignment, 'right');
  } finally {
    doc.free();
  }
  s.set(settingKey('hdr', 0), { text: '바뀐 머리말', align: 'left' });
  assert.equal(hf(a.hwp, true).text, '바뀐 머리말');
  s.delete(settingKey('hdr', 0));
  assert.equal(hf(a.hwp, true).exists, false, '설정을 지우면 새로 만든 머리말이 없어진다');
  assert.deepEqual(a.rec.verify(), []);
  assert.equal(validHeaderFooter({ text: 'x'.repeat(501), align: 'left' }), false);
});

test('문단 번호·글머리표: 수준, 동시편집, 저장, 끄기', () => {
  const a = makePeer(base, seed);
  const b = makePeer(base, seed);
  const sync = connect(a, b);
  ops.setParaAttrs(a.body, 0, { hd: 'num' });
  ops.setParaAttrs(a.body, 1, { hd: 'num', lv: 1 });
  ops.setParaAttrs(a.body, 3, { hd: '●' });
  sync();
  const head = (d: { getParaPropertiesAt(s: number, p: number): string }, i: number): string => {
    const p = J<{ headType: string; paraLevel: number }>(d.getParaPropertiesAt(0, i));
    return `${p.headType}/${p.paraLevel}`;
  };
  for (const p of [a, b]) {
    assert.equal(head(p.hwp, 0), 'Number/0');
    assert.equal(head(p.hwp, 1), 'Number/1');
    assert.equal(head(p.hwp, 3), 'Bullet/0');
  }
  // 문단을 가르면 새 문단도 번호를 잇는다
  ops.splitPara(a.body, 1, 2);
  assert.equal(head(a.hwp, 2), 'Number/1');
  const { doc } = saved(a.ydoc);
  try {
    assert.equal(head(doc as never, 1), 'Number/1');
    assert.equal(head(doc as never, 4), 'Bullet/0');
  } finally {
    doc.free();
  }
  ops.setParaAttrs(a.body, 0, { hd: null });
  assert.equal(head(a.hwp, 0), 'None/0');
  assert.equal(validParaAttr('hd', '★'), false);
  assert.equal(validParaAttr('lv', 7), false);
});

test('스타일: 입히면 스타일 번호와 문단 모양이 바뀌고, 지우면 원래대로', () => {
  const a = makePeer(base, seed);
  const undo = new Y.UndoManager(a.lists, { trackedOrigins: new Set([ops.LOCAL]) });
  const style = (i: number): string => J<{ name: string }>(a.hwp.getStyleAt(0, i)).name;
  const before = J(a.hwp.getParaPropertiesAt(0, 1));
  a.ydoc.transact(() => ops.setParaAttrs(a.body, 1, { st: 2 }), ops.LOCAL); // 개요 1
  assert.equal(style(1), '개요 1');
  assert.equal(J(a.hwp.getParaPropertiesAt(0, 1)).headType, 'Outline');
  undo.stopCapturing();
  a.ydoc.transact(() => ops.setParaAttrs(a.body, 1, { al: 'center' }), ops.LOCAL);
  assert.equal(style(1), '개요 1', '스타일 위에 덧입힌 정렬');
  assert.equal(J(a.hwp.getParaPropertiesAt(0, 1)).alignment, 'center');
  const { doc } = saved(a.ydoc);
  try {
    assert.equal(J<{ name: string }>(doc.getStyleAt(0, 1)).name, '개요 1');
  } finally {
    doc.free();
  }
  undo.undo();
  undo.undo();
  assert.equal(style(1), '바탕글');
  assert.equal(J(a.hwp.getParaPropertiesAt(0, 1)).paraShapeId, before.paraShapeId);
});

test('칸 테두리: 배경색과 함께, 저장, 실행 취소', () => {
  const a = makePeer(base, seed);
  const k = parseKey(cellKeyOf(a, 1));
  if (k.type !== 'cell') throw new Error('칸 열쇠가 아닙니다');
  const tkey = tableKey(k.ownerId, k.ctrl);
  const undo = new Y.UndoManager(getTables(a.ydoc), { trackedOrigins: new Set([ops.LOCAL]) });
  const props = (): { borderTop: { type: number; width: number }; fillType: string } => {
    const ref = a.rec.ref(cellKeyOf(a, 1))!;
    return J(a.hwp.getCellProperties(ref.sec, ref.parent, ref.ctrl, ref.cell));
  };
  const orig = props();
  a.ydoc.transact(() => {
    tops.setCellBorder(a.ydoc, tkey, [[k.rowId, k.colId]], 'thick');
    tops.setCellFill(a.ydoc, tkey, [[k.rowId, k.colId]], '#d9d9d9');
  }, ops.LOCAL);
  assert.deepEqual([props().borderTop.type, props().borderTop.width, props().fillType], [1, 5, 'solid']);
  saved(a.ydoc).doc.free();
  undo.undo();
  assert.deepEqual(props().borderTop, orig.borderTop);
  assert.equal(props().fillType, 'none');
});

test('그림: 넣기·크기·지우기가 다른 참여자와 저장 파일에', () => {
  const a = makePeer(base, seed);
  const b = makePeer(base, seed);
  const sync = connect(a, b);
  const key = tops.insertPicture(a.ydoc, a.body, 0, { data: PNG, ext: 'png', w: 7500, h: 7500, nw: 2, nh: 2, desc: '로고' });
  sync();
  for (const p of [a, b]) {
    const pp = J<{ width: number; treatAsChar: boolean }>(p.hwp.getPictureProperties(0, 1, 0));
    assert.equal(pp.width, 7500);
    assert.equal(pp.treatAsChar, true);
    assert.deepEqual(p.rec.verify(), []);
  }
  const late = makePeer(base, Y.encodeStateAsUpdate(a.ydoc));
  assert.equal(J<{ width: number }>(late.hwp.getPictureProperties(0, 1, 0)).width, 7500);
  const { doc, files } = saved(a.ydoc);
  try {
    assert.ok(Object.keys(files).some((f) => f.startsWith('BinData/')), '그림 파일이 HWPX 안에');
    assert.match(strFromU8(files['Contents/section0.xml']!), /<hp:pic /);
  } finally {
    doc.free();
  }
  getPics(b.ydoc).get(key)!.set('w', 15000);
  sync();
  assert.equal(J<{ width: number }>(a.hwp.getPictureProperties(0, 1, 0)).width, 15000);
  getPics(a.ydoc).delete(key);
  sync();
  for (const p of [a, b]) assert.throws(() => p.hwp.getPictureProperties(0, 1, 0));
  assert.deepEqual(a.rec.verify(), []);
});

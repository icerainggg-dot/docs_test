// 표 구조 편집 연산 — Y 문서에 대한 연산이다. (rHWP 반영은 Reconciler 가 한다.)
// 행·열에 바뀌지 않는 id 를 주고, 새 칸은 빈 문단 리스트로 함께 만든다.

import type * as Y from 'yjs';
import { getLists, getTables, cellKey, parseTableKey, tableRows, tableCols, emptyCellList, newId } from './model.ts';

function table(ydoc: Y.Doc, tkey: string): { rows: Y.Array<string>; cols: Y.Array<string> } {
  const t = getTables(ydoc).get(tkey);
  const rows = t?.get('rows');
  const cols = t?.get('cols');
  if (!rows || !cols) throw new Error(`표 ${tkey} 가 없습니다.`);
  return { rows, cols };
}

/** 행 넣기. at: 새 행이 들어갈 자리 (0 = 맨 위). 새 행 id 를 돌려준다. */
export function insertRow(ydoc: Y.Doc, tkey: string, at: number): string {
  const { rows, cols } = table(ydoc, tkey);
  const { ownerId, ctrl } = parseTableKey(tkey);
  const id = newId('r');
  const lists = getLists(ydoc);
  ydoc.transact(() => {
    rows.insert(Math.max(0, Math.min(at, rows.length)), [id]);
    for (const col of cols.toArray()) {
      const key = cellKey(ownerId, ctrl, id, col);
      lists.set(key, emptyCellList(key));
    }
  });
  return id;
}

/** 열 넣기. at: 새 열이 들어갈 자리 (0 = 맨 왼쪽). 새 열 id 를 돌려준다. */
export function insertCol(ydoc: Y.Doc, tkey: string, at: number): string {
  const { rows, cols } = table(ydoc, tkey);
  const { ownerId, ctrl } = parseTableKey(tkey);
  const id = newId('k');
  const lists = getLists(ydoc);
  ydoc.transact(() => {
    cols.insert(Math.max(0, Math.min(at, cols.length)), [id]);
    for (const row of rows.toArray()) {
      const key = cellKey(ownerId, ctrl, row, id);
      lists.set(key, emptyCellList(key));
    }
  });
  return id;
}

/** 행 지우기 (마지막 하나는 지우지 않는다). 지웠으면 true. */
export function deleteRow(ydoc: Y.Doc, tkey: string, rowId: string): boolean {
  const { rows, cols } = table(ydoc, tkey);
  const idx = rows.toArray().indexOf(rowId);
  if (idx < 0 || rows.length <= 1) return false;
  const { ownerId, ctrl } = parseTableKey(tkey);
  const lists = getLists(ydoc);
  ydoc.transact(() => {
    rows.delete(idx, 1);
    for (const col of cols.toArray()) lists.delete(cellKey(ownerId, ctrl, rowId, col));
  });
  return true;
}

/** 열 지우기 (마지막 하나는 지우지 않는다). 지웠으면 true. */
export function deleteCol(ydoc: Y.Doc, tkey: string, colId: string): boolean {
  const { rows, cols } = table(ydoc, tkey);
  const idx = cols.toArray().indexOf(colId);
  if (idx < 0 || cols.length <= 1) return false;
  const { ownerId, ctrl } = parseTableKey(tkey);
  const lists = getLists(ydoc);
  ydoc.transact(() => {
    cols.delete(idx, 1);
    for (const row of rows.toArray()) lists.delete(cellKey(ownerId, ctrl, row, colId));
  });
  return true;
}

export { tableRows, tableCols };

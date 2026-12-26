// 표 편집 연산 — Y 문서에 대한 연산이다. (rHWP 반영은 Reconciler 가 한다.)
// 행·열에 바뀌지 않는 id 를 주고, 새 칸은 빈 문단 리스트로 함께 만든다.

import * as Y from 'yjs';
import {
  getLists,
  getPics,
  picKey,
  getTables,
  cellKey,
  tableKey,
  parseTableKey,
  tableArr,
  tableMap,
  tableRows,
  tableCols,
  tableMerges,
  tableYMap,
  mergeKey,
  emptyCellList,
  makePara,
  newId,
  paraId,
  paraText,
  paraCs,
  textDelta,
} from './model.ts';
import type { ParaList, TableYMap, MergeSpec } from './model.ts';

function table(ydoc: Y.Doc, tkey: string): { t: TableYMap; rows: Y.Array<string>; cols: Y.Array<string> } {
  const t = getTables(ydoc).get(tkey);
  const rows = t && tableArr(t, 'rows');
  const cols = t && tableArr(t, 'cols');
  if (!t || !rows || !cols) throw new Error(`표 ${tkey} 가 없습니다.`);
  return { t, rows, cols };
}

const merges = (t: TableYMap): Y.Map<{ r2: string; c2: string }> | undefined => tableMap<{ r2: string; c2: string }>(t, 'merges');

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

/** 행 지우기 (마지막 하나는 지우지 않는다). 지웠으면 true. 이 행에서 끝나는 합친 칸은 한 행 줄인다. */
export function deleteRow(ydoc: Y.Doc, tkey: string, rowId: string): boolean {
  const { t, rows, cols } = table(ydoc, tkey);
  const all = rows.toArray();
  const idx = all.indexOf(rowId);
  if (idx < 0 || rows.length <= 1) return false;
  const { ownerId, ctrl } = parseTableKey(tkey);
  const lists = getLists(ydoc);
  ydoc.transact(() => {
    const m = merges(t);
    for (const x of tableMerges(t) ?? []) if (x.r2 === rowId && x.r !== rowId) m?.set(mergeKey(x.r, x.c), { r2: all[idx - 1]!, c2: x.c2 });
    for (const x of tableMerges(t) ?? []) if (x.r === rowId) m?.delete(mergeKey(x.r, x.c));
    tableMap(t, 'heights')?.delete(rowId);
    rows.delete(idx, 1);
    for (const col of cols.toArray()) lists.delete(cellKey(ownerId, ctrl, rowId, col));
  });
  return true;
}

/** 열 지우기 (마지막 하나는 지우지 않는다). 지웠으면 true. 이 열에서 끝나는 합친 칸은 한 열 줄인다. */
export function deleteCol(ydoc: Y.Doc, tkey: string, colId: string): boolean {
  const { t, rows, cols } = table(ydoc, tkey);
  const all = cols.toArray();
  const idx = all.indexOf(colId);
  if (idx < 0 || cols.length <= 1) return false;
  const { ownerId, ctrl } = parseTableKey(tkey);
  const lists = getLists(ydoc);
  ydoc.transact(() => {
    const m = merges(t);
    for (const x of tableMerges(t) ?? []) if (x.c2 === colId && x.c !== colId) m?.set(mergeKey(x.r, x.c), { r2: x.r2, c2: all[idx - 1]! });
    for (const x of tableMerges(t) ?? []) if (x.c === colId) m?.delete(mergeKey(x.r, x.c));
    tableMap(t, 'widths')?.delete(colId);
    cols.delete(idx, 1);
    for (const row of rows.toArray()) lists.delete(cellKey(ownerId, ctrl, row, colId));
  });
  return true;
}

/** 합친 칸들을 행·열 번호로 (지금 표 기준) */
export function mergeRects(t: TableYMap): { spec: MergeSpec; r1: number; c1: number; r2: number; c2: number }[] {
  const rows = tableRows(t);
  const cols = tableCols(t);
  const out: { spec: MergeSpec; r1: number; c1: number; r2: number; c2: number }[] = [];
  for (const spec of tableMerges(t) ?? []) {
    const r1 = rows.indexOf(spec.r);
    const c1 = cols.indexOf(spec.c);
    if (r1 < 0 || c1 < 0) continue;
    const r2 = Math.max(r1, rows.indexOf(spec.r2));
    const c2 = Math.max(c1, cols.indexOf(spec.c2));
    if (r2 === r1 && c2 === c1) continue;
    out.push({ spec, r1, c1, r2, c2 });
  }
  return out;
}

/**
 * 칸 합치기 (행·열 번호, 끝 포함). 걸친 합친 칸까지 넓힌다.
 * 한글처럼 합쳐지는 칸들의 내용(빈 칸 제외)은 왼쪽 위 칸에 문단으로 이어 붙인다. 합친 범위를 돌려준다.
 */
export function mergeCells(ydoc: Y.Doc, tkey: string, r1: number, c1: number, r2: number, c2: number): { r1: number; c1: number; r2: number; c2: number } | null {
  const { t } = table(ydoc, tkey);
  const rows = tableRows(t);
  const cols = tableCols(t);
  let a = { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) };
  // 걸친 합친 칸까지 넓힌다.
  for (let grew = true; grew; ) {
    grew = false;
    for (const m of mergeRects(t)) {
      const hit = !(m.r2 < a.r1 || m.r1 > a.r2 || m.c2 < a.c1 || m.c1 > a.c2);
      const inside = m.r1 >= a.r1 && m.r2 <= a.r2 && m.c1 >= a.c1 && m.c2 <= a.c2;
      if (hit && !inside) {
        a = { r1: Math.min(a.r1, m.r1), c1: Math.min(a.c1, m.c1), r2: Math.max(a.r2, m.r2), c2: Math.max(a.c2, m.c2) };
        grew = true;
      }
    }
  }
  if (a.r1 === a.r2 && a.c1 === a.c2) return null;
  if (a.r2 >= rows.length || a.c2 >= cols.length) return null;
  const { ownerId, ctrl } = parseTableKey(tkey);
  const lists = getLists(ydoc);
  const m = merges(t)!;
  ydoc.transact(() => {
    for (const x of mergeRects(t)) if (x.r1 >= a.r1 && x.r2 <= a.r2 && x.c1 >= a.c1 && x.c2 <= a.c2) m.delete(mergeKey(x.spec.r, x.spec.c));
    const topKey = cellKey(ownerId, ctrl, rows[a.r1]!, cols[a.c1]!);
    let top = lists.get(topKey);
    if (!top) {
      top = emptyCellList(topKey);
      lists.set(topKey, top);
    }
    for (let r = a.r1; r <= a.r2; r++) {
      for (let c = a.c1; c <= a.c2; c++) {
        if (r === a.r1 && c === a.c1) continue;
        const key = cellKey(ownerId, ctrl, rows[r]!, cols[c]!);
        const l = lists.get(key);
        if (!l) continue;
        const paras = l.toArray();
        if (paras.some((p) => paraText(p).length > 0)) {
          top.push(paras.map((p) => makePara(newId('n'), paraCs(p), textDelta(paraText(p)))));
        }
        lists.delete(key);
      }
    }
    m.set(mergeKey(rows[a.r1]!, cols[a.c1]!), { r2: rows[a.r2]!, c2: cols[a.c2]! });
  });
  return a;
}

/** 합친 칸 나누기 (왼쪽 위 행·열 id). 다시 드러나는 칸은 빈 칸으로 만든다. 나눴으면 true. */
export function splitCell(ydoc: Y.Doc, tkey: string, rowId: string, colId: string): boolean {
  const { t } = table(ydoc, tkey);
  const rect = mergeRects(t).find((x) => x.spec.r === rowId && x.spec.c === colId);
  if (!rect) return false;
  const rows = tableRows(t);
  const cols = tableCols(t);
  const { ownerId, ctrl } = parseTableKey(tkey);
  const lists = getLists(ydoc);
  ydoc.transact(() => {
    merges(t)!.delete(mergeKey(rowId, colId));
    for (let r = rect.r1; r <= rect.r2; r++) {
      for (let c = rect.c1; c <= rect.c2; c++) {
        const key = cellKey(ownerId, ctrl, rows[r]!, cols[c]!);
        if (!lists.has(key)) lists.set(key, emptyCellList(key));
      }
    }
  });
  return true;
}

/** 열 너비·행 높이 정하기 (HWPUNIT, 1mm ≈ 283) */
export function setColWidth(ydoc: Y.Doc, tkey: string, colId: string, width: number): void {
  const { t } = table(ydoc, tkey);
  tableMap<number>(t, 'widths')?.set(colId, Math.round(width));
}

export function setRowHeight(ydoc: Y.Doc, tkey: string, rowId: string, height: number): void {
  const { t } = table(ydoc, tkey);
  tableMap<number>(t, 'heights')?.set(rowId, Math.round(height));
}

/** 칸 배경색을 덧입힌다 (#rrggbb, 'none' = 배경 없음, null = 원래대로). 칸은 왼쪽 위 (행id, 열id). */
export function setCellFill(ydoc: Y.Doc, tkey: string, cells: [string, string][], color: string | null): void {
  const { t } = table(ydoc, tkey);
  let fills = tableMap<string>(t, 'fills');
  if (!fills) {
    fills = new Y.Map<string>();
    t.set('fills', fills);
  }
  for (const [r, c] of cells) {
    if (color === null) fills.delete(mergeKey(r, c));
    else fills.set(mergeKey(r, c), color);
  }
}

/** 칸 테두리를 덧입힌다 (null = 원래대로) */
export function setCellBorder(ydoc: Y.Doc, tkey: string, cells: [string, string][], style: string | null): void {
  const { t } = table(ydoc, tkey);
  let borders = tableMap<string>(t, 'borders');
  if (!borders) {
    borders = new Y.Map<string>();
    t.set('borders', borders);
  }
  for (const [r, c] of cells) {
    if (style === null) borders.delete(mergeKey(r, c));
    else borders.set(mergeKey(r, c), style);
  }
}

/**
 * 그림 넣기: 본문 리스트의 idx 문단 뒤에 그림을 품을 빈 문단을 만들고 그림 정보를 둔다. 그림 열쇠를 돌려준다.
 * data 는 그림 파일 바이트, w·h 는 HWPUNIT, nw·nh 는 원본 픽셀 크기.
 */
export function insertPicture(ydoc: Y.Doc, body: ParaList, idx: number, pic: { data: Uint8Array; ext: string; w: number; h: number; nw: number; nh: number; desc: string }): string {
  const ownerId = newId('n');
  const key = picKey(ownerId);
  ydoc.transact(() => {
    body.insert(idx + 1, [makePara(ownerId, undefined)]);
    const m = new Y.Map<unknown>();
    for (const [k, v] of Object.entries(pic)) m.set(k, v);
    getPics(ydoc).set(key, m);
  });
  return key;
}

/**
 * 표 넣기: 본문 리스트의 idx 문단 뒤에 표를 품을 빈 문단을 만들고 그 문단에 rows×cols 표를 둔다.
 * 표 열쇠를 돌려준다.
 */
export function insertTable(ydoc: Y.Doc, body: ParaList, idx: number, rowCount: number, colCount: number): string {
  const ownerId = newId('n');
  const tkey = tableKey(ownerId, 0);
  const rows = Array.from({ length: rowCount }, () => newId('r'));
  const cols = Array.from({ length: colCount }, () => newId('k'));
  const lists = getLists(ydoc);
  ydoc.transact(() => {
    body.insert(idx + 1, [makePara(ownerId, undefined)]);
    getTables(ydoc).set(tkey, tableYMap(rows, cols));
    for (const r of rows) {
      for (const c of cols) {
        const key = cellKey(ownerId, 0, r, c);
        lists.set(key, emptyCellList(key));
      }
    }
  });
  return tkey;
}

/** 표 지우기: 표와 그 칸들을 없앤다. 표를 품었던 문단은 빈 문단으로 남는다. */
export function deleteTable(ydoc: Y.Doc, tkey: string): void {
  const { ownerId, ctrl } = parseTableKey(tkey);
  const prefix = `c|${ownerId}|${ctrl}|`;
  const lists = getLists(ydoc);
  ydoc.transact(() => {
    getTables(ydoc).delete(tkey);
    for (const key of [...lists.keys()]) if (key.startsWith(prefix)) lists.delete(key);
  });
}

export { tableRows, tableCols, paraId };

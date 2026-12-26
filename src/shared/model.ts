// 동시편집 데이터 모델 (Yjs).
//
//   ydoc.getMap('lists')  : Y.Map<listKey, Y.Array<Para>>   — 문단 리스트 (본문, 표 칸)
//   ydoc.getMap('tables') : Y.Map<tableKey, TableYMap>       — 표 구조 (행·열 id 순서)
//   Para                  : Y.Map { id: string, cs?: number, t: Y.Text }
//   TableYMap             : Y.Map { rows: Y.Array<string>, cols: Y.Array<string>,
//                                    merges: Y.Map<"<행id>|<열id>", {r2, c2}>   합친 칸 (왼쪽 위 → 오른쪽 아래)
//                                    widths: Y.Map<열id, number>, heights: Y.Map<행id, number> }  고친 크기 (HWPUNIT)
//
// listKey
//   - 본문 구역 : "s<구역번호>"
//   - 표 칸     : "c|<표를 품은 문단 id>|<컨트롤 번호>|<행 id>|<열 id>"  (병합 칸은 왼쪽 위 행·열)
// tableKey      : "t|<표를 품은 문단 id>|<컨트롤 번호>"
//
// 행·열 id 는 바뀌지 않는 이름표라서, 누가 행·열을 넣거나 지워도 다른 칸의 열쇠는 그대로다.
// 원본 표의 행·열은 "r<번호>", "k<번호>", 새로 넣은 것은 임의 문자열이다.
//
// Y.Text 의 글자 속성 (TextAttrs)
//   - cs            : 원본 문서의 글자모양(CharShape) 번호
//   - b, i, u, s, col : 동시편집 중에 덧입힌 서식(굵게/기울임/밑줄/취소선/글자색 #rrggbb)
//   - ff, fs        : 덧입힌 글꼴 이름, 글자 크기(HWPUNIT, 1pt = 100)
//   - sp            : 덧입힌 자간(%)
//   - va, hl, rt    : 덧입힌 위/아래첨자('sup'|'sub'|'none'), 형광펜 색(#rrggbb|'none'), 장평(%)
//
// 문단(Y.Map) 속성
//   - ind           : 덧입힌 첫 줄 들여쓰기(+)/내어쓰기(−) — rHWP indent 단위(화면 px × 150). 없으면 원본 그대로
//   - al, ls        : 덧입힌 정렬, 줄 간격(%)
//   - ml, mr, sb, sa: 덧입힌 왼쪽/오른쪽 여백, 문단 위/아래 간격 (indent 와 같은 단위, 1pt = 200)
//   - pb            : 문단 앞에서 쪽 나눔
//
// 표(TableYMap)의 fills : Y.Map<"<행id>|<열id>", "#rrggbb"|"none">  덧입힌 칸 배경색
//
// 문단 id 는 원본 문단이면 "<listKey>p<번호>", 새 칸의 첫 문단은 "<listKey>p0", 그 밖의 새 문단은 임의 문자열이다.

import * as Y from 'yjs';
import type { HwpDocument } from '@rhwp/core';
import { HwpAdapter, bodyRef, cellRef } from './hwp-adapter.ts';
import { PARA_KEYS, validParaAttr, BORDER_STYLES } from './hwp-adapter.ts';
import type { ListRef, ShapeRun, TextAttrs, ParaAttrs, BorderStyle } from './hwp-adapter.ts';

export const LISTS = 'lists';
export const TABLES = 'tables';

export type Para = Y.Map<string | number | Y.Text>;
export type ParaList = Y.Array<Para>;
export type Lists = Y.Map<ParaList>;
export type TableYMap = Y.Map<unknown>;

/** 합친 칸: 왼쪽 위 (r, c) 에서 오른쪽 아래 (r2, c2) 까지 (행·열 id) */
export interface MergeSpec {
  r: string;
  c: string;
  r2: string;
  c2: string;
}
export type Tables = Y.Map<TableYMap>;

/** Y.Text delta 의 글자 넣기 연산 */
export interface DeltaInsert {
  insert: string;
  attributes?: TextAttrs;
}

export type ListKey =
  | { type: 'body'; sec: number }
  | { type: 'cell'; ownerId: string; ctrl: number; rowId: string; colId: string }
  /** 예전 판의 칸 열쇠 (칸 번호) — 서버가 열 때 새 열쇠로 바꾼다 */
  | { type: 'legacy'; ownerId: string; ctrl: number; cell: number };

export const bodyKey = (sec: number): string => `s${sec}`;
export const tableKey = (ownerId: string, ctrl: number): string => `t|${ownerId}|${ctrl}`;
export const cellKey = (ownerId: string, ctrl: number, rowId: string, colId: string): string => `c|${ownerId}|${ctrl}|${rowId}|${colId}`;

export function parseKey(key: string): ListKey {
  if (key[0] === 's') return { type: 'body', sec: Number(key.slice(1)) };
  const parts = key.split('|');
  if (parts.length === 4) return { type: 'legacy', ownerId: parts[1] ?? '', ctrl: Number(parts[2]), cell: Number(parts[3]) };
  return { type: 'cell', ownerId: parts[1] ?? '', ctrl: Number(parts[2]), rowId: parts[3] ?? '', colId: parts[4] ?? '' };
}

export function parseTableKey(key: string): { ownerId: string; ctrl: number } {
  const [, ownerId = '', ctrl] = key.split('|');
  return { ownerId, ctrl: Number(ctrl) };
}

/** 칸 열쇠가 속한 표의 열쇠 */
export const tableOfCell = (key: string): string | null => {
  const k = parseKey(key);
  return k.type === 'cell' ? tableKey(k.ownerId, k.ctrl) : null;
};

export const isBodyKey = (key: string): boolean => key[0] === 's';

// ── 문단 읽기 ──

export const paraId = (p: Para): string => p.get('id') as string;
export const paraText = (p: Para): Y.Text => p.get('t') as Y.Text;
export const paraCs = (p: Para): number | undefined => p.get('cs') as number | undefined;
export const paraInd = (p: Para): number | undefined => p.get('ind') as number | undefined;

/** 문단에 덧입힌 문단 모양 (올바른 값만) */
export function paraAttrs(p: Para): ParaAttrs {
  const out: Record<string, unknown> = {};
  for (const k of PARA_KEYS) {
    const v = p.get(k);
    if (v !== undefined && validParaAttr(k, v)) out[k] = v;
  }
  return out as ParaAttrs;
}

/** Y.Text 의 delta 를 글자 넣기 연산 배열로 (글자가 아닌 것은 뺀다) */
export function textDelta(t: Y.Text): DeltaInsert[] {
  return (t.toDelta() as { insert: unknown; attributes?: TextAttrs }[]).filter(
    (op): op is DeltaInsert => typeof op.insert === 'string',
  );
}

export function newId(prefix = 'n'): string {
  const bytes = new Uint8Array(9);
  globalThis.crypto.getRandomValues(bytes);
  let s = prefix;
  for (const b of bytes) s += b.toString(36).padStart(2, '0');
  return s;
}

export const newParaId = (): string => newId('n');

export function makePara(id: string, cs: number | null | undefined, delta?: DeltaInsert[]): Para {
  const m: Para = new Y.Map();
  m.set('id', id);
  if (cs !== undefined && cs !== null) m.set('cs', cs);
  const t = new Y.Text();
  if (delta && delta.length) t.applyDelta(delta);
  m.set('t', t);
  return m;
}

/** 새 칸의 빈 문단 리스트 (첫 문단 id 는 정해져 있어 모든 참여자가 같은 것을 만든다) */
export function emptyCellList(key: string): ParaList {
  const arr: ParaList = new Y.Array();
  arr.push([makePara(`${key}p0`, undefined)]);
  return arr;
}

export const getLists = (ydoc: Y.Doc): Lists => ydoc.getMap<ParaList>(LISTS);

// 구역 설정: "page|<구역>" 편집 용지, "col|<구역>" 다단 수, "pnum|<구역>" 쪽 번호,
// "hdr|<구역>" / "ftr|<구역>" 머리말·꼬리말. 값은 JSON 이 아닌 일반 객체·수 (hwp-adapter 의 valid* 로 거른다)
export const SETTINGS = 'settings';
/** collectChanges 가 구역 설정이 바뀌었음을 알리는 열쇠 */
export const SETTINGS_KEY = '@settings';
export type SettingKind = 'page' | 'col' | 'pnum' | 'hdr' | 'ftr';
export const settingKey = (kind: SettingKind, sec: number): string => `${kind}|${sec}`;
export const getSettings = (ydoc: Y.Doc): Y.Map<unknown> => ydoc.getMap<unknown>(SETTINGS);

// 그림: "g|<그림을 품은 본문 문단 id>|0" → Y.Map { data: Uint8Array, ext, w, h (HWPUNIT), nw, nh (원본 px), desc }
export const PICS = 'pics';
export type PicYMap = Y.Map<unknown>;
export const getPics = (ydoc: Y.Doc): Y.Map<PicYMap> => ydoc.getMap<PicYMap>(PICS);
export const picKey = (ownerId: string): string => `g|${ownerId}|0`;
export const parsePicKey = (key: string): { ownerId: string; ctrl: number } => {
  const [, ownerId = '', ctrl = '0'] = key.split('|');
  return { ownerId, ctrl: Number(ctrl) };
};
export const getTables = (ydoc: Y.Doc): Tables => ydoc.getMap<TableYMap>(TABLES);

export const tableArr = (t: TableYMap, name: 'rows' | 'cols'): Y.Array<string> | undefined => t.get(name) as Y.Array<string> | undefined;
export const tableMap = <V>(t: TableYMap, name: 'merges' | 'widths' | 'heights' | 'fills' | 'borders'): Y.Map<V> | undefined => t.get(name) as Y.Map<V> | undefined;

/** 덧입힌 칸 테두리 ("행id|열id" → 테두리 모양) */
export function tableBorders(t: TableYMap): Map<string, BorderStyle> {
  const out = new Map<string, BorderStyle>();
  for (const [k, v] of tableMap<unknown>(t, 'borders') ?? []) if (typeof v === 'string' && (BORDER_STYLES as readonly string[]).includes(v)) out.set(k, v as BorderStyle);
  return out;
}

/** 덧입힌 칸 배경색 ("행id|열id" → #rrggbb 또는 'none') */
export function tableFills(t: TableYMap): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of tableMap<unknown>(t, 'fills') ?? []) if (typeof v === 'string' && (v === 'none' || /^#[0-9a-fA-F]{6}$/.test(v))) out.set(k, v);
  return out;
}

export function tableRows(t: TableYMap): string[] {
  return tableArr(t, 'rows')?.toArray() ?? [];
}

export function tableCols(t: TableYMap): string[] {
  return tableArr(t, 'cols')?.toArray() ?? [];
}

export const mergeKey = (r: string, c: string): string => `${r}|${c}`;

/** 표의 합친 칸 목록 (열쇠 순서 — 모든 참여자가 같은 순서로 따진다). merges 가 없으면 null (예전 판). */
export function tableMerges(t: TableYMap): MergeSpec[] | null {
  const m = tableMap<{ r2?: unknown; c2?: unknown }>(t, 'merges');
  if (!m) return null;
  const out: MergeSpec[] = [];
  for (const key of [...m.keys()].sort()) {
    const v = m.get(key);
    const [r, c] = key.split('|');
    if (!r || !c || typeof v?.r2 !== 'string' || typeof v?.c2 !== 'string') continue;
    out.push({ r, c, r2: v.r2, c2: v.c2 });
  }
  return out;
}

/** 고친 열 너비·행 높이 (HWPUNIT) */
export function tableSizes(t: TableYMap, name: 'widths' | 'heights'): Map<string, number> {
  const out = new Map<string, number>();
  for (const [k, v] of tableMap<unknown>(t, name) ?? []) if (typeof v === 'number' && Number.isFinite(v) && v > 0) out.set(k, v);
  return out;
}

/** Y.Array(문단 리스트)가 속한 listKey */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Y 의 모든 공유 타입을 받는다
export const keyOfList = (arr: Y.AbstractType<any>): string | null => arr._item?.parentSub ?? null;

export interface ScannedPara {
  id: string;
  text: string;
  runs: ShapeRun[];
  cs: number | undefined;
}

export interface ScannedList {
  key: string;
  paras: ScannedPara[];
}

export interface ScannedTable {
  key: string;
  rows: string[];
  cols: string[];
  merges: MergeSpec[];
}

export interface Scan {
  lists: ScannedList[];
  tables: ScannedTable[];
}

function scanParas(adapter: HwpAdapter, key: string, ref: ListRef): ScannedPara[] {
  const n = adapter.paraCount(ref);
  const paras: ScannedPara[] = [];
  for (let i = 0; i < n; i++) {
    const len = adapter.paraLen(ref, i);
    let cs: number | undefined;
    try {
      cs = adapter.charProps(ref, i, len).charShapeId;
    } catch {
      cs = undefined;
    }
    paras.push({ id: `${key}p${i}`, text: adapter.text(ref, i), runs: adapter.runs(ref, i), cs });
  }
  return paras;
}

/**
 * rHWP 문서를 훑어 편집 가능한 문단 리스트와 표를 모두 찾는다.
 * 서버의 초기 상태 만들기(seed)와 각 참여자의 대응표 초기화가 같은 결과를
 * 내야 하므로 순서와 id 가 결정적이다.
 */
export function scanDocument(adapter: HwpAdapter): Scan {
  const lists: ScannedList[] = [];
  const tables: ScannedTable[] = [];
  const secCount = adapter.sectionCount();
  for (let sec = 0; sec < secCount; sec++) {
    const key = bodyKey(sec);
    const ref = bodyRef(sec);
    const paras = scanParas(adapter, key, ref);
    lists.push({ key, paras });
    paras.forEach((para, i) => {
      const ctrls = adapter.controlCount(ref, i);
      for (let c = 0; c < ctrls; c++) {
        const dims = adapter.tableDims(sec, i, c);
        if (!dims) continue;
        const rows = Array.from({ length: dims.rowCount }, (_, r) => `r${r}`);
        const cols = Array.from({ length: dims.colCount }, (_, k) => `k${k}`);
        const merges: MergeSpec[] = [];
        tables.push({ key: tableKey(para.id, c), rows, cols, merges });
        for (let cell = 0; cell < dims.cellCount; cell++) {
          try {
            const info = adapter.cellInfo(sec, i, c, cell);
            if (info.rowSpan > 1 || info.colSpan > 1) {
              merges.push({ r: rows[info.row]!, c: cols[info.col]!, r2: rows[info.row + info.rowSpan - 1]!, c2: cols[info.col + info.colSpan - 1]! });
            }
            const ckey = cellKey(para.id, c, rows[info.row]!, cols[info.col]!);
            lists.push({ key: ckey, paras: scanParas(adapter, ckey, cellRef(sec, i, c, cell)) });
          } catch {
            // 읽을 수 없는 셀은 편집 대상에서 뺀다.
          }
        }
      }
    });
  }
  return { lists, tables };
}

export function runsToDelta(text: string, runs: ShapeRun[]): DeltaInsert[] {
  const delta: DeltaInsert[] = [];
  let pos = 0;
  for (const r of runs) {
    if (r.len <= 0) continue;
    delta.push({ insert: text.slice(pos, pos + r.len), attributes: { cs: r.cs } });
    pos += r.len;
  }
  if (pos < text.length) delta.push({ insert: text.slice(pos) });
  return delta;
}

export function mergesYMap(merges: MergeSpec[]): Y.Map<{ r2: string; c2: string }> {
  const m = new Y.Map<{ r2: string; c2: string }>();
  for (const x of merges) m.set(mergeKey(x.r, x.c), { r2: x.r2, c2: x.c2 });
  return m;
}

export function tableYMap(rows: string[], cols: string[], merges: MergeSpec[] = []): TableYMap {
  const t: TableYMap = new Y.Map();
  const r = new Y.Array<string>();
  r.push(rows);
  const c = new Y.Array<string>();
  c.push(cols);
  t.set('rows', r);
  t.set('cols', c);
  t.set('merges', mergesYMap(merges));
  t.set('widths', new Y.Map<number>());
  t.set('heights', new Y.Map<number>());
  t.set('fills', new Y.Map<string>());
  return t;
}

/** 원본 HWP/HWPX 문서로부터 Y 문서의 초기 상태를 만든다 (문서당 한 번, 서버에서). */
export function seedYDoc(ydoc: Y.Doc, hwpDoc: HwpDocument): Scan {
  const scan = scanDocument(new HwpAdapter(hwpDoc));
  ydoc.transact(() => {
    const lists = getLists(ydoc);
    for (const l of scan.lists) {
      const arr: ParaList = new Y.Array();
      lists.set(l.key, arr);
      arr.push(l.paras.map((p) => makePara(p.id, p.cs, runsToDelta(p.text, p.runs))));
    }
    const tables = getTables(ydoc);
    for (const t of scan.tables) tables.set(t.key, tableYMap(t.rows, t.cols, t.merges));
  }, 'seed');
  return scan;
}

/**
 * 예전 판(칸 번호 열쇠)으로 만든 Y 문서를 새 방식(행·열 id 열쇠)으로 바꾼다. 서버가 문서를 열 때 부른다.
 * 바꿨으면 true.
 */
export function needsUpgrade(ydoc: Y.Doc): boolean {
  if ([...getLists(ydoc).keys()].some((k) => parseKey(k).type === 'legacy')) return true;
  return [...getTables(ydoc).values()].some((t) => !t.get('merges') || !t.get('widths') || !t.get('heights'));
}

export function upgradeTables(ydoc: Y.Doc, hwpDoc: HwpDocument): boolean {
  if (!needsUpgrade(ydoc)) return false;
  const lists = getLists(ydoc);
  const legacy = [...lists.keys()].filter((k) => parseKey(k).type === 'legacy');
  const tables = getTables(ydoc);
  const scan = scanDocument(new HwpAdapter(hwpDoc));
  const adapter = new HwpAdapter(hwpDoc);
  ydoc.transact(() => {
    for (const t of scan.tables) if (!tables.has(t.key)) tables.set(t.key, tableYMap(t.rows, t.cols, t.merges));
    // 칸 합치기·크기 기록이 없던 판의 표: 원본의 합친 칸을 기록한다 (행·열 id 가 원본 그대로일 때만).
    for (const [key, t] of tables) {
      if (!t.get('merges')) {
        const orig = scan.tables.find((x) => x.key === key);
        const ids = new Set([...tableRows(t), ...tableCols(t)]);
        t.set('merges', mergesYMap((orig?.merges ?? []).filter((m) => ids.has(m.r) && ids.has(m.c) && ids.has(m.r2) && ids.has(m.c2))));
      }
      if (!t.get('widths')) t.set('widths', new Y.Map<number>());
      if (!t.get('heights')) t.set('heights', new Y.Map<number>());
    }
    // 원본 문단 id 로 원본 문단 번호를 찾는다 (예전 판은 표를 품은 문단을 원본 id 로만 가리켰다).
    const body = new Map<string, { sec: number; idx: number }>();
    for (const l of scan.lists) {
      const k = parseKey(l.key);
      if (k.type === 'body') l.paras.forEach((p, idx) => body.set(p.id, { sec: k.sec, idx }));
    }
    for (const key of legacy) {
      const k = parseKey(key);
      if (k.type !== 'legacy') continue;
      const at = body.get(k.ownerId);
      const old = lists.get(key);
      // 지우기 전에 내용을 읽어 둔다.
      const paras = old ? old.map((p) => ({ id: paraId(p), cs: paraCs(p), delta: textDelta(paraText(p)) })) : [];
      lists.delete(key);
      if (!at || !old) continue;
      let info;
      try {
        info = adapter.cellInfo(at.sec, at.idx, k.ctrl, k.cell);
      } catch {
        continue;
      }
      const nk = cellKey(k.ownerId, k.ctrl, `r${info.row}`, `k${info.col}`);
      const arr: ParaList = new Y.Array();
      arr.push(paras.map((p) => makePara(p.id.replace(key, nk), p.cs, p.delta)));
      lists.set(nk, arr);
    }
  }, 'upgrade');
  return true;
}

/** 리스트의 문단 텍스트를 문자열 배열로 (검증·시험용) */
export function listTexts(arr: ParaList): string[] {
  return arr.map((p) => paraText(p).toString());
}

// Y 문서(정본) → rHWP 문서 맞추기.
//
// 편집은 전부 Y 문서에 대한 연산으로 이루어지고, Reconciler 가 바뀐 문단만 골라
// rHWP 문서를 Y 상태와 같게 만든다. 연산을 재생하는 대신 "상태를 맞추는" 방식이라
// 실시간 편집, 늦게 들어온 참여자, 실행 취소, 서버의 저장 워커가 모두 같은 코드를 쓴다.
//
// rHWP 쪽에서 쓰는 연산은 네 가지뿐이다.
//   - 문단 안 글자 넣기/지우기
//   - 빈 문단 만들기
//   - 문단 지우기
//   - 글자모양 번호 복원 + 덧입힌 서식 적용
// 그래서 표·그림 같은 개체는 원래 문단에서 움직이지 않는다.

import type * as Y from 'yjs';
import type { HwpDocument } from '@rhwp/core';
import { HwpAdapter, bodyRef, cellRef, overlayToProps, OVERLAY_KEYS, paraToProps, validPageSetup, validPageNumber, validHeaderFooter, PIC_EXTS } from './hwp-adapter.ts';
import type { ListRef, TextAttrs, BorderStyle, PageSetup, PageNumber, HeaderFooter } from './hwp-adapter.ts';
import { getLists, getTables, getSettings, getPics, parsePicKey, SETTINGS_KEY, settingKey, scanDocument, parseKey, parseTableKey, isBodyKey, bodyKey, tableKey, cellKey, tableRows, tableCols, tableMerges, tableSizes, tableFills, tableBorders, mergeKey, paraId, paraText, paraCs, paraAttrs, textDelta } from './model.ts';
import type { DeltaInsert, Lists, Para, Tables } from './model.ts';

/** listKey → 바뀐 문단 id 들 (null 이면 리스트 전체) */
export type Changes = Map<string, Set<string> | null>;

/** 서식이 같은 글자 구간. k 는 서식 비교용 열쇠. */
export interface FmtRun {
  len: number;
  k: string;
}

interface AttrRun extends FmtRun {
  attrs: TextAttrs;
}

/** 표 안의 사각 범위 (행·열 번호, 끝 포함) */
interface Rect {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

const overlaps = (x: Rect, y: Rect): boolean => !(x.r2 < y.r1 || x.r1 > y.r2 || x.c2 < y.c1 || x.c1 > y.c2);

/** rHWP 표의 현재 모습: 행·열 id 순서 */
interface TableMirror {
  rows: string[];
  cols: string[];
}

/** rHWP 문서의 현재 모습: 문단 id 순서와 문단별 서식 구간 */
interface Mirror {
  ids: string[];
  fmt: Map<string, FmtRun[]>;
  /** 문단에 마지막으로 입힌 문단 모양 (Y 의 ind·al·ls … 를 JSON 으로) */
  pf?: Map<string, string>;
  /** 처음 문단 모양을 덧입히기 전의 문단 모양 번호 (덧입힌 값이 없어지면 되돌린다) */
  ps0?: Map<string, number>;
  /** 처음 문단 모양을 덧입히기 전의 스타일 번호 */
  st0?: Map<string, number>;
}

/** 칸이 다른 문단·표·그림이 아닌 리스트 열쇠인지 */
const isSpecialKey = (k: string): boolean => k.startsWith('t|') || k.startsWith('g|') || k === SETTINGS_KEY;

export type Diff =
  | { key: string; error: string }
  | { key: string; paragraphs: [number, number] }
  | { key: string; para: number; got: string; want: string };

const fmtKey = (a: TextAttrs): string => {
  let k = a.cs === undefined || a.cs === null ? '' : String(a.cs);
  for (const key of OVERLAY_KEYS) {
    const v = a[key];
    k += '|' + (v === undefined || v === null ? '' : String(v));
  }
  return k;
};

/** Y.Text delta → 병합된 서식 구간과 전체 텍스트 */
export function deltaToRuns(delta: DeltaInsert[]): { text: string; runs: AttrRun[] } {
  const runs: AttrRun[] = [];
  let text = '';
  for (const op of delta) {
    if (!op.insert.length) continue;
    const attrs = op.attributes || {};
    const k = fmtKey(attrs);
    text += op.insert;
    const last = runs[runs.length - 1];
    if (last && last.k === k) last.len += op.insert.length;
    else runs.push({ len: op.insert.length, k, attrs });
  }
  return { text, runs };
}

function commonRunPrefix(a: FmtRun[], b: FmtRun[]): number {
  let n = 0;
  for (let i = 0; i < a.length && i < b.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.k !== y.k) break;
    if (x.len !== y.len) return n + Math.min(x.len, y.len);
    n += x.len;
  }
  return n;
}

function commonRunSuffix(a: FmtRun[], b: FmtRun[]): number {
  let n = 0;
  for (let i = a.length - 1, j = b.length - 1; i >= 0 && j >= 0; i--, j--) {
    const x = a[i]!;
    const y = b[j]!;
    if (x.k !== y.k) break;
    if (x.len !== y.len) return n + Math.min(x.len, y.len);
    n += x.len;
  }
  return n;
}

const isHigh = (c: number): boolean => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff;

export class Reconciler {
  readonly adapter: HwpAdapter;
  readonly ydoc: Y.Doc;
  readonly lists: Lists;
  readonly tables: Tables;
  /** listKey → rHWP 문서의 현재 모습 */
  readonly mirror = new Map<string, Mirror>();
  /** tableKey → rHWP 표의 현재 행·열 id 순서 */
  readonly tableMirror = new Map<string, TableMirror>();
  readonly warnings: string[] = [];
  /** tableKey → (칸 열쇠 → 덧입힌 배경색·테두리 / 원래 테두리·배경 번호) */
  private readonly fillMirror = new Map<string, { applied: Map<string, string>; base: Map<string, number> }>();
  /** 그림 열쇠 → 입힌 크기 "w,h" */
  private readonly picMirror = new Map<string, string>();
  /** 구역 설정 열쇠 → 입힌 값(JSON) / 처음 값 */
  private readonly settingMirror = new Map<string, string>();
  private readonly settingBase = new Map<string, unknown>();
  /** tableKey → ("행,열" → 칸 번호). 표 구조가 바뀌면 지운다. */
  private readonly cellIndex = new Map<string, Map<string, number>>();

  /**
   * @param opts.savedFromY hwpDoc 이 이 Y 상태로 저장한 파일이면 true. 표의 행·열이 이미 Y 와 같으므로
   *   원본 번호(r0, k0 …) 대신 Y 의 행·열 id 를 붙인다 (저장 검사용).
   */
  constructor(hwpDoc: HwpDocument, ydoc: Y.Doc, opts: { savedFromY?: boolean } = {}) {
    this.adapter = new HwpAdapter(hwpDoc);
    this.ydoc = ydoc;
    this.lists = getLists(ydoc);
    this.tables = getTables(ydoc);
    const scan = scanDocument(this.adapter);
    const rename = new Map<string, string>();
    for (const t of scan.tables) {
      const ty = opts.savedFromY ? this.tables.get(t.key) : undefined;
      const rows = ty ? tableRows(ty) : [];
      const cols = ty ? tableCols(ty) : [];
      if (ty && rows.length === t.rows.length && cols.length === t.cols.length) {
        const { ownerId, ctrl } = parseTableKey(t.key);
        t.rows.forEach((r, i) => t.cols.forEach((c, j) => rename.set(cellKey(ownerId, ctrl, r, c), cellKey(ownerId, ctrl, rows[i]!, cols[j]!))));
        this.tableMirror.set(t.key, { rows, cols });
      } else {
        this.tableMirror.set(t.key, { rows: [...t.rows], cols: [...t.cols] });
      }
    }
    for (const l of scan.lists) {
      const fmt = new Map<string, FmtRun[]>();
      for (const p of l.paras) {
        fmt.set(p.id, p.runs.filter((r) => r.len > 0).map((r) => ({ len: r.len, k: fmtKey({ cs: r.cs }) })));
      }
      this.mirror.set(rename.get(l.key) ?? l.key, { ids: l.paras.map((p) => p.id), fmt });
    }
  }

  /** 표를 품은 본문 문단의 지금 위치 */
  private ownerPos(ownerId: string): { sec: number; idx: number } | null {
    for (const [bk, m] of this.mirror) {
      const b = parseKey(bk);
      if (b.type !== 'body') continue;
      const idx = m.ids.indexOf(ownerId);
      if (idx >= 0) return { sec: b.sec, idx };
    }
    return null;
  }

  /** 표의 ("행,열" → 칸 번호) */
  private cells(tkey: string): Map<string, number> | null {
    const hit = this.cellIndex.get(tkey);
    if (hit) return hit;
    const { ownerId, ctrl } = parseTableKey(tkey);
    const at = this.ownerPos(ownerId);
    const dims = at ? this.adapter.tableDims(at.sec, at.idx, ctrl) : null;
    if (!at || !dims) return null;
    const map = new Map<string, number>();
    for (let i = 0; i < dims.cellCount; i++) {
      const info = this.adapter.cellInfo(at.sec, at.idx, ctrl, i);
      map.set(`${info.row},${info.col}`, i);
    }
    this.cellIndex.set(tkey, map);
    return map;
  }

  /** listKey → rHWP 위치. 표를 품은 문단이나 칸이 없어졌으면 null. */
  ref(key: string): ListRef | null {
    const k = parseKey(key);
    if (k.type === 'body') return bodyRef(k.sec);
    if (k.type !== 'cell') return null;
    const tkey = tableKey(k.ownerId, k.ctrl);
    const tm = this.tableMirror.get(tkey);
    const at = this.ownerPos(k.ownerId);
    if (!tm || !at) return null;
    const row = tm.rows.indexOf(k.rowId);
    const col = tm.cols.indexOf(k.colId);
    if (row < 0 || col < 0) return null;
    const idx = this.cells(tkey)?.get(`${row},${col}`);
    return idx === undefined ? null : cellRef(at.sec, at.idx, k.ctrl, idx);
  }

  /** rHWP 칸 위치 → listKey (화면에서 누른 칸 찾기) */
  cellKeyAt(sec: number, ownerIdx: number, ctrl: number, cell: number): string | null {
    const ownerId = this.ids(bodyKey(sec))[ownerIdx];
    if (ownerId === undefined) return null;
    const tm = this.tableMirror.get(tableKey(ownerId, ctrl));
    if (!tm) return null;
    try {
      const info = this.adapter.cellInfo(sec, ownerIdx, ctrl, cell);
      const rowId = tm.rows[info.row];
      const colId = tm.cols[info.col];
      return rowId && colId ? cellKey(ownerId, ctrl, rowId, colId) : null;
    } catch {
      return null;
    }
  }

  ids(key: string): string[] {
    return this.mirror.get(key)?.ids ?? [];
  }

  indexOf(key: string, id: string): number {
    return this.ids(key).indexOf(id);
  }

  /** 모든 리스트를 Y 상태와 맞춘다 (처음 열 때, 저장 워커). */
  syncAll(): void {
    const changes: Changes = new Map();
    for (const key of this.tables.keys()) changes.set(key, null);
    for (const key of this.tableMirror.keys()) changes.set(key, null);
    for (const key of this.lists.keys()) changes.set(key, null);
    // Y 에서 지워졌지만 원본에는 있는 칸도 살핀다 (빈 칸으로 맞춘다).
    for (const key of this.mirror.keys()) changes.set(key, null);
    for (const key of getPics(this.ydoc).keys()) changes.set(key, null);
    for (const key of this.picMirror.keys()) changes.set(key, null);
    changes.set(SETTINGS_KEY, null);
    this.sync(changes);
  }

  /** @returns rHWP 문서가 바뀌었는지 */
  sync(changes: Changes): boolean {
    let touched = false;
    // 칸의 위치는 본문 문단 번호와 표 구조에 달려 있으므로 본문 → 표 구조 → 칸 차례로 맞춘다.
    // 표 구조를 맞추다 새로 생긴 칸은 changes 에 더해지므로 칸 목록은 그 뒤에 다시 읽는다.
    for (const key of [...changes.keys()].filter(isBodyKey)) {
      if (this.syncList(key, changes.get(key) ?? null)) touched = true;
    }
    for (const key of [...changes.keys()].filter((k) => k.startsWith('t|'))) {
      if (this.syncTable(key, changes)) touched = true;
    }
    for (const key of [...changes.keys()].filter((k) => k.startsWith('g|'))) {
      if (this.syncPicture(key)) touched = true;
    }
    if (changes.has(SETTINGS_KEY) && this.syncSettings()) touched = true;
    for (const key of [...changes.keys()].filter((k) => !isBodyKey(k) && !isSpecialKey(k))) {
      if (this.syncList(key, changes.get(key) ?? null)) touched = true;
    }
    return touched;
  }

  /** 그림을 Y 상태와 같게 (넣기·크기·지우기). 그림은 품은 문단의 첫 컨트롤이다. */
  private syncPicture(key: string): boolean {
    const pic = getPics(this.ydoc).get(key);
    const { ownerId, ctrl } = parsePicKey(key);
    const at = this.ownerPos(ownerId);
    const a = this.adapter;
    const have = this.picMirror.get(key);
    if (!pic) {
      if (have === undefined) return false;
      this.picMirror.delete(key);
      if (at && a.pictureSize(at.sec, at.idx, ctrl)) a.deletePicture(at.sec, at.idx, ctrl);
      return true;
    }
    if (!at) return false;
    const data = pic.get('data');
    const ext = String(pic.get('ext') ?? '').toLowerCase();
    const num = (k: string): number => (typeof pic.get(k) === 'number' ? Math.round(pic.get(k) as number) : 0);
    const w = num('w');
    const h = num('h');
    if (!(data instanceof Uint8Array) || !PIC_EXTS.includes(ext) || w <= 0 || h <= 0) {
      this.warnings.push(`그림 정보가 올바르지 않음: ${key}`);
      return false;
    }
    const want = `${w},${h}`;
    if (have === want) return false;
    if (have === undefined) {
      if (a.controlCount(bodyRef(at.sec), at.idx) > 0) return false; // 이미 다른 개체가 있다
      a.insertPicture(at.sec, at.idx, data, w, h, Math.max(1, num('nw')), Math.max(1, num('nh')), ext === 'jpeg' ? 'jpg' : ext, String(pic.get('desc') ?? ''));
    } else a.setPictureSize(at.sec, at.idx, ctrl, w, h);
    this.picMirror.set(key, want);
    return true;
  }

  /** 구역 설정의 처음 값 (아직 고친 적 없으면 지금 값을 읽는다) */
  originalSetting(key: string, read: () => unknown): unknown {
    return this.settingBase.has(key) ? this.settingBase.get(key) : read();
  }

  /** 구역 설정(편집 용지·다단·쪽 번호·머리말·꼬리말)을 Y 상태와 같게. 처음 값을 기억해 두었다가 설정이 없어지면 되돌린다. */
  private syncSettings(): boolean {
    const settings = getSettings(this.ydoc);
    const a = this.adapter;
    let touched = false;
    for (let sec = 0; sec < a.sectionCount(); sec++) {
      const apply = <T>(key: string, valid: (v: unknown) => v is T, read: () => unknown, write: (v: T) => void, restore?: (base: unknown) => void): void => {
        const raw = settings.get(key);
        const v = valid(raw) ? raw : undefined;
        const want = v === undefined ? '' : JSON.stringify(v);
        if ((this.settingMirror.get(key) ?? '') === want) return;
        if (!this.settingBase.has(key)) this.settingBase.set(key, read());
        try {
          if (v !== undefined) write(v);
          else if (restore) restore(this.settingBase.get(key));
          else write(this.settingBase.get(key) as T);
        } catch (e) {
          this.warnings.push(`${key} 설정을 입히지 못함: ${String(e)}`);
          return;
        }
        if (want) this.settingMirror.set(key, want);
        else this.settingMirror.delete(key);
        touched = true;
      };
      apply<PageSetup>(settingKey('page', sec), validPageSetup, () => a.pageSetup(sec), (v) => a.setPageSetup(sec, v));
      apply<number>(settingKey('col', sec), (v): v is number => v === 1 || v === 2 || v === 3, () => a.columns(sec), (v) => a.setColumns(sec, v));
      apply<PageNumber>(settingKey('pnum', sec), validPageNumber, () => a.pageNumber(sec), (v) => a.setPageNumber(sec, v));
      for (const header of [true, false]) {
        apply<HeaderFooter>(
          settingKey(header ? 'hdr' : 'ftr', sec),
          validHeaderFooter,
          () => a.headerFooter(sec, header),
          (v) => a.setHeaderFooter(sec, header, v),
          (base) => {
            const b = base as ReturnType<HwpAdapter['headerFooter']>;
            if (b.exists) a.setHeaderFooter(sec, header, { text: b.text, align: b.align });
            else if (a.headerFooter(sec, header).exists) a.deleteHeaderFooter(sec, header);
          },
        );
      }
    }
    return touched;
  }

  /** 표를 Y 상태와 같게 만든다 (넣기·지우기, 행·열, 합친 칸, 크기). 새로 생긴 칸은 changes 에 넣어 내용도 맞추게 한다. */
  private syncTable(tkey: string, changes: Changes): boolean {
    const ty = this.tables.get(tkey);
    const { ownerId, ctrl } = parseTableKey(tkey);
    const at = this.ownerPos(ownerId);
    const a = this.adapter;
    const prefix = `c|${ownerId}|${ctrl}|`;

    // 표 지우기
    if (!ty) {
      if (!this.tableMirror.has(tkey)) return false;
      if (at && a.tableDims(at.sec, at.idx, ctrl)) a.deleteTable(at.sec, at.idx, ctrl);
      for (const key of [...this.mirror.keys()]) if (key.startsWith(prefix)) this.mirror.delete(key);
      this.tableMirror.delete(tkey);
      this.cellIndex.delete(tkey);
      this.fillMirror.delete(tkey);
      return true;
    }
    if (!at) return false;
    let touched = false;
    let tm = this.tableMirror.get(tkey);

    // 덧입힌 칸 배경은 표 구조를 바꾸기 전에 원래대로 돌려 두고, 구조를 맞춘 뒤 다시 칠한다.
    // (행·열을 넣거나 칸을 나눌 때 rHWP 가 이웃 칸의 배경을 물려줄 수 있어, 언제 고쳤든 같은 결과가 되게 한다.)
    const fm = this.fillMirror.get(tkey) ?? { applied: new Map<string, string>(), base: new Map<string, number>() };
    this.fillMirror.set(tkey, fm);
    if (tm && fm.applied.size && a.tableDims(at.sec, at.idx, ctrl)) {
      const cells: { cellIdx: number; id: number }[] = [];
      for (const key of fm.applied.keys()) {
        const r = this.ref(key);
        const b = fm.base.get(key);
        if (r && b !== undefined) cells.push({ cellIdx: r.cell, id: b });
      }
      a.setCellBorderFill(at.sec, at.idx, ctrl, cells);
      fm.applied.clear();
      touched = true;
    }

    // 표 넣기: 표를 품을 빈 문단에 만든다.
    if (!tm) {
      const rows = tableRows(ty);
      const cols = tableCols(ty);
      if (!rows.length || !cols.length) return false;
      if (!a.tableDims(at.sec, at.idx, ctrl)) a.createTable(at.sec, at.idx, rows.length, cols.length);
      tm = { rows: [...rows], cols: [...cols] };
      this.tableMirror.set(tkey, tm);
      this.cellIndex.delete(tkey);
      touched = true;
    }
    if (!a.tableDims(at.sec, at.idx, ctrl)) return touched;
    const before = new Set([...this.mirror.keys()].filter((k) => k.startsWith(prefix)));

    // 행·열: 새것을 먼저 넣고(앞에 있는 이웃 뒤에), 없어진 것을 나중에 지운다. 그래야 표가 비지 않는다.
    // 모두가 동시에 남은 행을 다 지워 Y 쪽이 비면 rHWP 표에는 하나를 남긴다(표는 행·열이 하나는 있어야 한다).
    const apply = (cur: string[], want: string[], del: (i: number) => void, ins: (i: number, after: boolean) => void, what: string): void => {
      const wanted = new Set(want);
      let prev = -1; // 바로 앞 target 원소의 cur 위치
      for (const id of want) {
        const pos = cur.indexOf(id);
        if (pos >= 0) {
          prev = pos;
          continue;
        }
        if (prev < 0) {
          ins(0, false);
          cur.splice(0, 0, id);
          prev = 0;
        } else {
          ins(prev, true);
          cur.splice(prev + 1, 0, id);
          prev += 1;
        }
        touched = true;
        this.cellIndex.delete(tkey);
      }
      for (let i = cur.length - 1; i >= 0; i--) {
        if (wanted.has(cur[i]!) || cur.length === 1) continue;
        del(i);
        cur.splice(i, 1);
        touched = true;
        this.cellIndex.delete(tkey);
      }
      if (want.length && cur.join('|') !== want.join('|')) this.warnings.push(`표 ${what} 순서 불일치: ${tkey}`);
    };
    apply(tm.rows, tableRows(ty), (i) => a.deleteRow(at.sec, at.idx, ctrl, i), (i, below) => a.insertRow(at.sec, at.idx, ctrl, i, below), '행');
    apply(tm.cols, tableCols(ty), (i) => a.deleteCol(at.sec, at.idx, ctrl, i), (i, right) => a.insertCol(at.sec, at.idx, ctrl, i, right), '열');

    // 합친 칸: Y 의 목록(열쇠 순서, 겹치면 앞의 것만)과 rHWP 의 합친 칸을 맞춘다.
    const specs = tableMerges(ty);
    if (specs) {
      const want: Rect[] = [];
      for (const m of specs) {
        const r1 = tm.rows.indexOf(m.r);
        const c1 = tm.cols.indexOf(m.c);
        if (r1 < 0 || c1 < 0) continue;
        const r2 = Math.max(r1, tm.rows.indexOf(m.r2));
        const c2 = Math.max(c1, tm.cols.indexOf(m.c2));
        if (r2 === r1 && c2 === c1) continue;
        const rect = { r1, c1, r2, c2 };
        if (want.some((w) => overlaps(w, rect))) continue;
        want.push(rect);
      }
      const current = (): Rect[] => {
        const out: Rect[] = [];
        for (let i = 0; i < (a.tableDims(at.sec, at.idx, ctrl)?.cellCount ?? 0); i++) {
          const c = a.cellInfo(at.sec, at.idx, ctrl, i);
          if (c.rowSpan > 1 || c.colSpan > 1) out.push({ r1: c.row, c1: c.col, r2: c.row + c.rowSpan - 1, c2: c.col + c.colSpan - 1 });
        }
        return out;
      };
      const same = (x: Rect, y: Rect): boolean => x.r1 === y.r1 && x.c1 === y.c1 && x.r2 === y.r2 && x.c2 === y.c2;
      for (const cur of current()) {
        if (want.some((w) => same(w, cur))) continue;
        a.splitCell(at.sec, at.idx, ctrl, cur.r1, cur.c1);
        this.cellIndex.delete(tkey);
        touched = true;
      }
      for (const w of want) {
        if (current().some((c) => same(c, w))) continue;
        // 합칠 범위에 걸친 다른 합친 칸이 남아 있으면 먼저 나눈다.
        for (const c of current()) if (overlaps(c, w)) a.splitCell(at.sec, at.idx, ctrl, c.r1, c.c1);
        a.mergeCells(at.sec, at.idx, ctrl, w.r1, w.c1, w.r2, w.c2);
        this.cellIndex.delete(tkey);
        touched = true;
        // rHWP 는 합쳐진 칸들의 내용을 왼쪽 위 칸에 이어 붙인다. 왼쪽 위 칸을 원래 문단만 남기고, 내용은 Y 에서 다시 맞춘다.
        const topKey = cellKey(ownerId, ctrl, tm.rows[w.r1]!, tm.cols[w.c1]!);
        const m = this.mirror.get(topKey);
        const ref = this.ref(topKey);
        if (m && ref) {
          for (let i = a.paraCount(ref) - 1; i >= m.ids.length; i--) a.removePara(ref, i);
          changes.set(topKey, null);
        }
      }
    }

    // 칸 크기: Y 에 적힌 열 너비·행 높이로 맞춘다. 그 열(행)에 걸친 칸을 모두 같은 만큼 늘이거나 줄인다.
    const widths = tableSizes(ty, 'widths');
    const heights = tableSizes(ty, 'heights');
    if (widths.size || heights.size) {
      const dims = a.tableDims(at.sec, at.idx, ctrl);
      const cells = Array.from({ length: dims?.cellCount ?? 0 }, (_, i) => ({ i, ...a.cellInfo(at.sec, at.idx, ctrl, i), ...a.cellSize(at.sec, at.idx, ctrl, i) }));
      const delta = new Map<number, { cellIdx: number; widthDelta?: number; heightDelta?: number }>();
      const add = (i: number, k: 'widthDelta' | 'heightDelta', d: number): void => {
        const e = delta.get(i) ?? { cellIdx: i };
        e[k] = (e[k] ?? 0) + d;
        delta.set(i, e);
      };
      for (const [colId, w] of widths) {
        const c = tm.cols.indexOf(colId);
        const base = cells.find((x) => x.col === c && x.colSpan === 1);
        if (c < 0 || !base || Math.abs(base.width - w) < 3) continue;
        for (const x of cells) if (x.col <= c && c < x.col + x.colSpan) add(x.i, 'widthDelta', w - base.width);
      }
      for (const [rowId, h] of heights) {
        const r = tm.rows.indexOf(rowId);
        const base = cells.find((x) => x.row === r && x.rowSpan === 1);
        if (r < 0 || !base || Math.abs(base.height - h) < 3) continue;
        for (const x of cells) if (x.row <= r && r < x.row + x.rowSpan) add(x.i, 'heightDelta', h - base.height);
      }
      if (delta.size) {
        a.resizeCells(at.sec, at.idx, ctrl, [...delta.values()]);
        touched = true;
      }
    }

    // 칸 배경색·테두리
    const fills = tableFills(ty);
    const borders = tableBorders(ty);
    for (const rc of new Set([...fills.keys(), ...borders.keys()])) {
      const [r = '', c = ''] = rc.split('|');
      const key = cellKey(ownerId, ctrl, r, c);
      const ref = this.ref(key);
      if (!ref || mergeKey(r, c) !== rc) continue;
      if (!fm.base.has(key)) fm.base.set(key, a.cellBorderFill(at.sec, at.idx, ctrl, ref.cell));
      a.styleCell(at.sec, at.idx, ctrl, ref.cell, fills.get(rc), borders.get(rc) as BorderStyle | undefined);
      fm.applied.set(key, `${fills.get(rc) ?? ''}|${borders.get(rc) ?? ''}`);
      touched = true;
    }
    if (!touched) return false;

    // 칸 대응표 고치기: 없어진 칸은 지우고, 새 칸은 rHWP 쪽을 빈 문단 하나로 정리해 등록한 뒤 내용을 Y 에서 맞춘다.
    this.cellIndex.delete(tkey);
    const after = new Set(this.cellKeysOf(tkey));
    for (const key of before) if (!after.has(key)) this.mirror.delete(key);
    for (const key of after) {
      if (before.has(key)) continue;
      const ref = this.ref(key);
      if (ref) {
        for (let i = a.paraCount(ref) - 1; i >= 1; i--) a.removePara(ref, i);
        const len = a.paraLen(ref, 0);
        if (len) a.deleteText(ref, 0, 0, len);
      }
      const id = `${key}p0`;
      this.mirror.set(key, { ids: [id], fmt: new Map([[id, []]]) });
      changes.set(key, null);
    }
    return true;
  }

  /** rHWP 표의 지금 칸들의 열쇠 */
  private cellKeysOf(tkey: string): string[] {
    const tm = this.tableMirror.get(tkey);
    const cells = this.cells(tkey);
    if (!tm || !cells) return [];
    const { ownerId, ctrl } = parseTableKey(tkey);
    const out: string[] = [];
    for (const rc of cells.keys()) {
      const [r, c] = rc.split(',').map(Number) as [number, number];
      const rowId = tm.rows[r];
      const colId = tm.cols[c];
      if (rowId && colId) out.push(cellKey(ownerId, ctrl, rowId, colId));
    }
    return out;
  }

  private syncList(key: string, changedIds: Set<string> | null): boolean {
    const arr = this.lists.get(key);
    const m = this.mirror.get(key);
    if (!m) return false;
    const ref = this.ref(key);
    if (!ref) return false;
    if (!arr) {
      // 칸 목록이 지워졌는데 칸은 남아 있다(동시에 합치기·나누기를 할 때). 빈 칸으로 맞춘다.
      if (isBodyKey(key)) return false;
      const empty = m.ids.length === 1 && this.adapter.paraLen(ref, 0) === 0 && this.adapter.paraCount(ref) === 1;
      if (empty) return false;
      for (let i = this.adapter.paraCount(ref) - 1; i >= 1; i--) this.adapter.removePara(ref, i);
      const len = this.adapter.paraLen(ref, 0);
      if (len) this.adapter.deleteText(ref, 0, 0, len);
      const id = `${key}p0`;
      this.mirror.set(key, { ids: [id], fmt: new Map([[id, []]]) });
      return true;
    }
    const a = this.adapter;
    let touched = false;

    const paras = arr.toArray();
    const target = paras.map(paraId);
    const targetSet = new Set(target);
    const fresh = new Set<string>();

    // 1) 없어진 문단 지우기 (뒤에서부터)
    for (let i = m.ids.length - 1; i >= 0; i--) {
      const id = m.ids[i]!;
      if (targetSet.has(id)) continue;
      if (i === 0) {
        // 리스트의 첫 문단은 편집 규칙상 지워지지 않는다. 방어적으로 비우기만 한다.
        this.warnings.push(`첫 문단 삭제 요청 무시: ${key}`);
        continue;
      }
      a.removePara(ref, i);
      m.fmt.delete(id);
      m.pf?.delete(id);
      m.ps0?.delete(id);
      m.st0?.delete(id);
      m.ids.splice(i, 1);
      touched = true;
    }

    // 2) 새 문단 만들기
    const known = new Set(m.ids);
    for (let j = 0; j < target.length; j++) {
      const id = target[j]!;
      if (m.ids[j] === id) continue;
      if (known.has(id)) {
        // 순서 바뀜은 모델에 없는 연산이다.
        this.warnings.push(`문단 순서 불일치: ${key}`);
        break;
      }
      if (j === 0) {
        // 편집 규칙상 생기지 않는 경우(새 문단은 늘 기존 문단 뒤에 생긴다).
        this.warnings.push(`리스트 맨 앞 문단 삽입 무시: ${key}`);
        break;
      }
      a.insertParaAfter(ref, j - 1);
      m.ids.splice(j, 0, id);
      m.fmt.set(id, []);
      known.add(id);
      fresh.add(id);
      touched = true;
    }

    // 3) 문단 내용 맞추기
    for (let idx = 0; idx < target.length; idx++) {
      const id = target[idx]!;
      if (m.ids[idx] !== id) break; // 구조가 어긋났으면 더 진행하지 않는다.
      if (changedIds && !changedIds.has(id) && !fresh.has(id)) continue;
      if (fresh.has(id) && idx > 0) this.resetFreshShape(ref, idx, id, m.ids[idx - 1]!, m);
      if (this.syncPara(ref, idx, id, paras[idx]!, m)) touched = true;
      if (this.syncParaShape(ref, idx, id, paras[idx]!, m)) touched = true;
    }
    return touched;
  }

  /**
   * 새 문단은 rHWP 가 앞 문단의 모양을 물려 만들 수 있다. 앞 문단에 덧입힌 모양이 있으면
   * 새 문단은 앞 문단의 원래 모양(스타일 포함)에서 시작하게 해, 언제 만들었든(실시간이든 저장 때든) 같은 결과가 되게 한다.
   */
  private resetFreshShape(ref: ListRef, idx: number, id: string, prevId: string, m: Mirror): void {
    const base = m.ps0?.get(prevId);
    if (base === undefined) return;
    const st0 = m.st0?.get(prevId);
    if (st0 !== undefined && this.adapter.styleId(ref, idx) !== st0) this.adapter.applyStyle(ref, idx, st0);
    if (this.adapter.paraShapeId(ref, idx) !== base) this.adapter.setParaShapeId(ref, idx, base);
    m.ps0!.set(id, base);
    if (st0 !== undefined) (m.st0 ??= new Map()).set(id, st0);
  }

  /**
   * 문단에 덧입힌 모양(스타일, ind·al·ls·ml·mr·sb·sa·pb, 문단 머리)을 맞춘다.
   * 원래 모양(또는 고른 스타일의 모양)으로 되돌린 뒤 덧입힌 값을 한 번에 입힌다.
   */
  private syncParaShape(ref: ListRef, idx: number, id: string, para: Para, m: Mirror): boolean {
    const a = this.adapter;
    const attrs = paraAttrs(para);
    const props = paraToProps(attrs, (hd) => a.headId(hd));
    const st = attrs.st ?? undefined;
    const want = props || st !== undefined ? JSON.stringify([st ?? null, props]) : '';
    const have = m.pf?.get(id) ?? '';
    if (want === have) return false;
    m.pf ??= new Map();
    m.ps0 ??= new Map();
    m.st0 ??= new Map();
    if (!m.ps0.has(id)) {
      m.ps0.set(id, a.paraShapeId(ref, idx));
      m.st0.set(id, a.styleId(ref, idx));
    }
    const base = m.ps0.get(id)!;
    const st0 = m.st0.get(id) ?? 0;
    if (st !== undefined) a.applyStyle(ref, idx, st);
    else {
      if (a.styleId(ref, idx) !== st0) a.applyStyle(ref, idx, st0);
      if (a.paraShapeId(ref, idx) !== base) a.setParaShapeId(ref, idx, base);
    }
    if (props) a.applyParaFormat(ref, idx, props);
    if (want) m.pf.set(id, want);
    else m.pf.delete(id);
    return true;
  }

  private syncPara(ref: ListRef, idx: number, id: string, para: Para, m: Mirror): boolean {
    const a = this.adapter;
    const { text: next, runs } = deltaToRuns(textDelta(paraText(para)));
    const cur = a.text(ref, idx);
    const baseCs = paraCs(para);
    let touched = false;

    // 글자: 공통 머리/꼬리를 뺀 가운데만 바꾼다.
    let tp = next.length;
    let ts = next.length;
    if (cur !== next) {
      const max = Math.min(cur.length, next.length);
      let p = 0;
      while (p < max && cur.charCodeAt(p) === next.charCodeAt(p)) p++;
      if (p > 0 && isHigh(cur.charCodeAt(p - 1))) p--;
      let s = 0;
      while (s < max - p && cur.charCodeAt(cur.length - 1 - s) === next.charCodeAt(next.length - 1 - s)) s++;
      if (s > 0 && isLow(next.charCodeAt(next.length - s))) s--;
      const del = cur.length - p - s;
      if (del > 0) a.deleteText(ref, idx, p, del);
      const ins = next.slice(p, next.length - s);
      if (ins) a.insertText(ref, idx, p, ins);
      tp = p;
      ts = s;
      touched = true;
    }

    // 서식: 글자나 서식이 달라진 범위에만 글자모양을 다시 입힌다.
    const prev = m.fmt.get(id) || [];
    const start = Math.min(tp, commonRunPrefix(prev, runs));
    const end = next.length - Math.min(ts, commonRunSuffix(prev, runs));
    if (start < end) {
      let pos = 0;
      for (const r of runs) {
        const rs = Math.max(pos, start);
        const re = Math.min(pos + r.len, end);
        pos += r.len;
        if (rs >= re) continue;
        // 글자모양 번호가 빠진 글자는 문단의 기본 글자모양을 쓴다 (결과가 Y 상태만으로 정해지도록).
        const cs = r.attrs.cs ?? baseCs;
        if (cs !== undefined && cs !== null) a.setShape(ref, idx, rs, re, cs);
        const props = overlayToProps(r.attrs);
        if (props) a.applyFormat(ref, idx, rs, re, props);
        touched = true;
      }
    }
    m.fmt.set(id, runs.map((r) => ({ len: r.len, k: r.k })));
    return touched;
  }

  /** rHWP 문서의 글자가 Y 상태와 같은지 확인한다. 다른 곳의 목록을 돌려준다. */
  verify(): Diff[] {
    const diffs: Diff[] = [];
    for (const [key, arr] of this.lists) {
      const ref = this.ref(key);
      if (!ref || !this.mirror.has(key)) continue;
      const want = arr.map((p) => paraText(p).toString());
      let n: number;
      try {
        n = this.adapter.paraCount(ref);
      } catch (e) {
        diffs.push({ key, error: String(e) });
        continue;
      }
      if (n !== want.length) {
        diffs.push({ key, paragraphs: [n, want.length] });
        continue;
      }
      want.forEach((w, i) => {
        const got = this.adapter.text(ref, i);
        if (got !== w) diffs.push({ key, para: i, got, want: w });
      });
    }
    return diffs;
  }
}

/**
 * Y 문서의 변경을 모아 Reconciler 에 넘길 형태로 만든다.
 * observeDeep 이벤트 → Map<listKey, Set<paraId>>
 */
export function collectChanges(events: Y.YEvent<Y.AbstractType<unknown>>[], into: Changes = new Map()): Changes {
  const first = events[0];
  if (!first) return into;
  const lists = getLists(first.transaction.doc);
  const tables = getTables(first.transaction.doc);
  const settings = getSettings(first.transaction.doc);
  const pics = getPics(first.transaction.doc);
  for (const ev of events) {
    let t: Y.AbstractType<unknown> | null = ev.target;
    if (t === settings) {
      into.set(SETTINGS_KEY, null);
      continue;
    }
    // 그림이 바뀜: 그림 열쇠를 넣는다.
    let pu: Y.AbstractType<unknown> | null = t;
    while (pu && pu.parent && pu.parent !== pics) pu = pu.parent as Y.AbstractType<unknown>;
    if (t === pics || (pu && pu.parent === pics)) {
      if (t === pics) for (const key of ev.keys.keys()) into.set(key, null);
      else if (pu!._item?.parentSub) into.set(pu!._item.parentSub, null);
      continue;
    }
    // 표 구조가 바뀜: 표 열쇠를 넣는다.
    let up: Y.AbstractType<unknown> | null = t;
    while (up && up.parent && up.parent !== tables) up = up.parent as Y.AbstractType<unknown>;
    if (t === tables || (up && up.parent === tables)) {
      if (t === tables) for (const key of ev.keys.keys()) into.set(key, null);
      else {
        const key = up!._item?.parentSub;
        if (key) into.set(key, null);
      }
      continue;
    }
    if (t === lists) {
      // 리스트 자체가 생기거나 없어짐
      for (const key of ev.keys.keys()) into.set(key, null);
      continue;
    }
    // 대상에서 위로 올라가며 문단 리스트(lists 의 바로 아래)를 찾는다.
    let below: Y.AbstractType<unknown> | null = null;
    while (t && t.parent !== lists) {
      below = t;
      t = t.parent as Y.AbstractType<unknown> | null;
    }
    if (!t) continue;
    const key = t._item?.parentSub;
    if (!key) continue;
    if (into.has(key) && into.get(key) === null) continue;
    let set = into.get(key);
    if (!set) into.set(key, (set = new Set()));
    // below 는 문단(Y.Map)이거나 그 안의 Y.Text 다.
    if (below) {
      const para = (below.parent === t ? below : below.parent) as Para | null;
      const id = para?.get('id');
      if (typeof id === 'string') set.add(id);
    }
  }
  return into;
}

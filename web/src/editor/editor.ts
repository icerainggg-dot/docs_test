// 편집기 핵심: 선택 영역, 편집 명령, 한글 조합, 원격 변경 반영.
// 화면 그리기는 view.ts, 키보드·마우스는 input.ts 가 맡는다.

import * as Y from 'yjs';
import type { HwpDocument } from '@rhwp/core';
import { Reconciler, collectChanges } from '../../../src/shared/reconciler.ts';
import type { Changes } from '../../../src/shared/reconciler.ts';
import { getSettings, getPics, picKey, settingKey } from '../../../src/shared/model.ts';
import type { PicYMap, SettingKind } from '../../../src/shared/model.ts';
import { getLists, getTables, keyOfList, bodyKey, isBodyKey, paraId, paraText, paraAttrs, parseKey, tableKey, cellKey, tableRows, tableCols, emptyCellList } from '../../../src/shared/model.ts';
import type { Tables } from '../../../src/shared/model.ts';
import * as tops from '../../../src/shared/table-ops.ts';
import type { Lists, ParaList } from '../../../src/shared/model.ts';
import { validOverlay, validParaAttr, FONT_SIZE_MIN, FONT_SIZE_MAX, SPACING_MIN, SPACING_MAX, RATIO_MIN, RATIO_MAX, INDENT_LIMIT, indentFromPx, OVERLAY_KEYS, PARA_KEYS, PARA_UNITS_PER_PT, LINE_SPACING_MIN, LINE_SPACING_MAX } from '../../../src/shared/hwp-adapter.ts';
import type { HwpAdapter, HitResult, OverlayKey, TextAttrs, ListRef, ParaAttrs, ParaKey, Align, PageSetup, PageNumber, HeaderFooter, BorderStyle } from '../../../src/shared/hwp-adapter.ts';
import { validPageSetup, validPageNumber, validHeaderFooter, BULLETS, MAX_LEVEL, PIC_EXTS, PIC_MAX_BYTES, BORDER_STYLES } from '../../../src/shared/hwp-adapter.ts';
import type { DeltaInsert } from '../../../src/shared/model.ts';
import * as ops from '../../../src/shared/ops.ts';

const { LOCAL } = ops;
const NONE = 0xffffffff;
const COMPOSE_DEFER_MAX_MS = 2000;

/** 글자 크기 목록 (pt) — 도구 모음과 크게/작게 단계 */
export const ALIGN_NAMES: Record<Align, string> = { justify: '양쪽', left: '왼쪽', center: '가운데', right: '오른쪽', distribute: '배분', split: '나눔' };

export const SIZE_CHOICES = [8, 9, 10, 10.5, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32, 36, 40, 48, 60, 72];

/** 편집 위치: 어느 리스트의 몇째 문단, 몇째 글자 */
export interface EdPos {
  key: string;
  idx: number;
  off: number;
  /** 문단 id (알고 있으면) */
  id?: string;
}

export interface FormatState {
  b: boolean;
  i: boolean;
  u: boolean;
  s: boolean;
  /** 글꼴 이름 (모르면 '') */
  font: string;
  /** 글자 크기 pt (모르면 0) */
  size: number;
  /** 글자 색 #rrggbb */
  color: string;
  /** 위첨자·아래첨자 */
  sup: boolean;
  sub: boolean;
  /** 형광펜 색 (#rrggbb, 없으면 '') */
  hl: string;
  /** 장평 %, 자간 % */
  ratio: number;
  spacing: number;
}

/** 문단 모양 (도구 모음·대화상자 표시용, 길이는 pt) */
export interface ParaState {
  align: Align;
  /** 줄 간격 % (비율이 아니면 0) */
  lineSpacing: number;
  left: number;
  right: number;
  /** 첫 줄: + 들여쓰기, − 내어쓰기 */
  indent: number;
  before: number;
  after: number;
  pageBreak: boolean;
}

/** 찾은 자리 */
export interface Match {
  key: string;
  idx: number;
  from: number;
  to: number;
}

export interface FindOptions {
  caseSensitive?: boolean;
}

/** 편집기 안 복사본 (서식 있는 붙여넣기) */
export interface RichClip {
  text: string;
  paras: DeltaInsert[][];
  doc: string;
}

export interface Selection {
  anchor: EdPos;
  head: EdPos;
  start: EdPos;
  end: EdPos;
  collapsed: boolean;
}

/** rHWP 쪽 위치 */
export interface HwpPos {
  ref: ListRef;
  idx: number;
  off: number;
}

export interface User {
  name: string;
  color: string;
}

export interface Peer {
  clientId: number;
  me: boolean;
  user: User;
  sel: { head: EdPos; start: EdPos; end: EdPos } | null;
}

/** 다른 참여자에게 알리는 내 상태 */
interface AwarenessState {
  user?: User;
  sel?: { a: unknown; h: unknown };
}

/** y-protocols Awareness 중 편집기가 쓰는 부분 */
export interface AwarenessLike {
  clientID: number;
  getStates(): Map<number, Record<string, unknown>>;
  setLocalStateField(field: string, value: unknown): void;
  on(event: 'change', fn: () => void): void;
  off(event: 'change', fn: () => void): void;
}

export type EditorEvent = 'doc' | 'selection' | 'awareness' | 'notice';

interface Composition {
  start: Y.RelativePosition;
  len: number;
  attrs: TextAttrs;
}

export class Editor {
  readonly hwp: HwpDocument;
  readonly ydoc: Y.Doc;
  readonly awareness: AwarenessLike;
  readonly lists: Lists;
  readonly tables: Tables;
  readonly settings: Y.Map<unknown>;
  readonly pics: Y.Map<PicYMap>;
  readonly rec: Reconciler;
  readonly adapter: HwpAdapter;
  readonly undoManager: Y.UndoManager;
  /** rHWP 문서가 바뀔 때마다 올라간다 (쪽 다시 그리기 판단용) */
  rev = 0;
  /** 고른 표 칸 범위 (행·열 번호, 끝 포함). 칸 합치기에 쓴다. */
  cellSel: { tkey: string; r1: number; c1: number; r2: number; c2: number } | null = null;
  /** 보기 권한: 커서와 선택은 되지만 고칠 수 없다 (서버도 편집을 받지 않는다) */
  readOnly = false;
  /** 고른 글자 없이 커서만 있을 때 고른 서식. 다음에 입력하는 글자에 입힌다(커서를 옮기면 사라짐). */
  pending: TextAttrs | null = null;
  /** 잠깐 띄울 안내 (예: "자간 -3%"). 'notice' 이벤트와 함께 바뀐다. */
  notice = '';
  /** 문서 id (서식 있는 붙여넣기에서 같은 문서인지 가린다) */
  docId = '';
  /** 셀 블록(F5): 0 없음, 1 블록 이동, 2 블록 넓히기 */
  blockMode: 0 | 1 | 2 = 0;
  /** 모양 복사(Alt+C)로 담아 둔 모양 */
  shapeClip: { attrs: TextAttrs; para: ParaAttrs } | null = null;
  private blockAnchor: { r: number; c: number } | null = null;
  private blockHead: { r: number; c: number } | null = null;

  private sel: { anchor: Y.RelativePosition; head: Y.RelativePosition } | null = null;
  private lastHead: EdPos | null = null;
  private preferredX = -1;
  private composition: Composition | null = null;
  private pendingRemote: Changes = new Map();
  private deferTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<(type: EditorEvent) => void>();
  private readonly onDeep: (events: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction) => void;
  private readonly onAwareness: () => void;

  constructor({ hwp, ydoc, awareness, user }: { hwp: HwpDocument; ydoc: Y.Doc; awareness: AwarenessLike; user: User }) {
    this.hwp = hwp;
    this.ydoc = ydoc;
    this.awareness = awareness;
    this.lists = getLists(ydoc);
    this.tables = getTables(ydoc);
    this.rec = new Reconciler(hwp, ydoc);
    this.rec.syncAll();
    this.adapter = this.rec.adapter;

    this.settings = getSettings(ydoc);
    this.pics = getPics(ydoc);
    this.undoManager = new Y.UndoManager([this.lists, this.tables, this.settings, this.pics], { trackedOrigins: new Set([LOCAL]), captureTimeout: 600 });

    this.onDeep = (events, tr) => this.handleChanges(events, tr);
    this.lists.observeDeep(this.onDeep);
    this.tables.observeDeep(this.onDeep);
    this.settings.observeDeep(this.onDeep);
    this.pics.observeDeep(this.onDeep);
    this.onAwareness = () => this.emit('awareness');
    awareness.on('change', this.onAwareness);
    awareness.setLocalStateField('user', user);

    this.setCaret(this.firstPos());
  }

  destroy(): void {
    this.lists.unobserveDeep(this.onDeep);
    this.tables.unobserveDeep(this.onDeep);
    this.settings.unobserveDeep(this.onDeep);
    this.pics.unobserveDeep(this.onDeep);
    this.awareness.off('change', this.onAwareness);
    this.undoManager.destroy();
    if (this.deferTimer) clearTimeout(this.deferTimer);
  }

  on(fn: (type: EditorEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(type: EditorEvent): void {
    for (const fn of this.listeners) fn(type);
  }

  // ── Y 변경 → rHWP ──────────────────────────────────────────

  private handleChanges(events: Y.YEvent<Y.AbstractType<unknown>>[], tr: Y.Transaction): void {
    if (tr.local) {
      // 내 편집(실행 취소 포함)은 바로 반영한다. 같은 리스트에 미뤄 둔 원격 변경도 함께.
      const changes = collectChanges(events);
      for (const [key, ids] of changes) {
        if (!this.pendingRemote.has(key)) continue;
        const pend = this.pendingRemote.get(key);
        if (ids === null || !pend) changes.set(key, null);
        else for (const id of pend) ids.add(id);
        this.pendingRemote.delete(key);
      }
      this.apply(changes);
      return;
    }
    collectChanges(events, this.pendingRemote);
    if (this.composition) {
      // 한글 조합 중에는 다른 사람의 변경을 잠시 미뤘다가 조합이 끝나면 반영한다.
      this.deferTimer ??= setTimeout(() => this.flushRemote(), COMPOSE_DEFER_MAX_MS);
      return;
    }
    this.flushRemote();
  }

  private flushRemote(): void {
    if (this.deferTimer) clearTimeout(this.deferTimer);
    this.deferTimer = null;
    if (!this.pendingRemote.size) return;
    const changes = this.pendingRemote;
    this.pendingRemote = new Map();
    this.apply(changes);
  }

  private apply(changes: Changes): void {
    try {
      if (this.rec.sync(changes)) this.rev++;
    } catch (e) {
      console.error('문서 반영 실패', e);
    }
    this.emit('doc');
  }

  // ── 위치 ───────────────────────────────────────────────────

  firstPos(): EdPos {
    return { key: bodyKey(0), idx: 0, off: 0 };
  }

  list(key: string): ParaList {
    const l = this.lists.get(key);
    if (!l) throw new Error(`문단 리스트 ${key} 이(가) 없습니다.`);
    return l;
  }

  private text(key: string, idx: number): Y.Text {
    const p = this.list(key).get(idx);
    if (!p) throw new RangeError(`문단 ${key}#${idx} 이(가) 없습니다.`);
    return paraText(p);
  }

  textLen(key: string, idx: number): number {
    return this.text(key, idx).length;
  }

  private toRel(pos: EdPos, assoc = 0): Y.RelativePosition {
    const t = this.text(pos.key, pos.idx);
    return Y.createRelativePositionFromTypeIndex(t, Math.min(pos.off, t.length), assoc);
  }

  fromRel(rel: Y.RelativePosition | null | undefined): EdPos | null {
    if (!rel) return null;
    const abs = Y.createAbsolutePositionFromRelativePosition(rel, this.ydoc);
    if (!abs) return null;
    const text = abs.type;
    const para = text.parent;
    const list = para?.parent;
    if (!para || !list || text._item?.deleted || para._item?.deleted || list._item?.deleted) return null;
    const key = keyOfList(list);
    if (!key || this.lists.get(key) !== list) return null;
    let idx = 0;
    for (const p of this.list(key)) {
      if (p === para) return { key, idx, off: abs.index, id: paraId(p) };
      idx++;
    }
    return null;
  }

  /** 현재 선택 영역. 가리키던 문단이 없어졌으면 가까운 곳으로 옮긴다. */
  selection(): Selection {
    let head = this.fromRel(this.sel?.head);
    let anchor = this.fromRel(this.sel?.anchor);
    if (!head) {
      const last = this.lastHead;
      if (last && this.lists.has(last.key)) {
        const idx = Math.min(last.idx, this.list(last.key).length - 1);
        head = { key: last.key, idx, off: Math.min(last.off, this.textLen(last.key, idx)) };
      } else {
        head = this.firstPos();
      }
      anchor = head;
      this.sel = { anchor: this.toRel(head), head: this.toRel(head) };
    }
    if (!anchor || anchor.key !== head.key) anchor = head;
    this.lastHead = head;
    const forward = anchor.idx < head.idx || (anchor.idx === head.idx && anchor.off <= head.off);
    const [start, end] = forward ? [anchor, head] : [head, anchor];
    return { anchor, head, start, end, collapsed: anchor.idx === head.idx && anchor.off === head.off };
  }

  setSelection(anchor: EdPos, head: EdPos, { keepX = false }: { keepX?: boolean } = {}): void {
    if (anchor.key !== head.key) anchor = head;
    this.cellSel = null;
    this.blockMode = 0;
    this.pending = null;
    this.sel = { anchor: this.toRel(anchor), head: this.toRel(head) };
    this.lastHead = head;
    if (!keepX) this.preferredX = -1;
    this.publishSelection();
    this.emit('selection');
  }

  setCaret(pos: EdPos, opts?: { keepX?: boolean }): void {
    this.setSelection(pos, pos, opts);
  }

  moveHead(pos: EdPos, extend: boolean, opts?: { keepX?: boolean }): void {
    if (extend) {
      const { anchor } = this.selection();
      if (anchor.key !== pos.key) {
        // 같은 표의 다른 칸까지 끌면 칸 범위를 고른다 (칸 합치기용). 그 밖에는 한 리스트 안에서만 고른다.
        this.selectCells(anchor.key, pos.key);
        return;
      }
      this.setSelection(anchor, pos, opts);
    } else {
      this.setCaret(pos, opts);
    }
  }

  private publishSelection(): void {
    if (!this.sel) return;
    this.awareness.setLocalStateField('sel', {
      a: Y.relativePositionToJSON(this.sel.anchor),
      h: Y.relativePositionToJSON(this.sel.head),
    });
  }

  /** rHWP 쪽 위치(리스트 참조 + 문단 번호). 아직 반영되지 않은 문단이면 null. */
  hwpPos(pos: EdPos): HwpPos | null {
    const ref = this.rec.ref(pos.key);
    if (!ref) return null;
    const p = this.lists.get(pos.key)?.get(pos.idx);
    const id = pos.id ?? (p ? paraId(p) : undefined);
    if (id === undefined) return null;
    const idx = this.rec.indexOf(pos.key, id);
    if (idx < 0) return null;
    return { ref, idx, off: Math.min(pos.off, this.adapter.paraLen(ref, idx)) };
  }

  /** hitTest·moveVertical 결과 → 편집 위치 */
  posFromHit(h: HitResult | null): EdPos | null {
    if (!h || h.sectionIndex === undefined) return null;
    let key: string;
    let idx: number;
    const inCell = h.parentParaIndex !== undefined && h.parentParaIndex !== null && h.parentParaIndex !== NONE;
    if (inCell) {
      if (h.cellPath && h.cellPath.length > 1) return null; // 표 안의 표는 아직 편집하지 않는다
      if (h.controlIndex === undefined || h.cellIndex === undefined) return null;
      const found = this.rec.cellKeyAt(h.sectionIndex, h.parentParaIndex!, h.controlIndex, h.cellIndex);
      if (!found) return null;
      key = found;
      idx = h.cellParaIndex ?? 0;
      // 동시에 넣은 행과 열이 만나는 칸은 아직 문단 리스트가 없다. 처음 누를 때 만든다.
      if (!this.lists.has(key) && !this.readOnly) this.ydoc.transact(() => this.lists.set(key, emptyCellList(key)), 'cell-init');
    } else {
      key = bodyKey(h.sectionIndex);
      idx = h.paragraphIndex;
    }
    const id = this.rec.ids(key)[idx];
    const list = this.lists.get(key);
    if (!list || id === undefined) return null;
    let yIdx = 0;
    for (const p of list) {
      if (paraId(p) === id) {
        return { key, idx: yIdx, off: Math.min(h.charOffset ?? 0, paraText(p).length), id };
      }
      yIdx++;
    }
    return null;
  }

  canRemove(key: string, idx: number): boolean {
    if (!isBodyKey(key)) return true;
    const hp = this.hwpPos({ key, idx, off: 0 });
    if (!hp) return false;
    return this.adapter.controlCount(hp.ref, hp.idx) === 0; // 표·그림을 품은 문단은 지우지 않는다
  }

  // ── 편집 명령 ───────────────────────────────────────────────

  private transact<T>(fn: () => T): T {
    let result!: T;
    this.ydoc.transact(() => {
      result = fn();
    }, LOCAL);
    return result;
  }

  private deleteSelectionIn(s: Selection): ops.Pos {
    const list = this.list(s.start.key);
    return ops.deleteRange(list, s.start.idx, s.start.off, s.end.idx, s.end.off, (i) => this.canRemove(s.start.key, i));
  }

  type(text: string): void {
    if (!text || this.readOnly) return;
    const s = this.selection();
    const key = s.start.key;
    const list = this.list(key);
    const pending = this.pending;
    const p = this.transact(() => {
      const at = s.collapsed ? s.start : this.deleteSelectionIn(s);
      const para = list.get(at.idx);
      const attrs = pending && para ? { ...ops.attrsAt(para, at.off), ...pending } : undefined;
      return ops.insertLines(list, at.idx, at.off, text, attrs);
    });
    this.setCaret({ key, ...p });
  }

  enter(): void {
    if (this.readOnly) return;
    const s = this.selection();
    const key = s.start.key;
    const list = this.list(key);
    const p = this.transact(() => {
      const at = s.collapsed ? s.start : this.deleteSelectionIn(s);
      return ops.splitPara(list, at.idx, at.off);
    });
    this.setCaret({ key, ...p });
  }

  deleteSelection(): boolean {
    const s = this.selection();
    if (s.collapsed || this.readOnly) return false;
    const p = this.transact(() => this.deleteSelectionIn(s));
    this.setCaret({ key: s.start.key, ...p });
    return true;
  }

  backspace(): void {
    if (this.readOnly) return;
    if (this.deleteSelection()) return;
    const { head } = this.selection();
    const list = this.list(head.key);
    if (head.off > 0) {
      const str = this.text(head.key, head.idx).toString();
      const c = str.charCodeAt(head.off - 1);
      const n = head.off > 1 && c >= 0xdc00 && c <= 0xdfff ? 2 : 1;
      this.transact(() => ops.deleteRange(list, head.idx, head.off - n, head.idx, head.off));
      this.setCaret({ key: head.key, idx: head.idx, off: head.off - n });
    } else if (head.idx > 0 && this.canRemove(head.key, head.idx)) {
      const p = this.transact(() => ops.mergeWithPrev(list, head.idx));
      this.setCaret({ key: head.key, ...p });
    }
  }

  del(): void {
    if (this.readOnly) return;
    if (this.deleteSelection()) return;
    const { head } = this.selection();
    const list = this.list(head.key);
    const str = this.text(head.key, head.idx).toString();
    if (head.off < str.length) {
      const c = str.charCodeAt(head.off);
      const n = c >= 0xd800 && c <= 0xdbff && head.off + 1 < str.length ? 2 : 1;
      this.transact(() => ops.deleteRange(list, head.idx, head.off, head.idx, head.off + n));
      this.setCaret(head);
    } else if (head.idx < list.length - 1 && this.canRemove(head.key, head.idx + 1)) {
      this.transact(() => ops.mergeWithPrev(list, head.idx + 1));
      this.setCaret(head);
    }
  }

  /**
   * 서식을 입힌다. 글자를 골랐으면 그 글자에, 표 칸들을 골랐으면 그 칸들의 모든 글자에,
   * 커서만 있으면 다음에 입력할 글자에. 고칠 수 없으면 false.
   */
  applyAttrs(attrs: TextAttrs): boolean {
    if (this.readOnly) return false;
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'cs' ? !(v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 0)) : v !== null && !validOverlay(k as OverlayKey, v)) return false;
    }
    const cs = this.cellSel;
    if (cs) {
      const keys = this.cellKeysIn(cs);
      this.undoManager.stopCapturing(); // 서식 변경은 앞선 입력과 따로 실행 취소되게 한다
      this.transact(() => {
        for (const key of keys) {
          const list = this.lists.get(key);
          if (list?.length) ops.formatRange(list, 0, 0, list.length - 1, this.textLen(key, list.length - 1), attrs);
        }
      });
      this.undoManager.stopCapturing();
      this.emit('selection');
      return true;
    }
    const s = this.selection();
    if (s.collapsed) {
      this.pending = { ...this.pending, ...attrs };
      this.emit('selection');
      return true;
    }
    const list = this.list(s.start.key);
    this.undoManager.stopCapturing();
    this.transact(() => ops.formatRange(list, s.start.idx, s.start.off, s.end.idx, s.end.off, attrs));
    this.undoManager.stopCapturing();
    this.emit('selection');
    return true;
  }

  /** 고른 칸 범위 안의 칸 열쇠들 (합친 칸은 왼쪽 위 칸 하나) */
  private cellKeysIn(cs: NonNullable<Editor['cellSel']>): string[] {
    const t = this.tables.get(cs.tkey);
    if (!t) return [];
    const [, ownerId = '', ctrl] = cs.tkey.split('|');
    const rows = tableRows(t);
    const cols = tableCols(t);
    const keys: string[] = [];
    for (let r = cs.r1; r <= cs.r2; r++) {
      for (let c = cs.c1; c <= cs.c2; c++) {
        const key = cellKey(ownerId, Number(ctrl), rows[r]!, cols[c]!);
        if (this.lists.has(key)) keys.push(key);
      }
    }
    return keys;
  }

  /** 덧입힌 서식 켬/끔. 예: toggleFormat('b') */
  toggleFormat(attr: 'b' | 'i' | 'u' | 's'): boolean {
    if (this.readOnly) return false;
    return this.applyAttrs({ [attr]: !this.formatState()[attr] });
  }

  /** 글자 색 (#rrggbb) */
  setColor(color: string): boolean {
    return this.applyAttrs({ col: color.toLowerCase() });
  }

  /** 글꼴 이름 */
  setFont(name: string): boolean {
    return this.applyAttrs({ ff: name.trim() });
  }

  /** 글자 크기 (pt, 0.1pt 단위로 반올림) */
  setFontSize(pt: number): boolean {
    if (!Number.isFinite(pt)) return false;
    return this.applyAttrs({ fs: Math.round(pt * 10) * 10 });
  }

  private say(msg: string): void {
    this.notice = msg;
    this.emit('notice');
  }

  private fail(msg: string): string {
    this.say(msg);
    return msg;
  }

  /** rHWP 가 그리는 자간(sp)·장평(rt) % — 리스트 key 의 문단 idx, 글자 c */
  private charNumberAt(kind: 'sp' | 'rt', key: string, idx: number, c: number): number {
    const dflt = kind === 'sp' ? 0 : 100;
    const hp = this.hwpPos({ key, idx, off: c });
    if (!hp) return dflt;
    try {
      const len = this.adapter.paraLen(hp.ref, hp.idx);
      const cp = this.adapter.charProps(hp.ref, hp.idx, Math.min(hp.off, Math.max(0, len - 1)));
      return (kind === 'sp' ? cp.spacings : cp.ratios)?.[0] ?? dflt;
    } catch {
      return dflt;
    }
  }

  /** 자간을 delta(%) 만큼 (한/글 Alt+Shift+N / Alt+Shift+W). */
  adjustSpacing(delta: number): boolean {
    return this.adjustCharNumber('sp', delta);
  }

  /**
   * 자간·장평을 delta(%) 만큼.
   * 고른 글자(또는 고른 표 칸들)는 글자마다 지금 값에서 더하고 빼며, 고른 것이 없으면 다음에 입력할 글자에.
   */
  private adjustCharNumber(kind: 'sp' | 'rt', delta: number): boolean {
    if (this.readOnly) return false;
    const [lo, hi, name] = kind === 'sp' ? [SPACING_MIN, SPACING_MAX, '자간'] : [RATIO_MIN, RATIO_MAX, '장평'];
    const clamp = (v: number): number => Math.max(lo, Math.min(hi, Math.round(v)));
    // 바꿀 구간: [리스트, 문단, 시작, 끝]
    const spans: [string, number, number, number][] = [];
    const cs = this.cellSel;
    const s = this.selection();
    if (cs) {
      for (const key of this.cellKeysIn(cs)) {
        const list = this.list(key);
        for (let i = 0; i < list.length; i++) spans.push([key, i, 0, this.textLen(key, i)]);
      }
    } else if (!s.collapsed) {
      for (let i = s.start.idx; i <= s.end.idx; i++) {
        spans.push([s.start.key, i, i === s.start.idx ? s.start.off : 0, i === s.end.idx ? s.end.off : this.textLen(s.start.key, i)]);
      }
    } else {
      const cur = this.pending?.[kind] ?? this.charNumberAt(kind, s.head.key, s.head.idx, Math.max(0, s.head.off - 1));
      const next = clamp(cur + delta);
      this.pending = { ...this.pending, [kind]: next };
      this.emit('selection');
      this.say(`${name} ${next}% (다음에 입력할 글자)`);
      return true;
    }
    // 글자 모양 구간마다 지금 값을 읽고, 그 값에서 더하고 뺀다 (섞인 값도 차이를 유지).
    const edits: [string, number, number, number, number][] = [];
    for (const [key, idx, from, to] of spans) {
      if (to <= from) continue;
      let pos = 0;
      for (const op of ops.textDeltaOf(this.list(key), idx)) {
        const a = Math.max(pos, from);
        const b = Math.min(pos + op.insert.length, to);
        pos += op.insert.length;
        if (a >= b) continue;
        edits.push([key, idx, a, b, clamp(this.charNumberAt(kind, key, idx, a) + delta)]);
      }
    }
    if (!edits.length) return false;
    this.undoManager.stopCapturing();
    this.transact(() => {
      for (const [key, idx, a, b, v] of edits) ops.formatRange(this.list(key), idx, a, idx, b, { [kind]: v });
    });
    this.undoManager.stopCapturing();
    this.emit('selection');
    const vals = [...new Set(edits.map((e) => e[4]))];
    this.say(vals.length === 1 ? `${name} ${vals[0]}%` : `${name} ${delta > 0 ? '+' : ''}${delta}% (${Math.min(...vals)}~${Math.max(...vals)}%)`);
    return true;
  }

  /**
   * 한/글 Shift+Tab: 커서 자리에 맞춰 문단 내어쓰기 — 둘째 줄부터 커서 위치에서 시작한다.
   * 고칠 수 없으면 이유를, 되면 null.
   */
  hangingIndentAtCaret(): string | null {
    if (this.readOnly) return this.fail('보기 권한으로는 고칠 수 없습니다.');
    const { head } = this.selection();
    const hp = this.hwpPos(head);
    if (!hp) return this.fail('이 자리에서는 내어쓰기를 할 수 없습니다.');
    let px: number;
    try {
      const caret = this.adapter.cursorRect(hp.ref, hp.idx, hp.off);
      const first = this.adapter.cursorRect(hp.ref, hp.idx, 0);
      px = Math.max(0, caret.x - first.x);
    } catch {
      return this.fail('이 자리에서는 내어쓰기를 할 수 없습니다.');
    }
    const indent = -Math.min(INDENT_LIMIT, indentFromPx(px));
    this.setIndentAt(head, indent);
    this.say(indent ? `내어쓰기 ${(px * 25.4 / 96).toFixed(1)}mm — 다음 줄을 커서 위치에 맞춤` : '내어쓰기 없앰');
    return null;
  }

  /** 내어쓰기를 없앤다 — 다음 줄을 첫 줄 시작에 맞춘다 (Alt+Shift+Tab) */
  clearHangingIndent(): string | null {
    if (this.readOnly) return this.fail('보기 권한으로는 고칠 수 없습니다.');
    const { head } = this.selection();
    if (!this.hwpPos(head)) return this.fail('이 자리에서는 내어쓰기를 풀 수 없습니다.');
    this.setIndentAt(head, 0);
    this.say('내어쓰기 없앰');
    return null;
  }

  private setIndentAt(pos: EdPos, indent: number): void {
    const list = this.list(pos.key);
    this.undoManager.stopCapturing();
    this.transact(() => ops.setIndent(list, pos.idx, indent));
    this.undoManager.stopCapturing();
    this.emit('selection');
  }

  /** 글자 크기를 목록의 다음(1)/이전(-1) 크기로. 목록 밖이면 1pt 씩. (Ctrl+] / Ctrl+[) */
  stepFontSize(d: 1 | -1): boolean {
    const cur = this.formatState().size || 10;
    const next = d > 0 ? (SIZE_CHOICES.find((x) => x > cur + 0.01) ?? cur + 1) : ([...SIZE_CHOICES].reverse().find((x) => x < cur - 0.01) ?? cur - 1);
    return this.setFontSize(Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, next)));
  }

  /** 선택 영역(없으면 커서 앞 글자)의 서식 상태 (도구 모음 표시용) */
  formatState(): FormatState {
    const s = this.selection();
    // 칸들을 골랐으면 첫 칸의 처음 글자를 본다.
    const first = this.cellSel ? this.cellKeysIn(this.cellSel)[0] : undefined;
    const key = first ?? s.start.key;
    const list = this.list(key);
    const ranged = !first && !s.collapsed;
    const pos: EdPos = first ? { key, idx: 0, off: 0 } : ranged ? s.start : s.head;
    const at = (attr: 'b' | 'i' | 'u' | 's'): boolean => {
      if (this.pending?.[attr] !== undefined && this.pending[attr] !== null) return this.pending[attr] === true;
      if (ranged) return ops.rangeHasAttr(list, s.start.idx, s.start.off, s.end.idx, s.end.off, attr, true);
      const p = list.get(pos.idx);
      return p ? ops.attrsAt(p, pos.off)[attr] === true : false;
    };
    // 글꼴·크기·색은 rHWP 가 실제로 그리는 값 (원본 글자모양 + 덧입힌 서식)
    let font = '';
    let size = 0;
    let color = '#000000';
    let sup = false;
    let sub = false;
    let hl = '';
    let ratio = 100;
    let spacing = 0;
    const hp = this.hwpPos(pos);
    if (hp) {
      try {
        const len = this.adapter.paraLen(hp.ref, hp.idx);
        // 커서 자리에서는 앞 글자의 서식을 따른다 (입력하면 그 서식이 되므로).
        const off = ranged || first ? hp.off : Math.max(0, hp.off - 1);
        const cp = this.adapter.charProps(hp.ref, hp.idx, Math.min(off, Math.max(0, len - 1)));
        font = cp.fontFamily;
        size = cp.fontSize / 100;
        color = cp.textColor;
        sup = cp.superscript;
        sub = cp.subscript;
        hl = cp.shadeColor && cp.shadeColor.toLowerCase() !== '#ffffff' ? cp.shadeColor : '';
        ratio = cp.ratios?.[0] ?? 100;
        spacing = cp.spacings?.[0] ?? 0;
      } catch {
        /* 아직 반영되지 않은 문단 */
      }
    }
    const pd = this.pending;
    return {
      b: at('b'),
      i: at('i'),
      u: at('u'),
      s: at('s'),
      font: pd?.ff ?? font,
      size: pd?.fs ? pd.fs / 100 : size,
      color: pd?.col ?? color,
      sup: pd?.va ? pd.va === 'sup' : sup,
      sub: pd?.va ? pd.va === 'sub' : sub,
      hl: pd?.hl ? (pd.hl === 'none' ? '' : pd.hl) : hl,
      ratio: pd?.rt ?? ratio,
      spacing: pd?.sp ?? spacing,
    };
  }

  undo(): void {
    if (this.readOnly) return;
    this.undoManager.undo();
    this.emit('selection');
  }

  redo(): void {
    if (this.readOnly) return;
    this.undoManager.redo();
    this.emit('selection');
  }

  selectedText(): string {
    const s = this.selection();
    if (s.collapsed) return '';
    return ops.rangeText(this.list(s.start.key), s.start.idx, s.start.off, s.end.idx, s.end.off);
  }

  selectAll(): void {
    const { head } = this.selection();
    const last = this.list(head.key).length - 1;
    this.setSelection({ key: head.key, idx: 0, off: 0 }, { key: head.key, idx: last, off: this.textLen(head.key, last) });
  }

  selectWord(): void {
    const { head } = this.selection();
    const str = this.text(head.key, head.idx).toString();
    const isWord = (ch: string | undefined): boolean => ch !== undefined && !/\s/.test(ch);
    let a = head.off;
    let b = head.off;
    while (a > 0 && isWord(str[a - 1])) a--;
    while (b < str.length && isWord(str[b])) b++;
    if (a === b) return;
    this.setSelection({ key: head.key, idx: head.idx, off: a }, { key: head.key, idx: head.idx, off: b });
  }

  // ── 한글(IME) 조합 ──────────────────────────────────────────

  beginComposition(): void {
    if (this.readOnly) return;
    this.deleteSelection();
    const { head } = this.selection();
    const p = this.list(head.key).get(head.idx);
    this.composition = {
      start: this.toRel(head, -1),
      len: 0,
      attrs: { ...(p ? ops.attrsAt(p, head.off) : {}), ...this.pending },
    };
  }

  updateComposition(text: string): void {
    const c = this.composition;
    if (!c) return;
    const p = this.fromRel(c.start);
    if (!p) return;
    const clean = text.replace(/[\u0000-\u001f]/g, '');
    this.transact(() => {
      const t = this.text(p.key, p.idx);
      const del = Math.min(c.len, t.length - p.off);
      if (del > 0) t.delete(p.off, del);
      if (clean) t.insert(p.off, clean, { ...c.attrs });
    });
    c.len = clean.length;
    this.setCaret({ key: p.key, idx: p.idx, off: p.off + clean.length });
  }

  endComposition(text?: string): void {
    if (!this.composition) return;
    this.updateComposition(text ?? '');
    this.composition = null;
    this.undoManager.stopCapturing();
    this.flushRemote();
    this.emit('selection');
  }

  /** 조합 중인 글자의 범위 (밑줄 표시용) */
  compositionRange(): { key: string; idx: number; id?: string; from: number; to: number } | null {
    const c = this.composition;
    if (!c || !c.len) return null;
    const p = this.fromRel(c.start);
    return p ? { key: p.key, idx: p.idx, id: p.id, from: p.off, to: p.off + c.len } : null;
  }

  // ── 커서 이동 ───────────────────────────────────────────────

  moveChar(dir: -1 | 1, extend: boolean): void {
    const s = this.selection();
    if (!extend && !s.collapsed) return this.setCaret(dir < 0 ? s.start : s.end);
    const { head } = s;
    const list = this.list(head.key);
    let { idx, off } = head;
    const len = this.textLen(head.key, idx);
    if (dir < 0) {
      if (off > 0) off--;
      else if (idx > 0) off = this.textLen(head.key, --idx);
    } else if (off < len) off++;
    else if (idx < list.length - 1) {
      idx++;
      off = 0;
    }
    this.moveHead({ key: head.key, idx, off }, extend);
  }

  moveLine(delta: -1 | 1, extend: boolean): void {
    const { head } = this.selection();
    const hp = this.hwpPos(head);
    if (!hp) return;
    let r: HitResult;
    try {
      r = this.adapter.moveVertical(hp.ref, hp.idx, hp.off, delta, this.preferredX);
    } catch {
      return;
    }
    const pos = this.posFromHit(r);
    if (!pos) return;
    const x = r.preferredX ?? -1;
    this.moveHead(pos, extend, { keepX: true });
    this.preferredX = x;
  }

  moveLineEdge(toEnd: boolean, extend: boolean): void {
    const { head } = this.selection();
    const hp = this.hwpPos(head);
    if (!hp) return;
    let off = toEnd ? this.textLen(head.key, head.idx) : 0;
    try {
      const li = this.adapter.lineInfo(hp.ref, hp.idx, hp.off);
      off = toEnd ? li.charEnd : li.charStart;
      // 줄 끝이 다음 줄의 시작과 같은 자리(자동 줄바꿈)면 한 글자 앞에 둔다.
      if (toEnd && li.lineIndex < li.lineCount - 1 && off > li.charStart) off--;
    } catch {
      /* 문단 처음/끝으로 */
    }
    this.moveHead({ key: head.key, idx: head.idx, off }, extend);
  }

  moveDocEdge(toEnd: boolean, extend: boolean): void {
    const { head } = this.selection();
    const key = extend ? head.key : bodyKey(toEnd ? this.adapter.sectionCount() - 1 : 0);
    const idx = toEnd ? this.list(key).length - 1 : 0;
    this.moveHead({ key, idx, off: toEnd ? this.textLen(key, idx) : 0 }, extend);
  }

  // ── 표 ──────────────────────────────────────────────────────

  /** 커서가 표 칸 안에 있으면 그 표와 칸 정보 */
  tableContext(): { tkey: string; rowId: string; colId: string; row: number; col: number; rowSpan: number; colSpan: number; rows: string[]; cols: string[] } | null {
    const { head } = this.selection();
    const k = parseKey(head.key);
    if (k.type !== 'cell') return null;
    const tkey = tableKey(k.ownerId, k.ctrl);
    const t = this.tables.get(tkey);
    const ref = this.rec.ref(head.key);
    if (!t || !ref) return null;
    const info = this.adapter.cellInfo(ref.sec, ref.parent, ref.ctrl, ref.cell);
    return { tkey, rowId: k.rowId, colId: k.colId, ...info, rows: tableRows(t), cols: tableCols(t) };
  }

  /** 두 칸 열쇠가 같은 표에 있으면 그 사이 칸들을 고른다. */
  private selectCells(fromKey: string, toKey: string): void {
    const a = parseKey(fromKey);
    const b = parseKey(toKey);
    if (a.type !== 'cell' || b.type !== 'cell' || a.ownerId !== b.ownerId || a.ctrl !== b.ctrl) return;
    const tkey = tableKey(a.ownerId, a.ctrl);
    const t = this.tables.get(tkey);
    if (!t) return;
    const rows = tableRows(t);
    const cols = tableCols(t);
    // 합친 칸은 오른쪽 아래 끝까지 포함한다.
    const span = (key: string, r: number, c: number): { r2: number; c2: number } => {
      const ref = this.rec.ref(key);
      if (!ref) return { r2: r, c2: c };
      const info = this.adapter.cellInfo(ref.sec, ref.parent, ref.ctrl, ref.cell);
      return { r2: r + info.rowSpan - 1, c2: c + info.colSpan - 1 };
    };
    const ar = rows.indexOf(a.rowId);
    const ac = cols.indexOf(a.colId);
    const br = rows.indexOf(b.rowId);
    const bc = cols.indexOf(b.colId);
    if (ar < 0 || ac < 0 || br < 0 || bc < 0) return;
    const ae = span(fromKey, ar, ac);
    const be = span(toKey, br, bc);
    this.cellSel = { tkey, r1: Math.min(ar, br), c1: Math.min(ac, bc), r2: Math.max(ae.r2, be.r2), c2: Math.max(ae.c2, be.c2) };
    this.blockAnchor = { r: ar, c: ac };
    this.blockHead = { r: br, c: bc };
    this.emit('selection');
  }

  /** 고른 칸 범위의 화면 사각형들 */
  cellSelRects(): { pageIndex: number; x: number; y: number; w: number; h: number }[] {
    const cs = this.cellSel;
    if (!cs) return [];
    const { ownerId, ctrl } = (() => {
      const [, o = '', c] = cs.tkey.split('|');
      return { ownerId: o, ctrl: Number(c) };
    })();
    const at = this.rec.ids(bodyKey(0)).indexOf(ownerId);
    let sec = 0;
    let idx = at;
    for (let s = 0; idx < 0 && s < this.adapter.sectionCount(); s++) {
      idx = this.rec.ids(bodyKey(s)).indexOf(ownerId);
      sec = s;
    }
    if (idx < 0) return [];
    try {
      return this.adapter
        .cellBoxes(sec, idx, ctrl)
        .filter((b) => b.row <= cs.r2 && b.row + b.rowSpan - 1 >= cs.r1 && b.col <= cs.c2 && b.col + b.colSpan - 1 >= cs.c1);
    } catch {
      return [];
    }
  }

  /** 고른 칸들을 합친다. */
  mergeSelectedCells(): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const cs = this.cellSel;
    if (!cs) return '합칠 칸들을 마우스로 끌어서(또는 Shift+누르기로) 고르세요.';
    let done: ReturnType<typeof tops.mergeCells> = null;
    this.ydoc.transact(() => {
      done = tops.mergeCells(this.ydoc, cs.tkey, cs.r1, cs.c1, cs.r2, cs.c2);
    }, LOCAL);
    this.undoManager.stopCapturing();
    this.cellSel = null;
    if (!done) return '칸을 두 개 이상 고르세요.';
    const t = this.tables.get(cs.tkey)!;
    const [, ownerId = '', ctrl] = cs.tkey.split('|');
    const key = cellKey(ownerId, Number(ctrl), tableRows(t)[(done as { r1: number }).r1]!, tableCols(t)[(done as { c1: number }).c1]!);
    if (this.lists.has(key)) this.setCaret({ key, idx: 0, off: 0 });
    else this.emit('selection');
    return null;
  }

  /** 커서가 있는 합친 칸을 나눈다. */
  splitCurrentCell(): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const t = this.tableContext();
    if (!t) return '표 칸 안에 커서를 두세요.';
    if (t.rowSpan === 1 && t.colSpan === 1) return '합쳐진 칸이 아닙니다. 칸 나누기는 합친 칸을 다시 나눕니다.';
    this.ydoc.transact(() => tops.splitCell(this.ydoc, t.tkey, t.rowId, t.colId), LOCAL);
    this.undoManager.stopCapturing();
    this.emit('selection');
    return null;
  }

  /** 커서가 있는 본문 문단 뒤에 표를 넣는다. */
  insertTableHere(rows: number, cols: number): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const { head } = this.selection();
    if (!isBodyKey(head.key)) return '표는 본문에 넣을 수 있습니다 (표 칸 밖에 커서를 두세요).';
    if (!(rows >= 1 && rows <= 100 && cols >= 1 && cols <= 30)) return '행은 1~100, 열은 1~30 사이로 정하세요.';
    let tkey = '';
    this.ydoc.transact(() => {
      tkey = tops.insertTable(this.ydoc, this.list(head.key), head.idx, rows, cols);
    }, LOCAL);
    this.undoManager.stopCapturing();
    const t = this.tables.get(tkey);
    const [, ownerId = ''] = tkey.split('|');
    if (t) {
      const key = cellKey(ownerId, 0, tableRows(t)[0]!, tableCols(t)[0]!);
      if (this.rec.ref(key)) this.setCaret({ key, idx: 0, off: 0 });
    }
    return null;
  }

  /** 커서가 있는 표를 지운다. */
  deleteCurrentTable(): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const t = this.tableContext();
    if (!t) return '표 칸 안에 커서를 두세요.';
    const [, ownerId = '', ctrlStr] = t.tkey.split('|');
    const ctrl = Number(ctrlStr);
    // 같은 문단에 뒤따르는 표가 있으면 그 표의 번호가 바뀌므로 막는다.
    if ([...this.tables.keys()].some((k) => k.startsWith(`t|${ownerId}|`) && Number(k.split('|')[2]) > ctrl)) {
      return '같은 문단에 다른 표가 있어 이 표는 지울 수 없습니다.';
    }
    const ref = this.rec.ref(this.selection().head.key);
    const sec = ref?.sec ?? 0;
    const idx = Math.max(0, this.rec.indexOf(bodyKey(sec), ownerId));
    this.setCaret({ key: bodyKey(sec), idx, off: 0 });
    this.ydoc.transact(() => tops.deleteTable(this.ydoc, t.tkey), LOCAL);
    this.undoManager.stopCapturing();
    return null;
  }

  /** 커서가 있는 칸의 열 너비·행 높이 (mm) */
  cellSizeMm(): { width: number | null; height: number | null } | null {
    const t = this.tableContext();
    const ref = t && this.rec.ref(this.selection().head.key);
    if (!t || !ref) return null;
    const size = this.adapter.cellSize(ref.sec, ref.parent, ref.ctrl, ref.cell);
    const mm = (v: number): number => Math.round((v / 283.465) * 10) / 10;
    return { width: t.colSpan === 1 ? mm(size.width) : null, height: t.rowSpan === 1 ? mm(size.height) : null };
  }

  /** 커서가 있는 칸의 열 너비·행 높이를 정한다 (mm, null 이면 그대로). */
  setCellSizeMm(width: number | null, height: number | null): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const t = this.tableContext();
    if (!t) return '표 칸 안에 커서를 두세요.';
    const ok = (v: number | null): boolean => v === null || (v >= 0.5 && v <= 1000);
    if (!ok(width) || !ok(height)) return '크기는 0.5~1000mm 사이로 정하세요.';
    this.ydoc.transact(() => {
      if (width !== null) tops.setColWidth(this.ydoc, t.tkey, t.cols[t.col + t.colSpan - 1]!, width * 283.465);
      if (height !== null) tops.setRowHeight(this.ydoc, t.tkey, t.rows[t.row + t.rowSpan - 1]!, height * 283.465);
    }, LOCAL);
    this.undoManager.stopCapturing();
    this.emit('selection');
    return null;
  }

  /** 표의 칸들이 시작하는 (행, 열)과 병합 크기 */
  private tableCells(): { row: number; col: number; rowSpan: number; colSpan: number }[] {
    const { head } = this.selection();
    const ref = this.rec.ref(head.key);
    if (!ref) return [];
    const dims = this.adapter.tableDims(ref.sec, ref.parent, ref.ctrl);
    return dims ? Array.from({ length: dims.cellCount }, (_, i) => this.adapter.cellInfo(ref.sec, ref.parent, ref.ctrl, i)) : [];
  }

  /** 행 넣기 (아래 또는 위). 안 되면 까닭을 돌려준다. */
  insertTableRow(below: boolean): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const t = this.tableContext();
    if (!t) return '표 칸 안에 커서를 두세요.';
    this.ydoc.transact(() => tops.insertRow(this.ydoc, t.tkey, below ? t.row + t.rowSpan : t.row), LOCAL);
    this.undoManager.stopCapturing();
    this.emit('selection');
    return null;
  }

  insertTableCol(right: boolean): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const t = this.tableContext();
    if (!t) return '표 칸 안에 커서를 두세요.';
    this.ydoc.transact(() => tops.insertCol(this.ydoc, t.tkey, right ? t.col + t.colSpan : t.col), LOCAL);
    this.undoManager.stopCapturing();
    this.emit('selection');
    return null;
  }

  /** 커서가 있는 행 지우기 */
  deleteTableRow(): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const t = this.tableContext();
    if (!t) return '표 칸 안에 커서를 두세요.';
    if (t.rows.length <= 1) return '표의 마지막 행은 지울 수 없습니다.';
    // 병합된 칸이 시작하는 행을 지우면 그 칸의 위치 기준이 바뀌므로 막는다.
    if (this.tableCells().some((c) => c.row === t.row && c.rowSpan > 1)) return '세로로 병합된 칸이 시작하는 행은 지울 수 없습니다.';
    this.moveCaretAway(t, 'row');
    this.ydoc.transact(() => tops.deleteRow(this.ydoc, t.tkey, t.rowId), LOCAL);
    this.undoManager.stopCapturing();
    return null;
  }

  /** 커서가 있는 열 지우기 */
  deleteTableCol(): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const t = this.tableContext();
    if (!t) return '표 칸 안에 커서를 두세요.';
    if (t.cols.length <= 1) return '표의 마지막 열은 지울 수 없습니다.';
    if (this.tableCells().some((c) => c.col === t.col && c.colSpan > 1)) return '가로로 병합된 칸이 시작하는 열은 지울 수 없습니다.';
    this.moveCaretAway(t, 'col');
    this.ydoc.transact(() => tops.deleteCol(this.ydoc, t.tkey, t.colId), LOCAL);
    this.undoManager.stopCapturing();
    return null;
  }

  /** 지울 행·열에서 커서를 이웃 칸으로 옮긴다 (없으면 표가 든 문단으로). */
  private moveCaretAway(t: NonNullable<ReturnType<Editor['tableContext']>>, what: 'row' | 'col'): void {
    const { ownerId, ctrl } = (() => {
      const k = parseKey(this.selection().head.key);
      return k.type === 'cell' ? k : { ownerId: '', ctrl: 0 };
    })();
    const candidates =
      what === 'row'
        ? [t.rows[t.row + 1], t.rows[t.row - 1]].filter(Boolean).map((r) => cellKey(ownerId, ctrl, r!, t.colId))
        : [t.cols[t.col + 1], t.cols[t.col - 1]].filter(Boolean).map((c) => cellKey(ownerId, ctrl, t.rowId, c!));
    for (const key of candidates) {
      if (this.lists.has(key) && this.rec.ref(key)) {
        this.setCaret({ key, idx: 0, off: 0 });
        return;
      }
    }
    const sec = this.rec.ref(this.selection().head.key)?.sec ?? 0;
    const idx = this.rec.indexOf(bodyKey(sec), ownerId);
    this.setCaret({ key: bodyKey(sec), idx: Math.max(0, idx), off: 0 });
  }

  // ── 글자 모양 (더) ──────────────────────────────────────────

  /** 위첨자/아래첨자 켬·끔 (한/글 Alt+Shift+P / Alt+Shift+S) */
  toggleScript(kind: 'sup' | 'sub'): boolean {
    if (this.readOnly) return false;
    return this.applyAttrs({ va: this.formatState()[kind] ? 'none' : kind });
  }

  /** 형광펜 (#rrggbb, 'none' = 지우기) */
  setHighlight(color: string): boolean {
    return this.applyAttrs({ hl: color === 'none' ? 'none' : color.toLowerCase() });
  }

  /** 장평을 delta(%) 만큼 (한/글 Alt+Shift+J / Alt+Shift+K) */
  adjustRatio(delta: number): boolean {
    return this.adjustCharNumber('rt', delta);
  }

  /** 보통 모양 (Alt+Shift+C): 덧입힌 글자 모양을 모두 지워 원래 모양으로 */
  resetCharShape(): boolean {
    const attrs: TextAttrs = {};
    for (const k of OVERLAY_KEYS) attrs[k] = null;
    const ok = this.applyAttrs(attrs);
    if (ok) this.say('보통 모양');
    return ok;
  }

  /** 글자 모양을 한꺼번에 (글자 모양 대화상자). null 은 덧입힌 값을 지운다. */
  setCharShape(attrs: TextAttrs): boolean {
    return this.applyAttrs(attrs);
  }

  /**
   * 모양 복사 (Alt+C): 고른 것이 없으면 커서 자리의 글자·문단 모양을 담고,
   * 고른 것이 있으면 담아 둔 모양을 입힌다.
   */
  copyShape(): string {
    const s = this.selection();
    if ((this.cellSel || !s.collapsed) && this.shapeClip) {
      if (this.readOnly) return this.fail('보기 권한으로는 고칠 수 없습니다.');
      const clip = this.shapeClip;
      const attrs: TextAttrs = { cs: clip.attrs.cs ?? null };
      for (const k of OVERLAY_KEYS) attrs[k] = (clip.attrs[k] ?? null) as never;
      const para: ParaAttrs = {};
      for (const k of PARA_KEYS) if (k !== 'pb') (para as Record<string, unknown>)[k] = clip.para[k] ?? null;
      this.undoManager.stopCapturing();
      this.transact(() => {
        this.applyAttrs(attrs);
        for (const [key, idx] of this.paraTargets()) ops.setParaAttrs(this.list(key), idx, para);
      });
      this.undoManager.stopCapturing();
      this.emit('selection');
      return this.fail('모양을 입혔습니다.');
    }
    const p = this.list(s.head.key).get(s.head.idx);
    if (!p) return this.fail('모양을 복사할 수 없습니다.');
    this.shapeClip = { attrs: ops.attrsAt(p, Math.max(0, s.head.off - (s.head.off > 0 ? 1 : 0))), para: paraAttrs(p) };
    return this.fail('모양을 담았습니다. 입힐 곳을 고른 뒤 Alt+C 를 누르세요.');
  }

  // ── 문단 모양 ───────────────────────────────────────────────

  /** 문단 모양을 바꿀 문단들: 고른 칸들의 모든 문단, 고른 글자의 문단들, 아니면 커서 문단 */
  private paraTargets(): [string, number][] {
    const out: [string, number][] = [];
    if (this.cellSel) {
      for (const key of this.cellKeysIn(this.cellSel)) for (let i = 0; i < this.list(key).length; i++) out.push([key, i]);
      return out;
    }
    const s = this.selection();
    for (let i = s.start.idx; i <= s.end.idx; i++) out.push([s.start.key, i]);
    return out;
  }

  /** 문단 모양을 덧입힌다. null 은 그 값을 원래대로. 안 되면 까닭을 돌려준다. */
  setParaAttrs(attrs: ParaAttrs): string | null {
    if (this.readOnly) return this.fail('보기 권한으로는 고칠 수 없습니다.');
    for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && !validParaAttr(k as ParaKey, v)) return this.fail('문단 모양 값이 범위를 벗어났습니다.');
    const targets = this.paraTargets();
    this.undoManager.stopCapturing();
    this.transact(() => {
      for (const [key, idx] of targets) ops.setParaAttrs(this.list(key), idx, attrs);
    });
    this.undoManager.stopCapturing();
    this.emit('selection');
    return null;
  }

  /** 정렬 (한/글 Ctrl+Shift+L/C/R/M/T/D) */
  setAlign(al: Align): string | null {
    const r = this.setParaAttrs({ al });
    if (!r) this.say(`${ALIGN_NAMES[al]} 정렬`);
    return r;
  }

  /** 커서 문단(또는 첫 칸 첫 문단)의 문단 모양 */
  paraState(): ParaState {
    const [key, idx] = this.paraTargets()[0] ?? [this.selection().head.key, this.selection().head.idx];
    const hp = this.hwpPos({ key, idx, off: 0 });
    const pt = (px: number): number => Math.round(((px * 72) / 96) * 10) / 10;
    const none: ParaState = { align: 'justify', lineSpacing: 160, left: 0, right: 0, indent: 0, before: 0, after: 0, pageBreak: false };
    if (!hp) return none;
    try {
      const p = this.adapter.paraProps(hp.ref, hp.idx);
      return {
        align: p.alignment,
        lineSpacing: /percent/i.test(p.lineSpacingType) ? p.lineSpacing : 0,
        left: pt(p.marginLeft),
        right: pt(p.marginRight),
        indent: pt(p.indent),
        // rHWP 는 문단 간격을 화면 px 의 두 배로 알려 준다.
        before: pt(p.spacingBefore / 2),
        after: pt(p.spacingAfter / 2),
        pageBreak: !!p.pageBreakBefore,
      };
    } catch {
      return none;
    }
  }

  /** 문단 모양 대화상자: 길이는 pt. 바꾸지 않을 값은 undefined. */
  setParaShapePt(v: { align?: Align; lineSpacing?: number; left?: number; right?: number; indent?: number; before?: number; after?: number; pageBreak?: boolean }): string | null {
    const u = (pt: number): number => Math.round((pt * PARA_UNITS_PER_PT) / 2) * 2;
    const attrs: ParaAttrs = {};
    if (v.align) attrs.al = v.align;
    if (v.lineSpacing !== undefined) attrs.ls = Math.round(v.lineSpacing);
    if (v.left !== undefined) attrs.ml = u(v.left);
    if (v.right !== undefined) attrs.mr = u(v.right);
    if (v.indent !== undefined) attrs.ind = u(v.indent);
    if (v.before !== undefined) attrs.sb = u(v.before);
    if (v.after !== undefined) attrs.sa = u(v.after);
    if (v.pageBreak !== undefined) attrs.pb = v.pageBreak || null;
    return this.setParaAttrs(attrs);
  }

  /** 줄 간격을 delta(%) 만큼 (한/글 Alt+Shift+A 줄이기 / Alt+Shift+Z 늘리기) */
  stepLineSpacing(delta: number): string | null {
    if (this.readOnly) return this.fail('보기 권한으로는 고칠 수 없습니다.');
    const edits: [string, number, number][] = [];
    for (const [key, idx] of this.paraTargets()) {
      const hp = this.hwpPos({ key, idx, off: 0 });
      if (!hp) continue;
      let cur = 160;
      try {
        const p = this.adapter.paraProps(hp.ref, hp.idx);
        if (/percent/i.test(p.lineSpacingType)) cur = p.lineSpacing;
      } catch {
        /* 기본값 */
      }
      edits.push([key, idx, Math.max(LINE_SPACING_MIN, Math.min(LINE_SPACING_MAX, Math.round((cur + delta) / 5) * 5))]);
    }
    if (!edits.length) return this.fail('이 자리에서는 줄 간격을 바꿀 수 없습니다.');
    this.undoManager.stopCapturing();
    this.transact(() => {
      for (const [key, idx, v] of edits) ops.setParaAttrs(this.list(key), idx, { ls: v });
    });
    this.undoManager.stopCapturing();
    this.emit('selection');
    const vals = [...new Set(edits.map((e) => e[2]))];
    this.say(vals.length === 1 ? `줄 간격 ${vals[0]}%` : `줄 간격 ${delta > 0 ? '+' : ''}${delta}%`);
    return null;
  }

  /** 쪽 나누기 (Ctrl+Enter, 본문에서): 커서 뒤의 글을 다음 쪽에서 시작한다. */
  pageBreak(): string | null {
    if (this.readOnly) return this.fail('보기 권한으로는 고칠 수 없습니다.');
    const s = this.selection();
    if (!isBodyKey(s.head.key)) return this.fail('쪽 나누기는 본문에서 할 수 있습니다.');
    const key = s.start.key;
    const list = this.list(key);
    this.undoManager.stopCapturing();
    const p = this.transact(() => {
      let at = s.collapsed ? s.start : this.deleteSelectionIn(s);
      if (at.off > 0 || at.idx === 0) at = ops.splitPara(list, at.idx, at.off);
      ops.setParaAttrs(list, at.idx, { pb: true });
      return at;
    });
    this.undoManager.stopCapturing();
    this.setCaret({ key, ...p });
    this.say('쪽 나누기');
    return null;
  }

  // ── 찾기·바꾸기 ─────────────────────────────────────────────

  /** 문서 차례대로 모든 문단 (본문 문단 뒤에 그 문단이 품은 표의 칸 문단들) */
  private paragraphsInOrder(): { key: string; idx: number }[] {
    const out: { key: string; idx: number }[] = [];
    const tablesOf = new Map<string, string[]>();
    for (const tk of this.tables.keys()) {
      const [, owner = ''] = tk.split('|');
      tablesOf.set(owner, [...(tablesOf.get(owner) ?? []), tk]);
    }
    const visit = (key: string): void => {
      const list = this.lists.get(key);
      if (!list) return;
      for (let i = 0; i < list.length; i++) {
        out.push({ key, idx: i });
        const id = paraId(list.get(i)!);
        for (const tk of (tablesOf.get(id) ?? []).sort((a, b) => Number(a.split('|')[2]) - Number(b.split('|')[2]))) {
          const t = this.tables.get(tk)!;
          const [, owner = '', ctrl] = tk.split('|');
          for (const r of tableRows(t)) for (const c of tableCols(t)) visit(cellKey(owner, Number(ctrl), r, c));
        }
      }
    };
    for (let s = 0; s < this.adapter.sectionCount(); s++) visit(bodyKey(s));
    return out;
  }

  /** 찾을 말이 나오는 모든 자리 (문단을 넘지는 않는다) */
  findAll(query: string, opts: FindOptions = {}): Match[] {
    if (!query) return [];
    const q = opts.caseSensitive ? query : query.toLowerCase();
    const out: Match[] = [];
    for (const { key, idx } of this.paragraphsInOrder()) {
      let str = this.text(key, idx).toString();
      if (!opts.caseSensitive) str = str.toLowerCase();
      for (let at = str.indexOf(q); at >= 0; at = str.indexOf(q, at + q.length)) out.push({ key, idx, from: at, to: at + q.length });
    }
    return out;
  }

  /** 커서 다음(또는 앞)의 찾을 말을 고른다. 끝에 닿으면 처음부터. 찾은 개수를 돌려준다. */
  findNext(query: string, backward = false, opts: FindOptions = {}): number {
    const all = this.findAll(query, opts);
    if (!all.length) {
      this.say(`"${query}" 을(를) 찾지 못했습니다.`);
      return 0;
    }
    const order = this.paragraphsInOrder();
    const rank = new Map(order.map((p, i) => [`${p.key}#${p.idx}`, i]));
    const r = (key: string, idx: number, off: number): number => (rank.get(`${key}#${idx}`) ?? 0) * 1e6 + off;
    const s = this.selection();
    const here = backward ? r(s.start.key, s.start.idx, s.start.off) : r(s.end.key, s.end.idx, s.end.off);
    const m = backward ? ([...all].reverse().find((x) => r(x.key, x.idx, x.to) <= here - (s.collapsed ? 0 : 1)) ?? all[all.length - 1]!) : (all.find((x) => r(x.key, x.idx, x.from) >= here) ?? all[0]!);
    this.setSelection({ key: m.key, idx: m.idx, off: m.from }, { key: m.key, idx: m.idx, off: m.to });
    this.say(`${all.indexOf(m) + 1} / ${all.length}`);
    return all.length;
  }

  /** 고른 글자가 찾을 말이면 바꾸고 다음 것을 고른다. */
  replaceNext(query: string, repl: string, opts: FindOptions = {}): number {
    if (this.readOnly) {
      this.say('보기 권한으로는 고칠 수 없습니다.');
      return 0;
    }
    const s = this.selection();
    const cur = this.selectedText();
    if (!s.collapsed && (opts.caseSensitive ? cur === query : cur.toLowerCase() === query.toLowerCase())) {
      const list = this.list(s.start.key);
      const p = this.transact(() => {
        const para = list.get(s.start.idx)!;
        const attrs = ops.attrsAt(para, s.start.off + 1);
        ops.deleteRange(list, s.start.idx, s.start.off, s.end.idx, s.end.off);
        return repl ? ops.insertText(list, s.start.idx, s.start.off, repl, attrs) : { idx: s.start.idx, off: s.start.off };
      });
      this.setCaret({ key: s.start.key, ...p });
    }
    return this.findNext(query, false, opts);
  }

  /** 모두 바꾸기 — 한 번에 실행 취소된다. 바꾼 개수를 돌려준다. */
  replaceAll(query: string, repl: string, opts: FindOptions = {}): number {
    if (this.readOnly) {
      this.say('보기 권한으로는 고칠 수 없습니다.');
      return 0;
    }
    const all = this.findAll(query, opts);
    if (!all.length) {
      this.say(`"${query}" 을(를) 찾지 못했습니다.`);
      return 0;
    }
    this.undoManager.stopCapturing();
    this.transact(() => {
      // 같은 문단 안에서는 뒤에서부터 바꿔야 앞 자리가 밀리지 않는다.
      for (const m of [...all].reverse()) {
        const list = this.list(m.key);
        const attrs = ops.attrsAt(list.get(m.idx)!, m.from + 1);
        ops.deleteRange(list, m.idx, m.from, m.idx, m.to);
        if (repl) ops.insertText(list, m.idx, m.from, repl, attrs);
      }
    });
    this.undoManager.stopCapturing();
    this.emit('selection');
    this.say(`${all.length}개를 바꿨습니다.`);
    return all.length;
  }

  // ── 단어 단위 ───────────────────────────────────────────────

  /** 단어 단위로 옮기기 (Ctrl+← / Ctrl+→, Shift 를 함께 누르면 고르기) */
  moveWord(dir: -1 | 1, extend: boolean): void {
    const { head } = this.selection();
    this.moveHead(this.wordEdge(head, dir), extend);
  }

  private wordEdge(pos: EdPos, dir: -1 | 1): EdPos {
    const list = this.list(pos.key);
    const str = this.text(pos.key, pos.idx).toString();
    const space = (ch: string | undefined): boolean => ch !== undefined && /\s/.test(ch);
    let off = pos.off;
    if (dir > 0) {
      if (off >= str.length) return pos.idx < list.length - 1 ? { key: pos.key, idx: pos.idx + 1, off: 0 } : pos;
      while (off < str.length && !space(str[off])) off++;
      while (off < str.length && space(str[off])) off++;
    } else {
      if (off <= 0) return pos.idx > 0 ? { key: pos.key, idx: pos.idx - 1, off: this.textLen(pos.key, pos.idx - 1) } : pos;
      while (off > 0 && space(str[off - 1])) off--;
      while (off > 0 && !space(str[off - 1])) off--;
    }
    return { key: pos.key, idx: pos.idx, off };
  }

  /** 단어 지우기 (Ctrl+Backspace 앞 단어 / Ctrl+Delete 뒤 단어) */
  deleteWord(dir: -1 | 1): void {
    if (this.readOnly || this.deleteSelection()) return;
    const { head } = this.selection();
    const edge = this.wordEdge(head, dir);
    if (edge.idx !== head.idx) return dir < 0 ? this.backspace() : this.del();
    const [a, b] = dir < 0 ? [edge.off, head.off] : [head.off, edge.off];
    if (a === b) return;
    this.transact(() => ops.deleteRange(this.list(head.key), head.idx, a, head.idx, b));
    this.setCaret({ key: head.key, idx: head.idx, off: a });
  }

  // ── 서식 있는 복사·붙여넣기 ─────────────────────────────────

  /** 고른 글자를 서식째 담는다 (편집기 안 붙여넣기용). 고른 칸들은 글자만 (칸은 탭, 행은 줄바꿈). */
  copyRich(): RichClip | null {
    if (this.cellSel) {
      const cs = this.cellSel;
      const t = this.tables.get(cs.tkey);
      if (!t) return null;
      const [, owner = '', ctrl] = cs.tkey.split('|');
      const rows: string[] = [];
      for (let r = cs.r1; r <= cs.r2; r++) {
        const cells: string[] = [];
        for (let c = cs.c1; c <= cs.c2; c++) {
          const key = cellKey(owner, Number(ctrl), tableRows(t)[r]!, tableCols(t)[c]!);
          const list = this.lists.get(key);
          cells.push(list ? Array.from({ length: list.length }, (_, i) => this.text(key, i).toString()).join(' ') : '');
        }
        rows.push(cells.join('\t'));
      }
      return { text: rows.join('\n'), paras: [], doc: this.docId };
    }
    const s = this.selection();
    if (s.collapsed) return null;
    const list = this.list(s.start.key);
    return { text: this.selectedText(), paras: ops.rangeDeltas(list, s.start.idx, s.start.off, s.end.idx, s.end.off), doc: this.docId };
  }

  /** 서식 있는 붙여넣기. 다른 문서에서 담은 것은 원본 글자모양 번호를 버린다 (덧입힌 서식은 그대로). */
  pasteRich(clip: RichClip): void {
    if (this.readOnly) return;
    if (!clip.paras.length) return this.type(clip.text);
    const same = clip.doc === this.docId;
    const paras = clip.paras.map((delta) =>
      delta.map((op) => {
        const attributes: TextAttrs = {};
        for (const [k, v] of Object.entries(op.attributes ?? {})) {
          if (k === 'cs' ? same && typeof v === 'number' : validOverlay(k as OverlayKey, v)) (attributes as Record<string, unknown>)[k] = v;
        }
        return { insert: op.insert, attributes };
      }),
    );
    const s = this.selection();
    const key = s.start.key;
    const list = this.list(key);
    this.undoManager.stopCapturing();
    const p = this.transact(() => {
      const at = s.collapsed ? s.start : this.deleteSelectionIn(s);
      return ops.insertParas(list, at.idx, at.off, paras);
    });
    this.undoManager.stopCapturing();
    this.setCaret({ key, ...p });
  }

  // ── 표 (한/글 단축키) ───────────────────────────────────────

  private cellKeyAt(tkey: string, r: number, c: number): string | null {
    const t = this.tables.get(tkey);
    if (!t) return null;
    const [, owner = '', ctrl] = tkey.split('|');
    const rowId = tableRows(t)[r];
    const colId = tableCols(t)[c];
    return rowId && colId ? cellKey(owner, Number(ctrl), rowId, colId) : null;
  }

  /** 칸 안의 커서를 (r, c) 칸 처음으로 */
  private caretToCell(tkey: string, r: number, c: number): boolean {
    const key = this.cellKeyAt(tkey, r, c);
    if (!key || !this.lists.has(key) || !this.rec.ref(key)) return false;
    this.setCaret({ key, idx: 0, off: 0 });
    return true;
  }

  /** Tab / Shift+Tab: 다음·앞 칸으로. 마지막 칸에서 Tab 을 누르면 행을 하나 더한다. 표 밖이면 false. */
  nextCell(dir: 1 | -1): boolean {
    const t = this.tableContext();
    if (!t) return false;
    const cells = this.tableCells().sort((a, b) => a.row - b.row || a.col - b.col);
    const i = cells.findIndex((c) => c.row === t.row && c.col === t.col);
    const next = cells[i + dir];
    if (next) return this.caretToCell(t.tkey, next.row, next.col) || true;
    if (dir > 0 && !this.readOnly) {
      this.ydoc.transact(() => tops.insertRow(this.ydoc, t.tkey, t.rows.length), LOCAL);
      this.undoManager.stopCapturing();
      this.caretToCell(t.tkey, t.rows.length, 0);
    }
    return true;
  }

  /** 칸 안에서 Ctrl+Enter: 아래에 행을 더하고 그 행으로 */
  insertRowAndMove(): string | null {
    const t = this.tableContext();
    if (!t) return '표 칸 안에 커서를 두세요.';
    const err = this.insertTableRow(true);
    if (err) return err;
    this.caretToCell(t.tkey, t.row + t.rowSpan, t.col);
    return null;
  }

  /** 합친 칸을 모두 품도록 칸 범위를 넓힌다 */
  private expandRect(r: { r1: number; c1: number; r2: number; c2: number }): { r1: number; c1: number; r2: number; c2: number } {
    const cells = this.tableCells();
    let { r1, c1, r2, c2 } = r;
    for (let changed = true; changed; ) {
      changed = false;
      for (const c of cells) {
        const e = { r2: c.row + c.rowSpan - 1, c2: c.col + c.colSpan - 1 };
        if (c.row > r2 || e.r2 < r1 || c.col > c2 || e.c2 < c1) continue;
        if (c.row < r1 || e.r2 > r2 || c.col < c1 || e.c2 > c2) {
          r1 = Math.min(r1, c.row);
          c1 = Math.min(c1, c.col);
          r2 = Math.max(r2, e.r2);
          c2 = Math.max(c2, e.c2);
          changed = true;
        }
      }
    }
    return { r1, c1, r2, c2 };
  }

  private setBlock(tkey: string, a: { r: number; c: number }, h: { r: number; c: number }): void {
    this.blockAnchor = a;
    this.blockHead = h;
    this.cellSel = { tkey, ...this.expandRect({ r1: Math.min(a.r, h.r), c1: Math.min(a.c, h.c), r2: Math.max(a.r, h.r), c2: Math.max(a.c, h.c) }) };
    this.emit('selection');
  }

  /** F5: 한 번 = 지금 칸, 두 번 = 블록 넓히기, 세 번 = 표 전체 */
  cellBlock(): string | null {
    const t = this.tableContext();
    if (!t) return this.fail('표 칸 안에서 F5 를 누르면 칸 블록을 고릅니다.');
    if (!this.cellSel || this.blockMode === 0) {
      this.blockMode = 1;
      this.setBlock(t.tkey, { r: t.row, c: t.col }, { r: t.row, c: t.col });
      this.say('칸 블록 — 화살표: 옮기기, Shift+화살표: 넓히기, M: 합치기, Esc: 끝');
    } else if (this.blockMode === 1) {
      this.blockMode = 2;
      this.say('칸 블록 넓히기 — 화살표로 범위를 넓히세요');
    } else {
      this.setBlock(t.tkey, { r: 0, c: 0 }, { r: t.rows.length - 1, c: t.cols.length - 1 });
      this.say('표 전체');
    }
    return null;
  }

  /** 칸 블록에서 화살표: 옮기거나(넓히기 상태·Shift 면) 넓힌다 */
  moveBlock(dr: number, dc: number, extend: boolean): boolean {
    const cs = this.cellSel;
    if (!cs || !this.blockHead || !this.blockAnchor) return false;
    const t = this.tables.get(cs.tkey);
    if (!t) return false;
    const rows = tableRows(t).length;
    const cols = tableCols(t).length;
    // 합친 칸 밖으로 나가도록 범위 끝에서 움직인다.
    const h = { ...this.blockHead };
    if (dr > 0) h.r = Math.max(h.r, extend || this.blockMode === 2 ? h.r : cs.r2);
    if (dc > 0) h.c = Math.max(h.c, extend || this.blockMode === 2 ? h.c : cs.c2);
    h.r = Math.max(0, Math.min(rows - 1, h.r + dr));
    h.c = Math.max(0, Math.min(cols - 1, h.c + dc));
    if (extend || this.blockMode === 2) this.setBlock(cs.tkey, this.blockAnchor, h);
    else {
      this.setBlock(cs.tkey, h, h);
      const key = this.cellKeyAt(cs.tkey, this.cellSel!.r1, this.cellSel!.c1);
      if (key && this.lists.has(key) && this.rec.ref(key)) {
        // 커서도 블록 칸으로 (블록 상태는 그대로)
        const keep = { mode: this.blockMode, sel: this.cellSel, a: this.blockAnchor, h: this.blockHead };
        this.setCaret({ key, idx: 0, off: 0 });
        this.blockMode = keep.mode;
        this.cellSel = keep.sel;
        this.blockAnchor = keep.a;
        this.blockHead = keep.h;
        this.emit('selection');
      }
    }
    return true;
  }

  /** 칸 블록 끝내기 (Esc) */
  exitBlock(): boolean {
    if (!this.cellSel) return false;
    this.cellSel = null;
    this.blockMode = 0;
    this.emit('selection');
    return true;
  }

  /** 칸 블록 안의 합친 칸을 모두 나눈다 (S). 블록이 없으면 커서 칸. */
  splitBlock(): string | null {
    const cs = this.cellSel;
    if (!cs) return this.splitCurrentCell();
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const merged = this.tableCells().filter((c) => (c.rowSpan > 1 || c.colSpan > 1) && c.row >= cs.r1 && c.row <= cs.r2 && c.col >= cs.c1 && c.col <= cs.c2);
    if (!merged.length) return '고른 칸에 합쳐진 칸이 없습니다. 칸 나누기는 합친 칸을 다시 나눕니다.';
    const t = this.tables.get(cs.tkey)!;
    this.ydoc.transact(() => {
      for (const c of merged) tops.splitCell(this.ydoc, cs.tkey, tableRows(t)[c.row]!, tableCols(t)[c.col]!);
    }, LOCAL);
    this.undoManager.stopCapturing();
    this.emit('selection');
    return null;
  }

  /** 칸 블록의 행 높이(H)·열 너비(W)를 같게 */
  equalizeBlock(axis: 'width' | 'height'): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const cs = this.cellSel;
    const tc = this.tableContext();
    const ref = tc && this.rec.ref(this.selection().head.key);
    if (!cs || !ref) return '칸 블록(F5)을 고르세요.';
    const t = this.tables.get(cs.tkey)!;
    const ids = axis === 'width' ? tableCols(t).slice(cs.c1, cs.c2 + 1) : tableRows(t).slice(cs.r1, cs.r2 + 1);
    if (ids.length < 2) return axis === 'width' ? '열을 두 개 이상 고르세요.' : '행을 두 개 이상 고르세요.';
    const sizes = this.lineSizes(axis);
    const from = axis === 'width' ? cs.c1 : cs.r1;
    const vals = ids.map((_, i) => sizes[from + i] ?? 0);
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    this.ydoc.transact(() => {
      for (const id of ids) (axis === 'width' ? tops.setColWidth : tops.setRowHeight)(this.ydoc, cs.tkey, id, avg);
    }, LOCAL);
    this.undoManager.stopCapturing();
    this.emit('selection');
    this.say(axis === 'width' ? '열 너비를 같게' : '행 높이를 같게');
    return null;
  }

  /** 열 너비(또는 행 높이) 목록 (HWPUNIT). 합치지 않은 칸에서 읽는다. */
  private lineSizes(axis: 'width' | 'height'): number[] {
    const ref = this.rec.ref(this.selection().head.key);
    if (!ref) return [];
    const dims = this.adapter.tableDims(ref.sec, ref.parent, ref.ctrl);
    const out: number[] = [];
    for (let i = 0; i < (dims?.cellCount ?? 0); i++) {
      const c = this.adapter.cellInfo(ref.sec, ref.parent, ref.ctrl, i);
      const span = axis === 'width' ? c.colSpan : c.rowSpan;
      const at = axis === 'width' ? c.col : c.row;
      if (span !== 1 || out[at] !== undefined) continue;
      out[at] = this.adapter.cellSize(ref.sec, ref.parent, ref.ctrl, i)[axis];
    }
    return out;
  }

  /**
   * 칸 크기 바꾸기 (칸 블록에서 Ctrl+화살표: 표도 함께 커지고 작아짐,
   * Alt+화살표: 이웃 열·행과 주고받아 표 크기는 그대로). 블록이 없으면 커서 칸.
   */
  resizeBlock(dir: 'left' | 'right' | 'up' | 'down', keepTotal: boolean): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const tc = this.tableContext();
    if (!tc) return '표 칸 안에 커서를 두세요.';
    const cs = this.cellSel ?? { tkey: tc.tkey, r1: tc.row, c1: tc.col, r2: tc.row + tc.rowSpan - 1, c2: tc.col + tc.colSpan - 1 };
    const axis = dir === 'left' || dir === 'right' ? 'width' : 'height';
    const step = 283.465 * (axis === 'width' ? 2 : 1); // 가로 2mm, 세로 1mm
    const d = dir === 'right' || dir === 'down' ? step : -step;
    const t = this.tables.get(cs.tkey)!;
    const ids = axis === 'width' ? tableCols(t) : tableRows(t);
    const [a, b] = axis === 'width' ? [cs.c1, cs.c2] : [cs.r1, cs.r2];
    const sizes = this.lineSizes(axis);
    const min = 283.465 * 2;
    const set = axis === 'width' ? tops.setColWidth : tops.setRowHeight;
    const edits: [string, number][] = [];
    if (keepTotal) {
      const nb = b + 1 < ids.length ? b + 1 : a - 1;
      if (nb < 0) return '이웃한 칸이 없어 크기를 주고받을 수 없습니다.';
      const sign = nb > b ? 1 : -1;
      const cur = sizes[b] ?? 0;
      const other = sizes[nb] ?? 0;
      const dd = d * sign;
      if (cur + dd < min || other - dd < min) return '더 줄일 수 없습니다.';
      edits.push([ids[nb > b ? b : a]!, (nb > b ? cur : sizes[a] ?? 0) + dd], [ids[nb]!, other - dd]);
    } else {
      for (let i = a; i <= b; i++) {
        const v = (sizes[i] ?? 0) + d;
        if (v < min) return '더 줄일 수 없습니다.';
        edits.push([ids[i]!, v]);
      }
    }
    this.ydoc.transact(() => {
      for (const [id, v] of edits) set(this.ydoc, cs.tkey, id, v);
    }, LOCAL);
    this.emit('selection');
    return null;
  }

  /** 칸 블록의 내용 지우기 (Delete) */
  clearBlock(): boolean {
    const cs = this.cellSel;
    if (!cs || this.readOnly) return false;
    const keys = this.cellKeysIn(cs);
    this.undoManager.stopCapturing();
    this.transact(() => {
      for (const key of keys) {
        const list = this.list(key);
        const last = list.length - 1;
        ops.deleteRange(list, 0, 0, last, this.textLen(key, last), (i) => this.canRemove(key, i));
      }
    });
    this.undoManager.stopCapturing();
    this.emit('selection');
    return true;
  }

  /**
   * 블록 계산 (Ctrl+Shift+S 합계 / Ctrl+Shift+A 평균): 열마다 숫자를 계산해
   * 블록 마지막 행이 비어 있으면 그 행에, 아니면 블록 바로 아래 빈 행에, 그것도 아니면 새 행을 넣어 적는다.
   */
  blockCalc(kind: 'sum' | 'avg'): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const cs = this.cellSel;
    if (!cs) return '계산할 칸들을 칸 블록(F5)으로 고르세요.';
    const t = this.tables.get(cs.tkey)!;
    const textOf = (r: number, c: number): string | null => {
      const key = this.cellKeyAt(cs.tkey, r, c);
      const list = key ? this.lists.get(key) : undefined;
      return list && key ? Array.from({ length: list.length }, (_, i) => this.text(key, i).toString()).join('').trim() : null;
    };
    const rowEmpty = (r: number): boolean => {
      for (let c = cs.c1; c <= cs.c2; c++) if (textOf(r, c)) return false;
      return true;
    };
    let r2 = cs.r2;
    let target: number;
    let addRow = false;
    if (cs.r2 > cs.r1 && rowEmpty(cs.r2)) {
      target = cs.r2;
      r2 = cs.r2 - 1;
    } else if (cs.r2 + 1 < tableRows(t).length && rowEmpty(cs.r2 + 1)) target = cs.r2 + 1;
    else {
      target = cs.r2 + 1;
      addRow = true;
    }
    const results: [number, string][] = [];
    for (let c = cs.c1; c <= cs.c2; c++) {
      const nums: number[] = [];
      for (let r = cs.r1; r <= r2; r++) {
        const s = (textOf(r, c) ?? '').replace(/[,\s원]/g, '');
        if (/^[-+]?\d+(\.\d+)?$/.test(s)) nums.push(Number(s));
      }
      if (!nums.length) continue;
      const v = kind === 'sum' ? nums.reduce((a, b) => a + b, 0) : nums.reduce((a, b) => a + b, 0) / nums.length;
      results.push([c, v.toLocaleString('ko-KR', { maximumFractionDigits: 2 })]);
    }
    if (!results.length) return '고른 칸에 숫자가 없습니다.';
    this.undoManager.stopCapturing();
    this.transact(() => {
      if (addRow) tops.insertRow(this.ydoc, cs.tkey, target);
      for (const [c, v] of results) {
        const key = this.cellKeyAt(cs.tkey, target, c);
        const list = key ? this.lists.get(key) : undefined;
        if (!key || !list) continue;
        const last = list.length - 1;
        ops.deleteRange(list, 0, 0, last, this.textLen(key, last), (i) => this.canRemove(key, i));
        ops.insertText(list, 0, 0, v);
      }
    });
    this.undoManager.stopCapturing();
    this.emit('selection');
    this.say(`블록 ${kind === 'sum' ? '합계' : '평균'}를 ${target + 1}행에 적었습니다.`);
    return null;
  }

  /** 칸 배경색 (블록 또는 커서 칸). null = 원래대로, 'none' = 배경 없음 */
  fillCells(color: string | null): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const tc = this.tableContext();
    if (!tc) return '표 칸 안에 커서를 두세요.';
    if (color !== null && color !== 'none' && !/^#[0-9a-fA-F]{6}$/.test(color)) return '색 값이 올바르지 않습니다.';
    const cs = this.cellSel ?? { tkey: tc.tkey, r1: tc.row, c1: tc.col, r2: tc.row, c2: tc.col };
    const t = this.tables.get(cs.tkey)!;
    const rows = tableRows(t);
    const cols = tableCols(t);
    const cells = this.tableCells()
      .filter((c) => c.row >= cs.r1 && c.row <= cs.r2 && c.col >= cs.c1 && c.col <= cs.c2)
      .map((c): [string, string] => [rows[c.row]!, cols[c.col]!]);
    this.ydoc.transact(() => tops.setCellFill(this.ydoc, cs.tkey, cells, color === null ? null : color.toLowerCase()), LOCAL);
    this.undoManager.stopCapturing();
    this.emit('selection');
    return null;
  }

  // ── 스타일·문단 번호 ────────────────────────────────────────

  /** 문단 스타일 목록 (원본 문서의 것) */
  paraStyles(): { id: number; name: string }[] {
    try {
      return this.adapter.styles().filter((x) => x.type === 0).map((x) => ({ id: x.id, name: x.name }));
    } catch {
      return [];
    }
  }

  /** 커서 문단의 스타일 번호 */
  styleAt(): number {
    const [key, idx] = this.paraTargets()[0] ?? [this.selection().head.key, this.selection().head.idx];
    const hp = this.hwpPos({ key, idx, off: 0 });
    try {
      return hp ? this.adapter.styleId(hp.ref, hp.idx) : 0;
    } catch {
      return 0;
    }
  }

  /**
   * 스타일 입히기 (한/글처럼 문단 모양과 글자 모양이 스타일 것으로 바뀐다).
   * 덧입힌 문단 모양·글자 모양은 지운다.
   */
  applyParaStyle(id: number): string | null {
    if (this.readOnly) return this.fail('보기 권한으로는 고칠 수 없습니다.');
    const style = this.adapter.styles().find((x) => x.id === id && x.type === 0);
    if (!style) return this.fail('없는 스타일입니다.');
    const clearPara: ParaAttrs = { st: id };
    for (const k of PARA_KEYS) if (k !== 'st' && k !== 'pb') (clearPara as Record<string, unknown>)[k] = null;
    const clearChar: TextAttrs = { cs: style.charShapeId };
    for (const k of OVERLAY_KEYS) clearChar[k] = null;
    const targets = this.paraTargets();
    this.undoManager.stopCapturing();
    this.transact(() => {
      for (const [key, idx] of targets) {
        const list = this.list(key);
        ops.setParaAttrs(list, idx, clearPara);
        const len = this.textLen(key, idx);
        if (len) ops.formatRange(list, idx, 0, idx, len, clearChar);
      }
    });
    this.undoManager.stopCapturing();
    this.emit('selection');
    this.say(`스타일: ${style.name}`);
    return null;
  }

  /** 커서 문단의 문단 머리 ('num', 글머리표 글자, 없으면 '')와 수준 */
  headAt(): { hd: string; lv: number } {
    const [key, idx] = this.paraTargets()[0] ?? [this.selection().head.key, this.selection().head.idx];
    const p = this.list(key).get(idx);
    const a = p ? paraAttrs(p) : {};
    return { hd: a.hd ?? '', lv: a.lv ?? 0 };
  }

  /** 문단 번호(Ctrl+Shift+Insert)·글머리표(Ctrl+Shift+Delete) 켬·끔 */
  toggleHead(hd: string): string | null {
    if (hd !== 'num' && !BULLETS.includes(hd)) return this.fail('없는 글머리표입니다.');
    const on = this.paraTargets().every(([key, idx]) => {
      const p = this.list(key).get(idx);
      return p && paraAttrs(p).hd === hd;
    });
    const r = this.setParaAttrs({ hd: on ? null : hd });
    if (!r) this.say(on ? (hd === 'num' ? '문단 번호 없앰' : '글머리표 없앰') : hd === 'num' ? '문단 번호 (1. 가. 1) 가) …)' : `글머리표 ${hd}`);
    return r;
  }

  /** 문단 번호·글머리표 수준 (한 수준 증가 +1 / 감소 -1) */
  stepLevel(d: 1 | -1): string | null {
    if (this.readOnly) return this.fail('보기 권한으로는 고칠 수 없습니다.');
    const targets = this.paraTargets().filter(([key, idx]) => {
      const p = this.list(key).get(idx);
      return p && paraAttrs(p).hd;
    });
    if (!targets.length) return this.fail('문단 번호나 글머리표가 있는 문단에서 쓰세요.');
    this.undoManager.stopCapturing();
    let last = 0;
    this.transact(() => {
      for (const [key, idx] of targets) {
        const p = this.list(key).get(idx)!;
        last = Math.max(0, Math.min(MAX_LEVEL, (paraAttrs(p).lv ?? 0) + d));
        ops.setParaAttrs(this.list(key), idx, { lv: last || null });
      }
    });
    this.undoManager.stopCapturing();
    this.emit('selection');
    this.say(`${last + 1} 수준`);
    return null;
  }

  // ── 쪽 (편집 용지·다단·쪽 번호·머리말·꼬리말) ──────────────

  /** 커서가 있는 구역 */
  sectionAt(): number {
    const { head } = this.selection();
    const k = parseKey(head.key);
    if (k.type === 'body') return k.sec;
    return this.rec.ref(head.key)?.sec ?? 0;
  }

  private setSetting(kind: SettingKind, value: unknown): string | null {
    if (this.readOnly) return this.fail('보기 권한으로는 고칠 수 없습니다.');
    const key = settingKey(kind, this.sectionAt());
    this.undoManager.stopCapturing();
    this.transact(() => {
      if (value === null) this.settings.delete(key);
      else this.settings.set(key, value);
    });
    this.undoManager.stopCapturing();
    this.emit('selection');
    return null;
  }

  pageSetup(): PageSetup {
    return this.adapter.pageSetup(this.sectionAt());
  }

  /** 편집 용지 (F7) */
  setPageSetup(p: PageSetup): string | null {
    if (!validPageSetup(p)) return this.fail('용지 값이 올바르지 않습니다.');
    const w = p.landscape ? p.height : p.width;
    const h = p.landscape ? p.width : p.height;
    if (p.marginLeft + p.marginRight >= w - 2835 || p.marginTop + p.marginBottom + p.marginHeader + p.marginFooter >= h - 2835) return this.fail('여백이 너무 커서 본문이 들어갈 자리가 없습니다.');
    return this.setSetting('page', p);
  }

  columns(): number {
    return this.adapter.columns(this.sectionAt());
  }

  setColumns(n: number): string | null {
    if (![1, 2, 3].includes(n)) return this.fail('다단은 1~3단으로 정하세요.');
    return this.setSetting('col', n);
  }

  pageNumber(): PageNumber {
    return this.adapter.pageNumber(this.sectionAt());
  }

  setPageNumber(p: PageNumber): string | null {
    if (!validPageNumber(p)) return this.fail('쪽 번호 값이 올바르지 않습니다.');
    return this.setSetting('pnum', p);
  }

  headerFooter(header: boolean): HeaderFooter {
    const hf = this.adapter.headerFooter(this.sectionAt(), header);
    return hf.exists ? { text: hf.text, align: hf.align } : { text: '', align: 'center' };
  }

  /** 머리말·꼬리말. 글을 비우면 없앤다(원래 있던 것은 빈 글로). */
  setHeaderFooter(header: boolean, hf: HeaderFooter): string | null {
    if (!validHeaderFooter(hf)) return this.fail('머리말·꼬리말은 500자까지 쓸 수 있습니다.');
    const kind: SettingKind = header ? 'hdr' : 'ftr';
    if (!hf.text.trim()) {
      const original = this.rec.originalSetting(settingKey(kind, this.sectionAt()), () => this.adapter.headerFooter(this.sectionAt(), header)) as { exists: boolean };
      if (!original.exists) return this.setSetting(kind, null);
    }
    return this.setSetting(kind, hf);
  }

  // ── 그림 ────────────────────────────────────────────────────

  /** 본문 너비 (HWPUNIT) */
  private bodyWidth(): number {
    const p = this.pageSetup();
    return (p.landscape ? p.height : p.width) - p.marginLeft - p.marginRight;
  }

  /** 커서 문단 뒤에 그림을 넣는다 (글자처럼 다루는 그림, 본문 너비에 맞춰 줄임) */
  insertPictureHere(data: Uint8Array, ext: string, naturalW: number, naturalH: number, desc = ''): string | null {
    if (this.readOnly) return this.fail('보기 권한으로는 고칠 수 없습니다.');
    ext = ext.toLowerCase().replace(/^\./, '');
    if (!PIC_EXTS.includes(ext)) return this.fail('PNG·JPG·GIF·BMP 그림만 넣을 수 있습니다.');
    if (data.byteLength > PIC_MAX_BYTES) return this.fail('그림은 5MB 까지 넣을 수 있습니다.');
    const { head } = this.selection();
    if (!isBodyKey(head.key)) return this.fail('그림은 본문에 넣을 수 있습니다 (표 칸 밖에 커서를 두세요).');
    const nw = Math.max(1, Math.round(naturalW));
    const nh = Math.max(1, Math.round(naturalH));
    let w = nw * 75; // 96dpi 픽셀 → HWPUNIT
    let h = nh * 75;
    const max = this.bodyWidth();
    if (w > max) {
      h = Math.round((h * max) / w);
      w = max;
    }
    this.undoManager.stopCapturing();
    this.ydoc.transact(() => tops.insertPicture(this.ydoc, this.list(head.key), head.idx, { data, ext, w, h, nw, nh, desc }), LOCAL);
    this.undoManager.stopCapturing();
    this.setCaret({ key: head.key, idx: head.idx + 1, off: 0 });
    this.say('그림을 넣었습니다.');
    return null;
  }

  /** 커서 문단이 품은 (이 편집기로 넣은) 그림의 열쇠 */
  pictureAtCaret(): string | null {
    const { head } = this.selection();
    if (!isBodyKey(head.key)) return null;
    const p = this.list(head.key).get(head.idx);
    const key = p ? picKey(paraId(p)) : '';
    return key && this.pics.has(key) ? key : null;
  }

  /** 그림 크기 (mm) */
  pictureSizeMm(): { width: number; height: number } | null {
    const key = this.pictureAtCaret();
    const pic = key ? this.pics.get(key) : undefined;
    if (!pic) return null;
    const mm = (v: unknown): number => Math.round(((Number(v) || 0) / 283.465) * 10) / 10;
    return { width: mm(pic.get('w')), height: mm(pic.get('h')) };
  }

  setPictureSizeMm(width: number, height: number): string | null {
    if (this.readOnly) return this.fail('보기 권한으로는 고칠 수 없습니다.');
    const key = this.pictureAtCaret();
    const pic = key ? this.pics.get(key) : undefined;
    if (!pic) return this.fail('그림이 있는 줄에 커서를 두세요.');
    if (!(width >= 2 && width <= 1000 && height >= 2 && height <= 1000)) return this.fail('크기는 2~1000mm 로 정하세요.');
    this.undoManager.stopCapturing();
    this.transact(() => {
      pic.set('w', Math.round(width * 283.465));
      pic.set('h', Math.round(height * 283.465));
    });
    this.undoManager.stopCapturing();
    this.emit('selection');
    return null;
  }

  deletePictureAtCaret(): string | null {
    if (this.readOnly) return this.fail('보기 권한으로는 고칠 수 없습니다.');
    const key = this.pictureAtCaret();
    if (!key) return this.fail('이 편집기로 넣은 그림이 있는 줄에 커서를 두세요.');
    this.undoManager.stopCapturing();
    this.transact(() => this.pics.delete(key));
    this.undoManager.stopCapturing();
    this.emit('selection');
    this.say('그림을 지웠습니다.');
    return null;
  }

  // ── 표 칸 테두리 ────────────────────────────────────────────

  /** 칸 테두리 (블록 또는 커서 칸, 네 변 모두). null = 원래대로 */
  borderCells(style: BorderStyle | null): string | null {
    if (this.readOnly) return '보기 권한으로는 고칠 수 없습니다.';
    const tc = this.tableContext();
    if (!tc) return '표 칸 안에 커서를 두세요.';
    if (style !== null && !BORDER_STYLES.includes(style)) return '테두리 모양이 올바르지 않습니다.';
    const cs = this.cellSel ?? { tkey: tc.tkey, r1: tc.row, c1: tc.col, r2: tc.row, c2: tc.col };
    const t = this.tables.get(cs.tkey)!;
    const rows = tableRows(t);
    const cols = tableCols(t);
    const cells = this.tableCells()
      .filter((c) => c.row >= cs.r1 && c.row <= cs.r2 && c.col >= cs.c1 && c.col <= cs.c2)
      .map((c): [string, string] => [rows[c.row]!, cols[c.col]!]);
    this.ydoc.transact(() => tops.setCellBorder(this.ydoc, cs.tkey, cells, style), LOCAL);
    this.undoManager.stopCapturing();
    this.emit('selection');
    return null;
  }

  // ── 인쇄 ────────────────────────────────────────────────────

  /** 모든 쪽의 SVG (인쇄용) */
  pageSvgs(): string[] {
    return Array.from({ length: this.adapter.pageCount() }, (_, i) => this.hwp.renderPageSvg(i));
  }

  // ── 다른 참여자 ─────────────────────────────────────────────

  peers(): Peer[] {
    const out: Peer[] = [];
    for (const [clientId, raw] of this.awareness.getStates()) {
      const state = raw as AwarenessState;
      if (!state?.user) continue;
      const me = clientId === this.awareness.clientID;
      let sel: Peer['sel'] = null;
      if (!me && state.sel) {
        try {
          const head = this.fromRel(Y.createRelativePositionFromJSON(state.sel.h));
          let anchor = this.fromRel(Y.createRelativePositionFromJSON(state.sel.a));
          if (head) {
            if (!anchor || anchor.key !== head.key) anchor = head;
            const fwd = anchor.idx < head.idx || (anchor.idx === head.idx && anchor.off <= head.off);
            sel = { head, start: fwd ? anchor : head, end: fwd ? head : anchor };
          }
        } catch {
          sel = null;
        }
      }
      out.push({ clientId, me, user: state.user, sel });
    }
    return out;
  }
}

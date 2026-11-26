// 편집기 핵심: 선택 영역, 편집 명령, 한글 조합, 원격 변경 반영.
// 화면 그리기는 view.ts, 키보드·마우스는 input.ts 가 맡는다.

import * as Y from 'yjs';
import type { HwpDocument } from '@rhwp/core';
import { Reconciler, collectChanges } from '../../../src/shared/reconciler.ts';
import type { Changes } from '../../../src/shared/reconciler.ts';
import { getLists, getTables, keyOfList, bodyKey, isBodyKey, paraId, paraText, parseKey, tableKey, cellKey, tableRows, tableCols, emptyCellList } from '../../../src/shared/model.ts';
import type { Tables } from '../../../src/shared/model.ts';
import * as tops from '../../../src/shared/table-ops.ts';
import type { Lists, ParaList } from '../../../src/shared/model.ts';
import { validOverlay, FONT_SIZE_MIN, FONT_SIZE_MAX, SPACING_MIN, SPACING_MAX, INDENT_LIMIT, indentFromPx } from '../../../src/shared/hwp-adapter.ts';
import type { HwpAdapter, HitResult, OverlayKey, TextAttrs, ListRef } from '../../../src/shared/hwp-adapter.ts';
import * as ops from '../../../src/shared/ops.ts';

const { LOCAL } = ops;
const NONE = 0xffffffff;
const COMPOSE_DEFER_MAX_MS = 2000;

/** 글자 크기 목록 (pt) — 도구 모음과 크게/작게 단계 */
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

    this.undoManager = new Y.UndoManager([this.lists, this.tables], { trackedOrigins: new Set([LOCAL]), captureTimeout: 600 });

    this.onDeep = (events, tr) => this.handleChanges(events, tr);
    this.lists.observeDeep(this.onDeep);
    this.tables.observeDeep(this.onDeep);
    this.onAwareness = () => this.emit('awareness');
    awareness.on('change', this.onAwareness);
    awareness.setLocalStateField('user', user);

    this.setCaret(this.firstPos());
  }

  destroy(): void {
    this.lists.unobserveDeep(this.onDeep);
    this.tables.unobserveDeep(this.onDeep);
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
    for (const [k, v] of Object.entries(attrs)) if (v !== null && !validOverlay(k as OverlayKey, v)) return false;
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

  /** rHWP 가 그리는 자간(%) — 리스트 key 의 문단 idx, 글자 c */
  private spacingAt(key: string, idx: number, c: number): number {
    const hp = this.hwpPos({ key, idx, off: c });
    if (!hp) return 0;
    try {
      const len = this.adapter.paraLen(hp.ref, hp.idx);
      return this.adapter.charProps(hp.ref, hp.idx, Math.min(hp.off, Math.max(0, len - 1))).spacings?.[0] ?? 0;
    } catch {
      return 0;
    }
  }

  /**
   * 자간을 delta(%) 만큼 (한/글 Alt+Shift+N / Alt+Shift+W).
   * 고른 글자(또는 고른 표 칸들)는 글자마다 지금 자간에서 더하고 빼며, 고른 것이 없으면 다음에 입력할 글자에.
   */
  adjustSpacing(delta: number): boolean {
    if (this.readOnly) return false;
    const clamp = (v: number): number => Math.max(SPACING_MIN, Math.min(SPACING_MAX, Math.round(v)));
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
      const cur = this.pending?.sp ?? this.spacingAt(s.head.key, s.head.idx, Math.max(0, s.head.off - 1));
      const next = clamp(cur + delta);
      this.pending = { ...this.pending, sp: next };
      this.emit('selection');
      this.say(`자간 ${next}% (다음에 입력할 글자)`);
      return true;
    }
    // 글자 모양 구간마다 지금 자간을 읽고, 그 값에서 더하고 뺀다 (섞인 자간도 차이를 유지).
    const edits: [string, number, number, number, number][] = [];
    for (const [key, idx, from, to] of spans) {
      if (to <= from) continue;
      let pos = 0;
      for (const op of ops.textDeltaOf(this.list(key), idx)) {
        const a = Math.max(pos, from);
        const b = Math.min(pos + op.insert.length, to);
        pos += op.insert.length;
        if (a >= b) continue;
        edits.push([key, idx, a, b, clamp(this.spacingAt(key, idx, a) + delta)]);
      }
    }
    if (!edits.length) return false;
    this.undoManager.stopCapturing();
    this.transact(() => {
      for (const [key, idx, a, b, v] of edits) ops.formatRange(this.list(key), idx, a, idx, b, { sp: v });
    });
    this.undoManager.stopCapturing();
    this.emit('selection');
    const vals = [...new Set(edits.map((e) => e[4]))];
    this.say(vals.length === 1 ? `자간 ${vals[0]}%` : `자간 ${delta > 0 ? '+' : ''}${delta}% (${Math.min(...vals)}~${Math.max(...vals)}%)`);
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

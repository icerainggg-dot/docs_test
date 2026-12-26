// rHWP(HwpDocument) 위에 얹는 얇은 어댑터.
// 본문 구역과 표 셀을 "문단 리스트"라는 하나의 개념으로 다룰 수 있게 해 준다.
//
// rHWP 의 API 는 결과를 JSON 문자열로 돌려주므로, 여기서 읽어 타입을 붙여 돌려준다.

import type { HwpDocument } from '@rhwp/core';

/**
 * 문단 리스트의 rHWP 위치.
 *   - 본문: parent === -1
 *   - 표 셀: parent = 표를 품은 본문 문단 번호, ctrl = 문단 내 컨트롤 번호, cell = 셀 번호
 */
export interface ListRef {
  sec: number;
  parent: number;
  ctrl: number;
  cell: number;
}

/** 글자 서식 (Yjs Y.Text 의 글자 속성) */
export interface TextAttrs {
  /** 원본 문서의 글자모양(CharShape) 번호 */
  cs?: number | null;
  /** 동시편집 중에 덧입힌 서식: 굵게/기울임/밑줄/취소선/글자색 */
  b?: boolean | null;
  i?: boolean | null;
  u?: boolean | null;
  s?: boolean | null;
  col?: string | null;
  /** 글꼴 이름 (모든 언어에 같은 글꼴) */
  ff?: string | null;
  /** 글자 크기 — HWPUNIT(1pt = 100). 예: 1000 = 10pt */
  fs?: number | null;
  /** 자간 % (-50 ~ 50, 모든 언어에 같게) */
  sp?: number | null;
  /** 위첨자('sup')·아래첨자('sub')·보통('none') */
  va?: 'sup' | 'sub' | 'none' | null;
  /** 형광펜(글자 음영) 색 #rrggbb, 'none' = 없음 */
  hl?: string | null;
  /** 장평 % (50 ~ 200, 모든 언어에 같게) */
  rt?: number | null;
}

export type OverlayKey = 'b' | 'i' | 'u' | 's' | 'col' | 'ff' | 'fs' | 'sp' | 'va' | 'hl' | 'rt';

/** 장평 한도 (%) — 한/글과 같게 */
export const RATIO_MIN = 50;
export const RATIO_MAX = 200;

/** 자간 한도 (%) — 한/글과 같게 */
export const SPACING_MIN = -50;
export const SPACING_MAX = 50;

/** 문단 첫 줄 들여쓰기(+)/내어쓰기(−). rHWP applyParaFormat 의 indent 단위(화면 px × 150) */
export const INDENT_PER_PX = 150;
export const INDENT_LIMIT = 1_000_000;
// rHWP 는 indent 가 홀수면 둘째 줄 위치를 잘못 잡는다(약 5배). 그래서 늘 짝수로 만들고 짝수만 받는다.
export const validIndent = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v % 2 === 0 && Math.abs(v) <= INDENT_LIMIT;
/** 화면 px → indent 값 (짝수) */
export const indentFromPx = (px: number): number => 2 * Math.round((px * INDENT_PER_PX) / 2);

/** 글자 크기 한도 (pt). 한/글과 같게 1~4096pt */
export const FONT_SIZE_MIN = 1;
export const FONT_SIZE_MAX = 4096;
/** 글꼴 이름 최대 길이 (한/글 글꼴 이름 칸) */
export const FONT_NAME_MAX = 64;

/** 덧입힌 서식 값이 올바른지 (다른 참여자가 보낸 값도 이것으로 거른다) */
export function validOverlay(key: OverlayKey, v: unknown): boolean {
  switch (key) {
    case 'col':
      return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
    case 'ff':
      return typeof v === 'string' && v.trim().length > 0 && v.length <= FONT_NAME_MAX && !/[\u0000-\u001f\u007f]/.test(v);
    case 'fs':
      return typeof v === 'number' && Number.isInteger(v) && v >= FONT_SIZE_MIN * 100 && v <= FONT_SIZE_MAX * 100;
    case 'sp':
      return typeof v === 'number' && Number.isInteger(v) && v >= SPACING_MIN && v <= SPACING_MAX;
    case 'va':
      return v === 'sup' || v === 'sub' || v === 'none';
    case 'hl':
      return v === 'none' || (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v));
    case 'rt':
      return typeof v === 'number' && Number.isInteger(v) && v >= RATIO_MIN && v <= RATIO_MAX;
    default:
      return typeof v === 'boolean';
  }
}

/** 글자모양 구간 */
export interface ShapeRun {
  len: number;
  cs: number;
}

export interface CursorRect {
  pageIndex: number;
  x: number;
  y: number;
  height: number;
}

export interface SelectionRect extends CursorRect {
  width: number;
}

export interface CellPathStep {
  controlIndex: number;
  cellIndex: number;
  cellParaIndex: number;
}

/** hitTest·moveVertical 이 돌려주는 문서 위치 */
export interface HitResult {
  sectionIndex: number;
  paragraphIndex: number;
  charOffset: number;
  parentParaIndex?: number | null;
  controlIndex?: number;
  cellIndex?: number;
  cellParaIndex?: number;
  cellPath?: CellPathStep[];
  preferredX?: number;
}

export interface LineInfo {
  lineIndex: number;
  lineCount: number;
  charStart: number;
  charEnd: number;
}

export interface PageInfo {
  width: number;
  height: number;
}

export interface TableDims {
  rowCount: number;
  colCount: number;
  cellCount: number;
}

export interface CellInfo {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
}

export interface CharProps {
  charShapeId: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  textColor: string;
  fontFamily: string;
  /** HWPUNIT (1pt = 100) */
  fontSize: number;
  /** 언어별 자간 % (0: 한글) */
  spacings: number[];
  /** 언어별 장평 % */
  ratios: number[];
  superscript: boolean;
  subscript: boolean;
  /** 글자 음영 색 (없으면 #ffffff) */
  shadeColor: string;
}

/** rHWP 에 넘기는 글자 서식 */
interface FormatProps {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  textColor?: string;
  fontSize?: number;
  /** 글꼴 이름. HwpAdapter.applyFormat 이 문서의 글꼴 번호(fontId)로 바꿔 넘긴다. */
  fontName?: string;
  /** 자간. HwpAdapter.applyFormat 이 언어 7개 모두에 같은 값으로 넘긴다. */
  spacing?: number;
  superscript?: boolean;
  subscript?: boolean;
  shadeColor?: string;
  /** 장평. HwpAdapter.applyFormat 이 언어 7개 모두에 같은 값으로 넘긴다. */
  ratio?: number;
}

// ── 문단 모양 (동시편집 중에 덧입힌 값) ──

export type Align = 'justify' | 'left' | 'right' | 'center' | 'distribute' | 'split';
export const ALIGNS: Align[] = ['justify', 'left', 'center', 'right', 'distribute', 'split'];

/**
 * 문단(Y.Map)에 덧입히는 문단 모양.
 *   ind: 첫 줄 들여쓰기(+)/내어쓰기(−), al: 정렬, ls: 줄 간격(%),
 *   ml/mr: 왼쪽/오른쪽 여백, sb/sa: 문단 위/아래 간격, pb: 문단 앞에서 쪽 나눔
 * 길이(ind·ml·mr·sb·sa)는 rHWP applyParaFormat 단위 = 화면 px × 150 = 1pt 당 200.
 */
export interface ParaAttrs {
  ind?: number | null;
  al?: Align | null;
  ls?: number | null;
  ml?: number | null;
  mr?: number | null;
  sb?: number | null;
  sa?: number | null;
  pb?: boolean | null;
}
export type ParaKey = keyof ParaAttrs;
export const PARA_KEYS: ParaKey[] = ['ind', 'al', 'ls', 'ml', 'mr', 'sb', 'sa', 'pb'];
/** 길이 단위: 1pt 당 rHWP 값 */
export const PARA_UNITS_PER_PT = 200;
/** 줄 간격 한도 (%) */
export const LINE_SPACING_MIN = 50;
export const LINE_SPACING_MAX = 500;

/** 문단 모양 값이 올바른지 (다른 참여자가 보낸 값도 이것으로 거른다) */
export function validParaAttr(key: ParaKey, v: unknown): boolean {
  switch (key) {
    case 'ind':
      return validIndent(v);
    case 'al':
      return typeof v === 'string' && (ALIGNS as string[]).includes(v);
    case 'ls':
      return typeof v === 'number' && Number.isInteger(v) && v >= LINE_SPACING_MIN && v <= LINE_SPACING_MAX;
    case 'ml':
    case 'mr':
    case 'sb':
    case 'sa':
      // 들여쓰기와 같은 까닭으로 짝수만 받는다.
      return typeof v === 'number' && Number.isInteger(v) && v % 2 === 0 && v >= 0 && v <= INDENT_LIMIT;
    case 'pb':
      return typeof v === 'boolean';
    default:
      return false;
  }
}

/** 덧입힌 문단 모양 → rHWP applyParaFormat 속성. 덧입힌 것이 없으면 null. */
export function paraToProps(attrs: ParaAttrs): Record<string, unknown> | null {
  let out: Record<string, unknown> | null = null;
  const set = (k: string, v: unknown): void => {
    (out ??= {})[k] = v;
  };
  for (const k of PARA_KEYS) {
    const v = attrs[k];
    if (v === undefined || v === null || !validParaAttr(k, v)) continue;
    switch (k) {
      case 'ind':
        set('indent', v);
        break;
      case 'al':
        set('alignment', v);
        break;
      case 'ls':
        set('lineSpacing', v);
        set('lineSpacingType', 'Percent');
        break;
      case 'ml':
        set('marginLeft', v);
        break;
      case 'mr':
        set('marginRight', v);
        break;
      case 'sb':
        set('spacingBefore', v);
        break;
      case 'sa':
        set('spacingAfter', v);
        break;
      case 'pb':
        set('pageBreakBefore', v);
        break;
    }
  }
  return out;
}

/** rHWP 가 돌려주는 문단 모양 (길이는 화면 px) */
export interface ParaProps {
  alignment: Align;
  lineSpacing: number;
  lineSpacingType: string;
  marginLeft: number;
  marginRight: number;
  indent: number;
  spacingBefore: number;
  spacingAfter: number;
  pageBreakBefore: boolean;
  paraShapeId: number;
}

const NONE = 0xffffffff;
const parse = <T>(s: string): T => JSON.parse(s) as T;

export const bodyRef = (sec: number): ListRef => ({ sec, parent: -1, ctrl: 0, cell: 0 });
export const cellRef = (sec: number, parent: number, ctrl: number, cell: number): ListRef => ({ sec, parent, ctrl, cell });
export const isBody = (ref: ListRef): boolean => ref.parent < 0;

// 덧입힌 서식(Yjs 속성) → rHWP applyCharFormat 속성
const OVERLAY_PROPS: Record<OverlayKey, keyof FormatProps> = {
  b: 'bold',
  i: 'italic',
  u: 'underline',
  s: 'strikethrough',
  col: 'textColor',
  ff: 'fontName',
  fs: 'fontSize',
  sp: 'spacing',
  va: 'superscript',
  hl: 'shadeColor',
  rt: 'ratio',
};
export const OVERLAY_KEYS = Object.keys(OVERLAY_PROPS) as OverlayKey[];

export function overlayToProps(attrs: TextAttrs): FormatProps | null {
  let props: Record<string, unknown> | null = null;
  for (const k of OVERLAY_KEYS) {
    const v = attrs[k];
    if (v === undefined || v === null || !validOverlay(k, v)) continue;
    props ??= {};
    if (k === 'va') {
      props.superscript = v === 'sup';
      props.subscript = v === 'sub';
    } else if (k === 'hl') {
      // 음영 없음은 rHWP 기본값(흰색)과 같다.
      props.shadeColor = v === 'none' ? '#ffffff' : v;
    } else props[OVERLAY_PROPS[k]] = k === 'ff' ? (v as string).trim() : v;
  }
  return props as FormatProps | null;
}

export class HwpAdapter {
  readonly doc: HwpDocument;

  constructor(doc: HwpDocument) {
    this.doc = doc;
  }

  path(ref: ListRef, i: number): string {
    const step: CellPathStep = { controlIndex: ref.ctrl, cellIndex: ref.cell, cellParaIndex: i };
    return JSON.stringify([step]);
  }

  sectionCount(): number {
    return this.doc.getSectionCount();
  }

  paraCount(ref: ListRef): number {
    return isBody(ref)
      ? this.doc.getParagraphCount(ref.sec)
      : this.doc.getCellParagraphCountByPath(ref.sec, ref.parent, this.path(ref, 0));
  }

  paraLen(ref: ListRef, i: number): number {
    return isBody(ref)
      ? this.doc.getParagraphLength(ref.sec, i)
      : this.doc.getCellParagraphLengthByPath(ref.sec, ref.parent, this.path(ref, i));
  }

  text(ref: ListRef, i: number): string {
    const n = this.paraLen(ref, i);
    if (!n) return '';
    return isBody(ref)
      ? this.doc.getTextRange(ref.sec, i, 0, n)
      : this.doc.getTextInCellByPath(ref.sec, ref.parent, this.path(ref, i), 0, n);
  }

  insertText(ref: ListRef, i: number, off: number, text: string): void {
    if (isBody(ref)) this.doc.insertText(ref.sec, i, off, text);
    else this.doc.insertTextInCellByPath(ref.sec, ref.parent, this.path(ref, i), off, text);
  }

  deleteText(ref: ListRef, i: number, off: number, count: number): void {
    if (isBody(ref)) this.doc.deleteText(ref.sec, i, off, count);
    else this.doc.deleteTextInCellByPath(ref.sec, ref.parent, this.path(ref, i), off, count);
  }

  /** 문단 i 를 off 에서 가른다. 새 문단은 i+1 이 된다. */
  split(ref: ListRef, i: number, off: number): void {
    if (isBody(ref)) this.doc.splitParagraph(ref.sec, i, off);
    else this.doc.splitParagraphInCellByPath(ref.sec, ref.parent, this.path(ref, i), off);
  }

  /** 문단 i 를 앞 문단(i-1)에 합친다. */
  merge(ref: ListRef, i: number): void {
    if (isBody(ref)) this.doc.mergeParagraph(ref.sec, i);
    else this.doc.mergeParagraphInCellByPath(ref.sec, ref.parent, this.path(ref, i));
  }

  /** 문단 i 바로 뒤에 빈 문단을 만든다. 표·그림 같은 개체는 원래 문단에 그대로 남는다. */
  insertParaAfter(ref: ListRef, i: number): void {
    if (isBody(ref)) this.doc.insertParagraph(ref.sec, i + 1);
    else this.split(ref, i, this.paraLen(ref, i));
  }

  /** 문단 i 를 없앤다. */
  removePara(ref: ListRef, i: number): void {
    if (isBody(ref)) {
      this.doc.deleteParagraph(ref.sec, i);
      return;
    }
    const len = this.paraLen(ref, i);
    if (len) this.deleteText(ref, i, 0, len);
    this.merge(ref, i);
  }

  /** 문단 전체의 글자모양 구간 */
  runs(ref: ListRef, i: number): ShapeRun[] {
    const n = this.paraLen(ref, i);
    if (!n) return [];
    const raw = parse<{ startOffset: number; endOffset: number; charShapeId: number }[]>(
      isBody(ref)
        ? this.doc.getCharShapeRuns(ref.sec, i, 0, n)
        : this.doc.getCharShapeRunsInCellByPath(ref.sec, ref.parent, this.path(ref, i), 0, n),
    );
    return raw.map((r) => ({ len: r.endOffset - r.startOffset, cs: r.charShapeId }));
  }

  charProps(ref: ListRef, i: number, off: number): CharProps {
    return parse<CharProps>(
      isBody(ref)
        ? this.doc.getCharPropertiesAt(ref.sec, i, off)
        : this.doc.getCellCharPropertiesAtByPath(ref.sec, ref.parent, this.path(ref, i), off),
    );
  }

  setShape(ref: ListRef, i: number, start: number, end: number, cs: number): void {
    if (isBody(ref)) this.doc.setCharShapeId(ref.sec, i, start, end, cs);
    else this.doc.setCharShapeIdInCellByPath(ref.sec, ref.parent, this.path(ref, i), start, end, cs);
  }

  applyFormat(ref: ListRef, i: number, start: number, end: number, props: FormatProps): void {
    const { fontName, spacing, ratio, ...rest } = props;
    // 글꼴은 이름으로 들고 다니고, 문서마다 다른 글꼴 번호는 여기서 찾는다(없으면 문서의 글꼴 목록에 더함).
    const fontId = fontName ? this.doc.findOrCreateFontId(fontName) : -1;
    const out: Record<string, unknown> = { ...rest };
    if (fontId >= 0) out.fontId = fontId;
    if (spacing !== undefined) out.spacings = Array(7).fill(spacing);
    if (ratio !== undefined) out.ratios = Array(7).fill(ratio);
    const json = JSON.stringify(out);
    if (isBody(ref)) this.doc.applyCharFormat(ref.sec, i, start, end, json);
    else this.doc.applyCharFormatInCellByPath(ref.sec, ref.parent, this.path(ref, i), start, end, json);
  }

  /** 문단 첫 줄 들여쓰기(+)/내어쓰기(−), indent 단위(화면 px × 150) */
  paraIndent(ref: ListRef, i: number): number {
    const p = parse<{ indent?: number }>(
      isBody(ref) ? this.doc.getParaPropertiesAt(ref.sec, i) : this.doc.getCellParaPropertiesAtByPath(ref.sec, ref.parent, this.path(ref, i)),
    );
    // rHWP 는 px 소수 한 자리로 돌려주므로 정확한 값이 아니다(±8). 다시 넣을 수 있게 짝수로.
    return indentFromPx(p.indent ?? 0);
  }

  setParaIndent(ref: ListRef, i: number, indent: number): void {
    const json = JSON.stringify({ indent });
    if (isBody(ref)) this.doc.applyParaFormat(ref.sec, i, json);
    else this.doc.applyParaFormatInCellByPath(ref.sec, ref.parent, this.path(ref, i), json);
  }

  /** 문단 모양 (rHWP 가 그리는 값, 길이는 화면 px) */
  paraProps(ref: ListRef, i: number): ParaProps {
    return parse<ParaProps>(
      isBody(ref) ? this.doc.getParaPropertiesAt(ref.sec, i) : this.doc.getCellParaPropertiesAtByPath(ref.sec, ref.parent, this.path(ref, i)),
    );
  }

  paraShapeId(ref: ListRef, i: number): number {
    return this.paraProps(ref, i).paraShapeId;
  }

  /** 문단 모양 번호를 그대로 되돌린다 (덧입힌 모양을 지울 때) */
  setParaShapeId(ref: ListRef, i: number, id: number): void {
    if (isBody(ref)) this.doc.setParaShapeId(ref.sec, i, id);
    else this.doc.setCellParaShapeIdByPath(ref.sec, ref.parent, this.path(ref, i), id);
  }

  applyParaFormat(ref: ListRef, i: number, props: Record<string, unknown>): void {
    const json = JSON.stringify(props);
    if (isBody(ref)) this.doc.applyParaFormat(ref.sec, i, json);
    else this.doc.applyParaFormatInCellByPath(ref.sec, ref.parent, this.path(ref, i), json);
  }

  /** 칸의 테두리·배경 번호 */
  cellBorderFill(sec: number, para: number, ctrl: number, cell: number): number {
    return parse<{ borderFillId: number }>(this.doc.getCellProperties(sec, para, ctrl, cell)).borderFillId;
  }

  /** 칸 배경색을 칠한다 (#rrggbb, 'none' = 배경 없음) */
  fillCell(sec: number, para: number, ctrl: number, cell: number, color: string): void {
    const props = color === 'none' ? { fillType: 'none' } : { fillType: 'solid', fillColor: color };
    this.doc.setCellProperties(sec, para, ctrl, cell, JSON.stringify(props));
  }

  /** 칸의 테두리·배경 번호를 그대로 되돌린다 */
  setCellBorderFill(sec: number, para: number, ctrl: number, cells: { cellIdx: number; id: number }[]): void {
    if (cells.length) this.doc.applyCellBorderFillIds(sec, para, ctrl, JSON.stringify({ cells }));
  }

  /** 문단이 품은 컨트롤(표·그림·구역정의 등) 수. 본문 문단만 조회할 수 있다. */
  controlCount(ref: ListRef, i: number): number {
    if (!isBody(ref)) return 0;
    return parse<number[]>(this.doc.getControlTextPositions(ref.sec, i)).length;
  }

  /** 표의 크기. 표가 아니면 null. */
  tableDims(sec: number, para: number, ctrl: number): TableDims | null {
    try {
      return parse<TableDims>(this.doc.getTableDimensions(sec, para, ctrl));
    } catch {
      return null;
    }
  }

  /** 칸의 위치(왼쪽 위 행·열, 0부터)와 병합 크기 */
  cellInfo(sec: number, para: number, ctrl: number, cell: number): CellInfo {
    return parse<CellInfo>(this.doc.getCellInfo(sec, para, ctrl, cell));
  }

  /** 행 넣기: row 의 아래(below) 또는 위 */
  insertRow(sec: number, para: number, ctrl: number, row: number, below: boolean): void {
    this.doc.insertTableRow(sec, para, ctrl, row, below);
  }

  deleteRow(sec: number, para: number, ctrl: number, row: number): void {
    this.doc.deleteTableRow(sec, para, ctrl, row);
  }

  /** 열 넣기: col 의 오른쪽(right) 또는 왼쪽 */
  insertCol(sec: number, para: number, ctrl: number, col: number, right: boolean): void {
    this.doc.insertTableColumn(sec, para, ctrl, col, right);
  }

  deleteCol(sec: number, para: number, ctrl: number, col: number): void {
    this.doc.deleteTableColumn(sec, para, ctrl, col);
  }

  /** 칸 합치기 (행·열 0부터, 끝 포함) */
  mergeCells(sec: number, para: number, ctrl: number, r1: number, c1: number, r2: number, c2: number): void {
    this.doc.mergeTableCells(sec, para, ctrl, r1, c1, r2, c2);
  }

  /** 합친 칸 나누기 (왼쪽 위 행·열) */
  splitCell(sec: number, para: number, ctrl: number, row: number, col: number): void {
    this.doc.splitTableCell(sec, para, ctrl, row, col);
  }

  /** 빈 문단에 표를 넣는다. rHWP 가 표 뒤에 만드는 빈 문단은 지워서 문단 수를 그대로 둔다. */
  createTable(sec: number, para: number, rows: number, cols: number): void {
    const before = this.doc.getParagraphCount(sec);
    this.doc.createTable(sec, para, 0, rows, cols);
    if (this.doc.getParagraphCount(sec) === before + 1 && this.doc.getParagraphLength(sec, para + 1) === 0) {
      this.doc.deleteParagraph(sec, para + 1);
    }
  }

  deleteTable(sec: number, para: number, ctrl: number): void {
    this.doc.deleteTableControl(sec, para, ctrl);
  }

  /** 칸의 너비·높이 (HWPUNIT) */
  cellSize(sec: number, para: number, ctrl: number, cell: number): { width: number; height: number } {
    const p = parse<{ width: number; height: number }>(this.doc.getCellProperties(sec, para, ctrl, cell));
    return { width: p.width, height: p.height };
  }

  /** 여러 칸의 너비·높이를 한꺼번에 늘이거나 줄인다 (HWPUNIT) */
  resizeCells(sec: number, para: number, ctrl: number, changes: { cellIdx: number; widthDelta?: number; heightDelta?: number }[]): void {
    if (changes.length) this.doc.resizeTableCells(sec, para, ctrl, JSON.stringify(changes));
  }

  /** 표 칸들의 화면 위치 */
  cellBoxes(sec: number, para: number, ctrl: number): (CellInfo & { cellIdx: number; pageIndex: number; x: number; y: number; w: number; h: number })[] {
    return parse(this.doc.getTableCellBboxes(sec, para, ctrl));
  }

  /** 컨트롤이 표이면 셀 수를, 아니면 0 을 돌려준다. */
  tableCellCount(sec: number, para: number, ctrl: number): number {
    try {
      return parse<{ cellCount?: number }>(this.doc.getTableDimensions(sec, para, ctrl)).cellCount || 0;
    } catch {
      return 0;
    }
  }

  // ── 화면 좌표 관련 (편집기 전용) ─────────────────────────────

  cursorRect(ref: ListRef, i: number, off: number): CursorRect {
    return parse<CursorRect>(
      isBody(ref)
        ? this.doc.getCursorRect(ref.sec, i, off)
        : this.doc.getCursorRectByPath(ref.sec, ref.parent, this.path(ref, i), off),
    );
  }

  selectionRects(ref: ListRef, i1: number, o1: number, i2: number, o2: number): SelectionRect[] {
    return parse<SelectionRect[]>(
      isBody(ref)
        ? this.doc.getSelectionRects(ref.sec, i1, o1, i2, o2)
        : this.doc.getSelectionRectsInCellByPath(ref.sec, ref.parent, this.path(ref, i1), i1, o1, i2, o2),
    );
  }

  lineInfo(ref: ListRef, i: number, off: number): LineInfo {
    return parse<LineInfo>(
      isBody(ref)
        ? this.doc.getLineInfo(ref.sec, i, off)
        : this.doc.getLineInfoInCell(ref.sec, ref.parent, ref.ctrl, ref.cell, i, off),
    );
  }

  moveVertical(ref: ListRef, i: number, off: number, delta: number, preferredX: number): HitResult {
    return parse<HitResult>(
      isBody(ref)
        ? this.doc.moveVertical(ref.sec, i, off, delta, preferredX, NONE, NONE, NONE, NONE)
        : this.doc.moveVerticalByPath(ref.sec, ref.parent, this.path(ref, i), off, delta, preferredX),
    );
  }

  hitTest(page: number, x: number, y: number): HitResult {
    return parse<HitResult>(this.doc.hitTest(page, x, y));
  }

  pageCount(): number {
    return this.doc.pageCount();
  }

  pageInfo(page: number): PageInfo {
    return parse<PageInfo>(this.doc.getPageInfo(page));
  }
}

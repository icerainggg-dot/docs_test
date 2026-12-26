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
  /** 문단 머리: 'num' = 문단 번호(1. 가. 1) …), 그 밖에는 글머리표 글자 */
  hd?: string | null;
  /** 문단 번호·글머리표 수준 (0~6) */
  lv?: number | null;
  /** 스타일 번호 (원본 문서의 스타일 목록) */
  st?: number | null;
}
export type ParaKey = keyof ParaAttrs;
export const PARA_KEYS: ParaKey[] = ['ind', 'al', 'ls', 'ml', 'mr', 'sb', 'sa', 'pb', 'hd', 'lv', 'st'];
/** 고를 수 있는 글머리표 글자 */
export const BULLETS = ['●', '○', '■', '□', '◆', '◇', '-', '※', '▶', '✓'];
export const MAX_LEVEL = 6;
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
    case 'hd':
      return v === 'num' || (typeof v === 'string' && BULLETS.includes(v));
    case 'lv':
      return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_LEVEL;
    case 'st':
      return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1000;
    default:
      return false;
  }
}

/**
 * 덧입힌 문단 모양 → rHWP applyParaFormat 속성. 덧입힌 것이 없으면 null.
 * 스타일(st)은 따로 입히므로 여기에 넣지 않는다. 문단 머리(hd)는 headId 로 문서 안 번호를 찾는다.
 */
export function paraToProps(attrs: ParaAttrs, headId?: (hd: string) => number): Record<string, unknown> | null {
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
      case 'hd':
        if (!headId) break;
        set('headType', v === 'num' ? 'Number' : 'Bullet');
        set('numberingId', headId(v as string));
        set('paraLevel', validParaAttr('lv', attrs.lv) ? attrs.lv : 0);
        break;
    }
  }
  return out;
}

// ── 쪽 설정 (구역마다) ──

/** 편집 용지 (HWPUNIT, 1mm = 283.465) */
export interface PageSetup {
  width: number;
  height: number;
  landscape: boolean;
  marginLeft: number;
  marginRight: number;
  marginTop: number;
  marginBottom: number;
  marginHeader: number;
  marginFooter: number;
}
export const PAGE_KEYS: (keyof PageSetup)[] = ['width', 'height', 'landscape', 'marginLeft', 'marginRight', 'marginTop', 'marginBottom', 'marginHeader', 'marginFooter'];

export function validPageSetup(v: unknown): v is PageSetup {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  return PAGE_KEYS.every((k) => (k === 'landscape' ? typeof o[k] === 'boolean' : typeof o[k] === 'number' && Number.isInteger(o[k]) && (o[k] as number) >= 0 && (o[k] as number) <= 300_000));
}

/** 쪽 번호: 위치 0 없음, 1~3 위 왼쪽·가운데·오른쪽, 4~6 아래 왼쪽·가운데·오른쪽, 7·8 바깥쪽 위·아래 */
export interface PageNumber {
  pos: number;
  dash: boolean;
}
export const validPageNumber = (v: unknown): v is PageNumber =>
  !!v && typeof v === 'object' && Number.isInteger((v as PageNumber).pos) && (v as PageNumber).pos >= 0 && (v as PageNumber).pos <= 10 && typeof (v as PageNumber).dash === 'boolean';

/** 머리말·꼬리말: 글(줄바꿈으로 문단 나눔)과 정렬 */
export interface HeaderFooter {
  text: string;
  align: Align;
}
export const HF_TEXT_MAX = 500;
export const validHeaderFooter = (v: unknown): v is HeaderFooter =>
  !!v && typeof v === 'object' && typeof (v as HeaderFooter).text === 'string' && (v as HeaderFooter).text.length <= HF_TEXT_MAX && ALIGNS.includes((v as HeaderFooter).align);

/** 표 칸 테두리 (네 변 모두) */
export const BORDER_STYLES = ['solid', 'thick', 'double', 'dotted', 'dashed', 'none'] as const;
export type BorderStyle = (typeof BORDER_STYLES)[number];
/** 테두리 모양 → rHWP 선 { type, width } (type: 0 없음 1 실선 2 긴 점선 3 점선 8 이중선, width: 0.1mm 단계 번호) */
export function borderLine(b: BorderStyle): { type: number; width: number; color: string } {
  switch (b) {
    case 'thick':
      return { type: 1, width: 5, color: '#000000' };
    case 'double':
      return { type: 8, width: 3, color: '#000000' };
    case 'dotted':
      return { type: 3, width: 1, color: '#000000' };
    case 'dashed':
      return { type: 2, width: 1, color: '#000000' };
    case 'none':
      return { type: 0, width: 0, color: '#000000' };
    default:
      return { type: 1, width: 1, color: '#000000' };
  }
}

/** 그림 확장자 */
export const PIC_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'bmp'];
export const PIC_MAX_BYTES = 5 * 1024 * 1024;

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

  /** 문단의 스타일 번호 */
  styleId(ref: ListRef, i: number): number {
    const raw = isBody(ref) ? this.doc.getStyleAt(ref.sec, i) : this.doc.getCellStyleAt(ref.sec, ref.parent, ref.ctrl, ref.cell, i);
    return parse<{ id: number }>(raw).id;
  }

  /** 문단에 스타일을 입힌다 (문단 모양만 바뀌고 글자 모양은 그대로) */
  applyStyle(ref: ListRef, i: number, id: number): void {
    if (isBody(ref)) this.doc.applyStyle(ref.sec, i, id);
    else this.doc.applyCellStyle(ref.sec, ref.parent, ref.ctrl, ref.cell, i, id);
  }

  styles(): { id: number; name: string; type: number; paraShapeId: number; charShapeId: number }[] {
    return parse(this.doc.getStyleList());
  }

  private readonly heads = new Map<string, number>();
  /** 문단 번호('num')·글머리표(글자)의 문서 안 번호. 없으면 만든다. */
  headId(hd: string): number {
    let id = this.heads.get(hd);
    if (id === undefined) {
      id = hd === 'num' ? this.doc.ensureDefaultNumbering() : this.doc.ensureDefaultBullet(hd);
      this.heads.set(hd, id);
    }
    return id;
  }

  // ── 쪽 설정 ──

  pageSetup(sec: number): PageSetup {
    return parse<PageSetup>(this.doc.getPageDef(sec));
  }

  setPageSetup(sec: number, p: PageSetup): void {
    const out: Record<string, unknown> = {};
    for (const k of PAGE_KEYS) out[k] = p[k];
    this.doc.setPageDef(sec, JSON.stringify(out));
  }

  columns(sec: number): number {
    return parse<{ columnCount: number }>(this.doc.getColumnDef(sec)).columnCount || 1;
  }

  setColumns(sec: number, n: number): void {
    this.doc.setColumnDef(sec, n, 0, 1, n > 1 ? 1134 : 0);
  }

  pageNumber(sec: number): PageNumber {
    const r = parse<{ exists: boolean; position?: number; dash?: boolean }>(this.doc.getPageNumberPosition(sec));
    return r.exists ? { pos: r.position ?? 0, dash: !!r.dash } : { pos: 0, dash: false };
  }

  setPageNumber(sec: number, p: PageNumber): void {
    // 없애기도 위치 0 으로 한다 (컨트롤을 지우면 같은 문단의 표 번호가 밀릴 수 있다)
    this.doc.setPageNumberPosition(sec, p.pos, 0, p.dash);
  }

  headerFooter(sec: number, header: boolean): (HeaderFooter & { exists: true }) | { exists: false } {
    const r = parse<{ exists: boolean; text?: string }>(this.doc.getHeaderFooter(sec, header, 0));
    if (!r.exists) return { exists: false };
    let align: Align = 'justify';
    try {
      align = parse<{ alignment: Align }>(this.doc.getParaPropertiesInHf(sec, header, 0, 0)).alignment;
    } catch {
      /* 기본 정렬 */
    }
    return { exists: true, text: r.text ?? '', align };
  }

  /** 머리말·꼬리말 글을 바꾼다 (없으면 만든다). 원래 글자 모양은 첫 문단 것을 따른다. */
  setHeaderFooter(sec: number, header: boolean, hf: HeaderFooter): void {
    let cur = parse<{ exists: boolean; paraCount?: number; text?: string }>(this.doc.getHeaderFooter(sec, header, 0));
    if (!cur.exists) {
      this.doc.createHeaderFooter(sec, header, 0);
      cur = parse(this.doc.getHeaderFooter(sec, header, 0));
    }
    for (let n = cur.paraCount ?? 1; n > 1; n--) this.doc.mergeParagraphInHeaderFooter(sec, header, 0, 1);
    const len = parse<{ charCount: number }>(this.doc.getHeaderFooterParaInfo(sec, header, 0, 0)).charCount;
    if (len) this.doc.deleteTextInHeaderFooter(sec, header, 0, 0, 0, len);
    const lines = hf.text.replace(/\r/g, '').split('\n');
    lines.forEach((line, i) => {
      if (i > 0) this.doc.splitParagraphInHeaderFooter(sec, header, 0, i - 1, lines[i - 1]!.length);
      if (line) this.doc.insertTextInHeaderFooter(sec, header, 0, i, 0, line);
    });
    for (let i = 0; i < lines.length; i++) this.doc.applyParaFormatInHf(sec, header, 0, i, JSON.stringify({ alignment: hf.align }));
  }

  /** 새로 만든 머리말·꼬리말을 없앤다 */
  deleteHeaderFooter(sec: number, header: boolean): void {
    this.doc.deleteHeaderFooter(sec, header, 0);
  }

  // ── 그림 ──

  /** 본문 문단의 글자 처음에 글자처럼 다루는 그림을 넣는다 (크기 HWPUNIT) */
  insertPicture(sec: number, para: number, data: Uint8Array, width: number, height: number, naturalW: number, naturalH: number, ext: string, desc: string): void {
    const r = parse<{ controlIdx: number }>(this.doc.insertPicture(sec, para, 0, '', data, width, height, naturalW, naturalH, ext, desc));
    this.doc.setPictureProperties(sec, para, r.controlIdx, JSON.stringify({ treatAsChar: true }));
  }

  pictureSize(sec: number, para: number, ctrl: number): { width: number; height: number } | null {
    try {
      return parse<{ width: number; height: number }>(this.doc.getPictureProperties(sec, para, ctrl));
    } catch {
      return null;
    }
  }

  setPictureSize(sec: number, para: number, ctrl: number, width: number, height: number): void {
    this.doc.setPictureProperties(sec, para, ctrl, JSON.stringify({ width, height }));
  }

  deletePicture(sec: number, para: number, ctrl: number): void {
    this.doc.deletePictureControl(sec, para, ctrl);
  }

  /** 칸의 테두리·배경 번호 */
  cellBorderFill(sec: number, para: number, ctrl: number, cell: number): number {
    return parse<{ borderFillId: number }>(this.doc.getCellProperties(sec, para, ctrl, cell)).borderFillId;
  }

  /** 칸 배경색(#rrggbb, 'none' = 배경 없음)과 테두리를 칠한다 */
  styleCell(sec: number, para: number, ctrl: number, cell: number, fill: string | undefined, border: BorderStyle | undefined): void {
    const props: Record<string, unknown> = {};
    if (fill) Object.assign(props, fill === 'none' ? { fillType: 'none' } : { fillType: 'solid', fillColor: fill });
    if (border) {
      const line = borderLine(border);
      Object.assign(props, { borderLeft: line, borderRight: line, borderTop: line, borderBottom: line });
    }
    if (Object.keys(props).length) this.doc.setCellProperties(sec, para, ctrl, cell, JSON.stringify(props));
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

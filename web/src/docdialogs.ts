// 한글 편집 화면의 둘째 도구 줄(문단·글자 모양)과 대화상자들:
// 글자 모양, 문단 모양, 찾기·바꾸기, 문자표, 칸 배경·테두리, 칸 넣기·지우기, 편집 용지, 다단, 쪽 번호,
// 머리말·꼬리말, 그림, 단축키 안내, 인쇄

import { h } from './api.ts';
import { formDialog } from './shell.ts';
import { ALIGN_NAMES } from './editor/editor.ts';
import type { Editor, FormatState } from './editor/editor.ts';
import type { View } from './editor/view.ts';
import type { InputUi } from './editor/input.ts';
import { BULLETS, PIC_EXTS, PIC_MAX_BYTES, RATIO_MIN, RATIO_MAX, SPACING_MIN, SPACING_MAX, LINE_SPACING_MIN, LINE_SPACING_MAX, FONT_SIZE_MIN, FONT_SIZE_MAX } from '../../src/shared/hwp-adapter.ts';
import type { Align, TextAttrs, BorderStyle } from '../../src/shared/hwp-adapter.ts';

type Flash = (msg: string) => void;

const keepFocus = (e: Event): void => e.preventDefault();

/** 형광펜 색 */
const HIGHLIGHTS: [string, string][] = [
  ['#ffff00', '노랑'],
  ['#92d050', '연두'],
  ['#00ffff', '하늘'],
  ['#ff99cc', '분홍'],
  ['#ffc000', '주황'],
  ['#d9d9d9', '회색'],
];

/** 칸 배경색 (공문서 표 머리에 흔한 옅은 색) */
const CELL_FILLS: [string, string][] = [
  ['#d9d9d9', '회색'],
  ['#f2f2f2', '옅은 회색'],
  ['#deeaf6', '옅은 파랑'],
  ['#e2efd9', '옅은 초록'],
  ['#fff2cc', '옅은 노랑'],
  ['#fbe4d5', '옅은 주황'],
  ['#ededed', '밝은 회색'],
  ['#bdd6ee', '파랑'],
];

const LINE_SPACINGS = [100, 130, 150, 160, 180, 200, 250, 300];

/** 문자표: 공문서·보고서에 자주 쓰는 기호 */
export const SYMBOLS: [string, string][] = [
  ['문장 부호', '※ · ㆍ ‧ … ‥ 〃 ´ ¨ ‘ ’ “ ” 「 」 『 』 【 】 〈 〉 《 》 〔 〕 ＜ ＞ ～'],
  ['도형', '○ ● ◎ ◯ □ ■ ◇ ◆ △ ▲ ▽ ▼ ◁ ◀ ▷ ▶ ◈ ▣ ☆ ★ ♡ ♥ ✓ ✔ ✗ ☐ ☑'],
  ['화살표', '→ ← ↑ ↓ ↔ ⇒ ⇔ ☞ ☜ ➜ ↗ ↘'],
  ['번호', '① ② ③ ④ ⑤ ⑥ ⑦ ⑧ ⑨ ⑩ ⑪ ⑫ ⑬ ⑭ ⑮ ⑴ ⑵ ⑶ ⑷ ⑸ ⑹ ⑺ ⑻ ⑼ ⑽ ㉠ ㉡ ㉢ ㉣ ㉤ ㉥ ㉦ ㉧ ㉮ ㉯ ㉰ ㉱ ㉲ ㉳ Ⅰ Ⅱ Ⅲ Ⅳ Ⅴ Ⅵ Ⅶ Ⅷ Ⅸ Ⅹ ⅰ ⅱ ⅲ ⅳ ⅴ'],
  ['수학·단위', '± × ÷ ≠ ≤ ≥ ≒ ∞ ∴ ∵ √ ∑ % ‰ ° ′ ″ ℃ ㎜ ㎝ ㎞ ㎡ ㎥ ㎎ ㎏ ㎖ ℓ ㏊ ₩ $ € ¥'],
  ['기타', '㈜ ㈔ ☎ ☏ № ™ © ® § ¶ † ‡'],
];

// ── 둘째 도구 줄 ──────────────────────────────────────────────

export interface FormatBar {
  el: HTMLElement;
  refresh(): void;
  cleanup(): void;
}

/** 아래로 펼치는 메뉴. 단추 아래에 띄우고, 바깥을 누르면 닫는다. */
function dropMenu(button: HTMLButtonElement, label: string, items: ([string, () => void, (() => boolean)?] | null)[]): { menu: HTMLElement; cleanup(): void } {
  const menu = h('div', { class: 'menu', role: 'menu', hidden: true, 'aria-label': label });
  const close = (): void => {
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  };
  const entries: { el: HTMLButtonElement; enabled?: () => boolean }[] = [];
  for (const item of items) {
    if (!item) {
      menu.append(h('hr', {}));
      continue;
    }
    const [text, run, enabled] = item;
    const el = h('button', { type: 'button', role: 'menuitem', class: text.endsWith('지우기') ? 'danger' : '', onmousedown: keepFocus, onclick: () => { close(); run(); } }, text);
    entries.push({ el, enabled });
    menu.append(el);
  }
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', () => {
    if (!menu.hidden) return close();
    for (const e of entries) e.el.disabled = e.enabled ? !e.enabled() : false;
    const r = button.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 220))}px`;
    menu.style.top = `${r.bottom + 4}px`;
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
  });
  const onDown = (e: Event): void => {
    if (!menu.hidden && !menu.contains(e.target as Node) && !button.contains(e.target as Node)) close();
  };
  document.addEventListener('pointerdown', onDown);
  document.body.append(menu);
  return {
    menu,
    cleanup() {
      document.removeEventListener('pointerdown', onDown);
      menu.remove();
    },
  };
}

export type FormatUi = Required<Pick<InputUi, 'find' | 'symbols' | 'charShape' | 'paraShape' | 'print' | 'help' | 'cellFill' | 'pageSetup' | 'style'>> & {
  columns(): void;
  pageNumber(): void;
  headerFooter(header: boolean): void;
  pictureFile(): void;
  pictureSize(): void;
};

export function formatBar(ed: Editor, view: View, flash: Flash, ui: FormatUi): FormatBar {
  const ro = ed.readOnly;
  const report = (err: string | null | boolean | undefined): void => {
    if (typeof err === 'string') flash(err);
    else if (err === false) flash(ed.readOnly ? '보기 권한으로는 고칠 수 없습니다.' : '이 자리에서는 쓸 수 없습니다.');
    view.focus();
  };
  const btn = (label: string | Node, title: string, fn: () => void, cls = '', disabled = false): HTMLButtonElement =>
    h('button', { class: `tool ${cls}`, type: 'button', title, 'aria-label': title, disabled, onmousedown: keepFocus, onclick: fn }, label);

  // 정렬
  const alignIcon = (al: Align): SVGElement => {
    const lines: Record<Align, [number, number][]> = {
      justify: [[2, 16], [2, 16], [2, 16], [2, 16]],
      left: [[2, 16], [2, 11], [2, 16], [2, 9]],
      center: [[2, 16], [5, 13], [2, 16], [6, 12]],
      right: [[2, 16], [7, 16], [2, 16], [9, 16]],
      distribute: [[2, 16], [2, 16], [2, 16], [2, 16]],
      split: [[2, 16], [2, 16], [2, 16], [2, 16]],
    };
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 18 18');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('aria-hidden', 'true');
    lines[al].forEach(([x1, x2], i) => {
      const l = document.createElementNS(ns, 'line');
      const y = 3 + i * 4;
      l.setAttribute('x1', String(x1));
      l.setAttribute('x2', String(x2));
      l.setAttribute('y1', String(y));
      l.setAttribute('y2', String(y));
      l.setAttribute('stroke', 'currentColor');
      l.setAttribute('stroke-width', '1.6');
      if (al === 'distribute' && i === 3) l.setAttribute('stroke-dasharray', '2 2');
      svg.append(l);
    });
    return svg;
  };
  const alignKeys: Record<Align, string> = { justify: 'M', left: 'L', center: 'C', right: 'R', distribute: 'T', split: 'D' };
  const alignBtns = (['justify', 'left', 'center', 'right', 'distribute'] as Align[]).map((al) => {
    const b = btn(alignIcon(al), `${ALIGN_NAMES[al]} 정렬 (Ctrl+Shift+${alignKeys[al]})`, () => report(ed.setAlign(al)), 'align', ro);
    b.dataset.align = al;
    b.setAttribute('aria-pressed', 'false');
    return b;
  });

  // 줄 간격
  const lsSel = h('select', { class: 'tool line-spacing', title: '줄 간격 (Alt+Shift+A 좁게 / Alt+Shift+Z 넓게)', 'aria-label': '줄 간격', disabled: ro });
  const lsCustom = h('option', { value: '' }, '');
  lsSel.append(lsCustom, ...LINE_SPACINGS.map((v) => h('option', { value: String(v) }, `${v}%`)), h('option', { value: 'other' }, '직접…'));
  lsSel.addEventListener('change', async () => {
    let v = lsSel.value;
    if (v === 'other') {
      const r = await formDialog('줄 간격', [{ name: 'ls', label: `줄 간격 (%, ${LINE_SPACING_MIN}~${LINE_SPACING_MAX})`, value: String(ed.paraState().lineSpacing || 160), type: 'number', min: LINE_SPACING_MIN, max: LINE_SPACING_MAX, step: 5 }], '바꾸기');
      v = r?.ls ?? '';
    }
    refresh();
    if (v) report(ed.setParaAttrs({ ls: Math.round(Number(v)) }));
    else view.focus();
  });

  // 첨자·형광펜
  const supBtn = btn(h('span', {}, 'x', h('sup', {}, '2')), '위첨자 (Alt+Shift+P)', () => report(ed.toggleScript('sup')), 'script', ro);
  const subBtn = btn(h('span', {}, 'x', h('sub', {}, '2')), '아래첨자 (Alt+Shift+S)', () => report(ed.toggleScript('sub')), 'script', ro);
  supBtn.dataset.script = 'sup';
  subBtn.dataset.script = 'sub';
  let lastHl = '#ffff00';
  const hlMark = h('span', { class: 'hl-mark' }, '가');
  const showHl = (): void => {
    hlMark.style.background = lastHl;
  };
  showHl();
  const hlBtn = btn(hlMark, '형광펜 (고른 글자에 칠하기)', () => report(ed.setHighlight(lastHl)), 'hl-apply', ro);
  const hlMenu = h('div', { class: 'menu color-menu', role: 'menu', hidden: true, 'aria-label': '형광펜 색' });
  const hlGrid = h('div', { class: 'swatches' });
  for (const [c, name] of HIGHLIGHTS) {
    hlGrid.append(
      h('button', {
        type: 'button',
        role: 'menuitem',
        class: 'swatch',
        title: name,
        'aria-label': `형광펜 ${name}`,
        style: `background:${c}`,
        onmousedown: keepFocus,
        onclick: () => {
          hlMenu.hidden = true;
          lastHl = c;
          showHl();
          report(ed.setHighlight(c));
        },
      }),
    );
  }
  hlMenu.append(hlGrid, h('hr', {}), h('button', { type: 'button', role: 'menuitem', onmousedown: keepFocus, onclick: () => { hlMenu.hidden = true; report(ed.setHighlight('none')); } }, '형광펜 지우기'));
  const hlMore = btn('▾', '형광펜 색 고르기', () => {
    if (!hlMenu.hidden) return void (hlMenu.hidden = true);
    const r = hlMore.getBoundingClientRect();
    hlMenu.style.left = `${Math.max(8, Math.min(r.left - 40, window.innerWidth - 200))}px`;
    hlMenu.style.top = `${r.bottom + 4}px`;
    hlMenu.hidden = false;
  }, 'hl-more', ro);
  const onDocDown = (e: Event): void => {
    if (!hlMenu.hidden && !hlMenu.contains(e.target as Node) && e.target !== hlMore) hlMenu.hidden = true;
  };
  document.addEventListener('pointerdown', onDocDown);
  document.body.append(hlMenu);

  const fillBtn = btn('칸 배경', '표 칸 배경색 (칸 블록에서 C)', () => ui.cellFill(), 'text-tool', ro);

  // 스타일 (F6)
  const styles = ed.paraStyles();
  const stSel = h('select', { class: 'tool style-select', title: '스타일 (F6)', 'aria-label': '스타일', disabled: ro || !styles.length });
  stSel.append(...styles.map((x) => h('option', { value: String(x.id) }, x.name)));
  stSel.addEventListener('change', () => report(ed.applyParaStyle(Number(stSel.value))));

  // 문단 번호·글머리표
  const numBtn = btn('1.', '문단 번호 (Ctrl+Shift+Insert) — 1. 가. 1) 가) … 수준은 Ctrl+숫자패드 −/+', () => report(ed.toggleHead('num')), 'head', ro);
  let lastBullet = '●';
  const bulBtn = btn('●', '글머리표 (Ctrl+Shift+Delete)', () => report(ed.toggleHead(lastBullet)), 'head hl-apply', ro);
  const bulMore = btn('▾', '글머리표 모양 고르기', () => undefined, 'hl-more', ro);
  const bulMenu = dropMenu(bulMore, '글머리표 모양', BULLETS.map((b): [string, () => void] => [`${b}  글머리표`, () => {
    lastBullet = b;
    bulBtn.textContent = b;
    report(ed.toggleHead(b));
  }]));
  const lvDown = btn('⇥', '한 수준 감소 (Ctrl+숫자패드 −) — 번호를 안쪽으로', () => report(ed.stepLevel(1)), 'head', ro);
  const lvUp = btn('⇤', '한 수준 증가 (Ctrl+숫자패드 +) — 번호를 바깥쪽으로', () => report(ed.stepLevel(-1)), 'head', ro);

  // 쪽 메뉴
  const pageBtn = btn('쪽 ▾', '쪽: 편집 용지·다단·쪽 번호·머리말·꼬리말', () => undefined, 'text-tool', ro);
  const pageMenu = dropMenu(pageBtn, '쪽', [
    ['편집 용지… (F7)', () => ui.pageSetup()],
    ['다단…', () => ui.columns()],
    ['쪽 번호…', () => ui.pageNumber()],
    null,
    ['머리말…', () => ui.headerFooter(true)],
    ['꼬리말…', () => ui.headerFooter(false)],
    null,
    ['쪽 나누기 (Ctrl+Enter)', () => report(ed.pageBreak())],
  ]);
  // 그림 메뉴
  const picBtn = btn('그림 ▾', '그림 넣기·크기·지우기', () => undefined, 'text-tool', ro);
  const picMenu = dropMenu(picBtn, '그림', [
    ['그림 넣기…', () => ui.pictureFile()],
    ['그림 크기…', () => ui.pictureSize(), () => !!ed.pictureAtCaret()],
    ['그림 지우기', () => report(ed.deletePictureAtCaret()), () => !!ed.pictureAtCaret()],
  ]);

  const el = h(
    'div',
    { class: 'toolbar formatbar', role: 'toolbar', 'aria-label': '문단·글자 모양' },
    stSel,
    h('span', { class: 'sep' }),
    ...alignBtns,
    h('span', { class: 'sep' }),
    lsSel,
    h('span', { class: 'sep' }),
    supBtn,
    subBtn,
    h('span', { class: 'split' }, hlBtn, hlMore),
    h('span', { class: 'sep' }),
    btn('글자…', '글자 모양 (Alt+L)', () => ui.charShape(), 'text-tool', ro),
    btn('문단…', '문단 모양 (Alt+T)', () => ui.paraShape(), 'text-tool', ro),
    btn('모양 복사', '모양 복사 (Alt+C) — 커서 자리 모양을 담고, 고른 곳에서 다시 누르면 입힙니다', () => ed.copyShape(), 'text-tool', ro),
    h('span', { class: 'sep' }),
    numBtn,
    h('span', { class: 'split' }, bulBtn, bulMore),
    lvDown,
    lvUp,
    h('span', { class: 'sep' }),
    pageBtn,
    picBtn,
    fillBtn,
    h('span', { class: 'sep' }),
    btn('찾기', '찾기 (Ctrl+F) · 바꾸기 (Ctrl+H)', () => ui.find(false), 'text-tool'),
    btn('문자표', '문자표 (Ctrl+F10)', () => ui.symbols(), 'text-tool', ro),
    btn('인쇄', '인쇄 (Ctrl+P)', () => ui.print(), 'text-tool'),
    h('span', { class: 'grow' }),
    btn('?', '단축키 안내 (F1)', () => ui.help(), 'text-tool help-tool'),
  );

  function refresh(): void {
    const ps = ed.paraState();
    const fs = ed.formatState();
    for (const b of alignBtns) b.setAttribute('aria-pressed', String(b.dataset.align === ps.align));
    if (document.activeElement !== stSel && styles.length) stSel.value = String(ed.styleAt());
    const head = ed.headAt();
    numBtn.setAttribute('aria-pressed', String(head.hd === 'num'));
    bulBtn.setAttribute('aria-pressed', String(!!head.hd && head.hd !== 'num'));
    lvDown.disabled = lvUp.disabled = ro || !head.hd;
    supBtn.setAttribute('aria-pressed', String(fs.sup));
    subBtn.setAttribute('aria-pressed', String(fs.sub));
    if (document.activeElement !== lsSel) {
      const v = ps.lineSpacing;
      const known = LINE_SPACINGS.includes(v);
      lsCustom.hidden = known || !v;
      lsCustom.value = known || !v ? '' : String(v);
      lsCustom.textContent = v ? `${v}%` : '고정';
      lsSel.value = known ? String(v) : lsCustom.value;
    }
    fillBtn.disabled = ro || !ed.tableContext();
  }

  return {
    el,
    refresh,
    cleanup() {
      bulMenu.cleanup();
      pageMenu.cleanup();
      picMenu.cleanup();
      document.removeEventListener('pointerdown', onDocDown);
      hlMenu.remove();
    },
  };
}

// ── 글자 모양 (Alt+L) ─────────────────────────────────────────

export async function charShapeDialog(ed: Editor, flash: Flash): Promise<void> {
  if (ed.readOnly) return flash('보기 권한으로는 고칠 수 없습니다.');
  const st: FormatState = ed.formatState();
  const pos = st.sup ? 'sup' : st.sub ? 'sub' : 'none';
  const hlOpts: [string, string][] = [['none', '없음'], ...HIGHLIGHTS];
  if (st.hl && !hlOpts.some(([c]) => c === st.hl)) hlOpts.push([st.hl, st.hl]);
  const v = await formDialog(
    '글자 모양',
    [
      { name: 'size', label: '크기 (pt)', value: st.size ? String(st.size) : '', type: 'number', min: FONT_SIZE_MIN, max: FONT_SIZE_MAX, step: 0.5 },
      { name: 'ratio', label: `장평 (%, ${RATIO_MIN}~${RATIO_MAX})`, value: String(st.ratio), type: 'number', min: RATIO_MIN, max: RATIO_MAX, hint: '글자 폭. 100% 가 보통 (Alt+Shift+J / K)' },
      { name: 'spacing', label: `자간 (%, ${SPACING_MIN}~${SPACING_MAX})`, value: String(st.spacing), type: 'number', min: SPACING_MIN, max: SPACING_MAX, hint: '글자 사이. 0% 가 보통 (Alt+Shift+N / W)' },
      { name: 'pos', label: '위치', value: pos, type: 'select', options: [['none', '보통'], ['sup', '위첨자'], ['sub', '아래첨자']] },
      { name: 'hl', label: '형광펜', value: st.hl || 'none', type: 'select', options: hlOpts },
      { name: 'b', label: '굵게', value: st.b ? '1' : '', type: 'checkbox' },
      { name: 'i', label: '기울임', value: st.i ? '1' : '', type: 'checkbox' },
      { name: 'u', label: '밑줄', value: st.u ? '1' : '', type: 'checkbox' },
      { name: 's', label: '취소선', value: st.s ? '1' : '', type: 'checkbox' },
    ],
    '바꾸기',
  );
  if (!v) return;
  const attrs: TextAttrs = {};
  const num = (x: string | undefined): number | null => (x === undefined || x.trim() === '' ? null : Number(x));
  const size = num(v.size);
  if (size !== null && Math.abs(size - st.size) > 0.04) attrs.fs = Math.round(size * 10) * 10;
  const ratio = num(v.ratio);
  if (ratio !== null && ratio !== st.ratio) attrs.rt = Math.round(ratio);
  const spacing = num(v.spacing);
  if (spacing !== null && spacing !== st.spacing) attrs.sp = Math.round(spacing);
  if (v.pos !== pos) attrs.va = v.pos as 'sup' | 'sub' | 'none';
  if ((v.hl || 'none') !== (st.hl || 'none')) attrs.hl = v.hl;
  for (const k of ['b', 'i', 'u', 's'] as const) if (Boolean(v[k]) !== st[k]) attrs[k] = Boolean(v[k]);
  if (!Object.keys(attrs).length) return;
  if (!ed.setCharShape(attrs)) flash('값이 범위를 벗어났습니다.');
}

// ── 문단 모양 (Alt+T) ─────────────────────────────────────────

export async function paraShapeDialog(ed: Editor, flash: Flash): Promise<void> {
  if (ed.readOnly) return flash('보기 권한으로는 고칠 수 없습니다.');
  const ps = ed.paraState();
  const first = ps.indent > 0 ? 'in' : ps.indent < 0 ? 'out' : 'none';
  const v = await formDialog(
    '문단 모양',
    [
      { name: 'al', label: '정렬', value: ps.align, type: 'select', options: (['justify', 'left', 'center', 'right', 'distribute', 'split'] as Align[]).map((a) => [a, `${ALIGN_NAMES[a]} 정렬`]) },
      { name: 'ls', label: `줄 간격 (%, ${LINE_SPACING_MIN}~${LINE_SPACING_MAX})`, value: ps.lineSpacing ? String(ps.lineSpacing) : '', type: 'number', min: LINE_SPACING_MIN, max: LINE_SPACING_MAX, step: 5 },
      { name: 'left', label: '왼쪽 여백 (pt)', value: String(ps.left), type: 'number', min: 0, max: 400, step: 0.5 },
      { name: 'right', label: '오른쪽 여백 (pt)', value: String(ps.right), type: 'number', min: 0, max: 400, step: 0.5 },
      { name: 'first', label: '첫 줄', value: first, type: 'select', options: [['none', '보통'], ['in', '들여쓰기'], ['out', '내어쓰기']] },
      { name: 'firstPt', label: '첫 줄 간격 (pt)', value: String(Math.abs(ps.indent)), type: 'number', min: 0, max: 400, step: 0.5 },
      { name: 'before', label: '문단 위 (pt)', value: String(ps.before), type: 'number', min: 0, max: 400, step: 0.5 },
      { name: 'after', label: '문단 아래 (pt)', value: String(ps.after), type: 'number', min: 0, max: 400, step: 0.5 },
      { name: 'pb', label: '문단 앞에서 쪽 나눔', value: ps.pageBreak ? '1' : '', type: 'checkbox' },
    ],
    '바꾸기',
  );
  if (!v) return;
  const n = (x: string | undefined): number | undefined => (x === undefined || x.trim() === '' || !Number.isFinite(Number(x)) ? undefined : Number(x));
  const diff = (x: number | undefined, cur: number): number | undefined => (x === undefined || Math.abs(x - cur) < 0.05 ? undefined : x);
  const firstPt = n(v.firstPt) ?? 0;
  const indent = v.first === 'none' ? 0 : v.first === 'in' ? firstPt : -firstPt;
  const err = ed.setParaShapePt({
    align: v.al !== ps.align ? (v.al as Align) : undefined,
    lineSpacing: diff(n(v.ls), ps.lineSpacing),
    left: diff(n(v.left), ps.left),
    right: diff(n(v.right), ps.right),
    indent: diff(indent, ps.indent),
    before: diff(n(v.before), ps.before),
    after: diff(n(v.after), ps.after),
    pageBreak: Boolean(v.pb) !== ps.pageBreak ? Boolean(v.pb) : undefined,
  });
  if (err) flash(err);
}

// ── 찾기·바꾸기 (Ctrl+F / Ctrl+H) ─────────────────────────────

export interface FindPanel {
  open(replace: boolean): void;
  cleanup(): void;
}

export function findPanel(ed: Editor, view: View, flash: Flash): FindPanel {
  const q = h('input', { type: 'search', class: 'find-q', placeholder: '찾을 말', 'aria-label': '찾을 말' });
  const r = h('input', { type: 'text', class: 'find-r', placeholder: '바꿀 말', 'aria-label': '바꿀 말' });
  const cs = h('input', { type: 'checkbox', 'aria-label': '대소문자 구분' });
  const count = h('span', { class: 'find-count', role: 'status' });
  const opts = (): { caseSensitive: boolean } => ({ caseSensitive: cs.checked });
  const show = (n: number): void => {
    count.textContent = n ? ed.notice : '없음';
  };
  const next = (back = false): void => {
    if (!q.value) return q.focus();
    show(ed.findNext(q.value, back, opts()));
  };
  const replaceRow = h(
    'div',
    { class: 'find-row' },
    r,
    h('button', { class: 'btn small', type: 'button', onclick: () => (q.value ? show(ed.replaceNext(q.value, r.value, opts())) : q.focus()) }, '바꾸기'),
    h('button', {
      class: 'btn small',
      type: 'button',
      onclick: () => {
        if (!q.value) return q.focus();
        const n = ed.replaceAll(q.value, r.value, opts());
        count.textContent = n ? `${n}개 바꿈` : '없음';
        if (ed.readOnly) flash('보기 권한으로는 고칠 수 없습니다.');
      },
    }, '모두 바꾸기'),
  );
  const close = (): void => {
    panel.hidden = true;
    view.focus();
  };
  const panel = h(
    'div',
    { class: 'find-panel', role: 'dialog', 'aria-label': '찾기', hidden: true },
    h(
      'div',
      { class: 'find-row' },
      q,
      h('button', { class: 'btn small', type: 'button', title: '앞으로 찾기 (Shift+Enter)', onclick: () => next(true) }, '▲'),
      h('button', { class: 'btn small', type: 'button', title: '다음 찾기 (Enter)', onclick: () => next() }, '▼'),
      count,
      h('button', { class: 'btn small ghost', type: 'button', title: '닫기 (Esc)', 'aria-label': '찾기 닫기', onclick: close }, '✕'),
    ),
    replaceRow,
    h('label', { class: 'find-opt' }, cs, ' 대소문자 구분'),
  );
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'Enter' && e.target === q) {
      e.preventDefault();
      next(e.shiftKey);
    } else if (e.key === 'Enter' && e.target === r) {
      e.preventDefault();
      if (q.value) show(ed.replaceNext(q.value, r.value, opts()));
    }
  });
  q.addEventListener('input', () => (count.textContent = ''));
  document.body.append(panel);
  return {
    open(replace: boolean) {
      const sel = ed.selectedText();
      if (sel && !sel.includes('\n') && sel.length < 100) q.value = sel;
      replaceRow.hidden = !replace || ed.readOnly;
      panel.hidden = false;
      count.textContent = '';
      (replace && q.value ? r : q).focus();
      (replace && q.value ? r : q).select();
    },
    cleanup() {
      panel.remove();
    },
  };
}

// ── 문자표 (Ctrl+F10) ─────────────────────────────────────────

export function symbolsDialog(ed: Editor, view: View, flash: Flash): void {
  if (ed.readOnly) return flash('보기 권한으로는 고칠 수 없습니다.');
  const dialog = h('dialog', { class: 'share symbols-dialog', 'aria-label': '문자표' });
  const pick = (ch: string): void => {
    dialog.close();
    view.focus();
    ed.type(ch);
  };
  dialog.append(
    h('h2', {}, '문자표'),
    ...SYMBOLS.map(([group, chars]) =>
      h('section', {}, h('h3', {}, group), h('div', { class: 'sym-grid' }, ...chars.split(' ').map((c) => h('button', { type: 'button', class: 'sym', title: `${c} 넣기`, onclick: () => pick(c) }, c)))),
    ),
    h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, '닫기')),
  );
  dialog.addEventListener('close', () => {
    dialog.remove();
    view.focus();
  });
  document.body.append(dialog);
  dialog.showModal();
}

// ── 칸 배경 ───────────────────────────────────────────────────

export function cellFillDialog(ed: Editor, view: View, flash: Flash): void {
  if (ed.readOnly) return flash('보기 권한으로는 고칠 수 없습니다.');
  if (!ed.tableContext()) return flash('표 칸 안에 커서를 두거나 칸 블록(F5)을 고르세요.');
  const dialog = h('dialog', { class: 'share symbols-dialog', 'aria-label': '칸 배경색' });
  const pick = (c: string | null): void => {
    dialog.close();
    const err = ed.fillCells(c);
    if (err) flash(err);
  };
  dialog.append(
    h('h2', {}, '칸 배경색'),
    h('p', { class: 'hint' }, ed.cellSel ? '고른 칸들에 칠합니다.' : '커서가 있는 칸에 칠합니다. 여러 칸은 F5 나 마우스로 고르세요.'),
    h('div', { class: 'sym-grid' }, ...CELL_FILLS.map(([c, name]) => h('button', { type: 'button', class: 'swatch big', title: name, 'aria-label': name, style: `background:${c}`, onclick: () => pick(c) }))),
    h(
      'div',
      { class: 'actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => pick('none') }, '배경 없음'),
      h('button', { class: 'btn', type: 'button', onclick: () => pick(null) }, '원래대로'),
      h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, '닫기'),
    ),
  );
  dialog.addEventListener('close', () => {
    dialog.remove();
    view.focus();
  });
  document.body.append(dialog);
  dialog.showModal();
}

// ── 칸 테두리 ─────────────────────────────────────────────────

const BORDER_NAMES: [BorderStyle, string][] = [
  ['solid', '실선'],
  ['thick', '굵은 실선'],
  ['double', '이중선'],
  ['dotted', '점선'],
  ['dashed', '긴 점선'],
  ['none', '선 없음'],
];

export async function cellBorderDialog(ed: Editor, flash: Flash): Promise<void> {
  if (ed.readOnly) return flash('보기 권한으로는 고칠 수 없습니다.');
  if (!ed.tableContext()) return flash('표 칸 안에 커서를 두거나 칸 블록(F5)을 고르세요.');
  const v = await formDialog('칸 테두리', [
    { name: 'style', label: '테두리 (네 변 모두)', value: 'solid', type: 'select', options: [...BORDER_NAMES, ['reset', '원래대로']], hint: ed.cellSel ? '고른 칸들에 입힙니다.' : '커서가 있는 칸에 입힙니다. 여러 칸은 F5 나 마우스로 고르세요.' },
  ], '입히기');
  if (!v) return;
  const err = ed.borderCells(v.style === 'reset' ? null : (v.style as BorderStyle));
  if (err) flash(err);
}

// ── 쪽: 편집 용지 (F7) · 다단 · 쪽 번호 · 머리말·꼬리말 ───────

const MM = 283.465;
const toMm = (hu: number): string => String(Math.round((hu / MM) * 10) / 10);
const toHu = (mm: string): number => Math.round(Number(mm) * MM);
/** 용지 크기 (mm) */
const PAPERS: [string, string, number, number][] = [
  ['a4', 'A4 (210×297)', 210, 297],
  ['a3', 'A3 (297×420)', 297, 420],
  ['b5', 'B5 (182×257)', 182, 257],
  ['b4', 'B4 (257×364)', 257, 364],
  ['letter', 'Letter (216×279)', 215.9, 279.4],
  ['legal', 'Legal (216×356)', 215.9, 355.6],
];

export async function pageSetupDialog(ed: Editor, flash: Flash): Promise<void> {
  if (ed.readOnly) return flash('보기 권한으로는 고칠 수 없습니다.');
  const cur = ed.pageSetup();
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 1.5;
  const paper = PAPERS.find(([, , w, h2]) => near(cur.width / MM, w) && near(cur.height / MM, h2))?.[0] ?? 'custom';
  const v = await formDialog('편집 용지', [
    { name: 'paper', label: '용지 종류', value: paper, type: 'select', options: [...PAPERS.map(([k, n]): [string, string] => [k, n]), ['custom', '사용자 정의 (아래 폭·길이)']] },
    { name: 'orient', label: '용지 방향', value: cur.landscape ? 'land' : 'port', type: 'select', options: [['port', '세로'], ['land', '가로']] },
    { name: 'w', label: '폭 (mm, 사용자 정의)', value: toMm(cur.width), type: 'number', min: 50, max: 1000, step: 0.1 },
    { name: 'h', label: '길이 (mm, 사용자 정의)', value: toMm(cur.height), type: 'number', min: 50, max: 1000, step: 0.1 },
    { name: 'mt', label: '위쪽 여백 (mm)', value: toMm(cur.marginTop), type: 'number', min: 0, max: 200, step: 0.1 },
    { name: 'mb', label: '아래쪽 여백 (mm)', value: toMm(cur.marginBottom), type: 'number', min: 0, max: 200, step: 0.1 },
    { name: 'ml', label: '왼쪽 여백 (mm)', value: toMm(cur.marginLeft), type: 'number', min: 0, max: 200, step: 0.1 },
    { name: 'mr', label: '오른쪽 여백 (mm)', value: toMm(cur.marginRight), type: 'number', min: 0, max: 200, step: 0.1 },
    { name: 'mh', label: '머리말 (mm)', value: toMm(cur.marginHeader), type: 'number', min: 0, max: 200, step: 0.1 },
    { name: 'mf', label: '꼬리말 (mm)', value: toMm(cur.marginFooter), type: 'number', min: 0, max: 200, step: 0.1 },
  ], '바꾸기');
  if (!v) return;
  const known = PAPERS.find(([k]) => k === v.paper);
  const err = ed.setPageSetup({
    width: known ? Math.round(known[2] * MM) : toHu(v.w!),
    height: known ? Math.round(known[3] * MM) : toHu(v.h!),
    landscape: v.orient === 'land',
    marginTop: toHu(v.mt!),
    marginBottom: toHu(v.mb!),
    marginLeft: toHu(v.ml!),
    marginRight: toHu(v.mr!),
    marginHeader: toHu(v.mh!),
    marginFooter: toHu(v.mf!),
  });
  if (err) flash(err);
}

export async function columnsDialog(ed: Editor, flash: Flash): Promise<void> {
  if (ed.readOnly) return flash('보기 권한으로는 고칠 수 없습니다.');
  const v = await formDialog('다단', [
    { name: 'n', label: '단 수', value: String(ed.columns()), type: 'select', options: [['1', '1단'], ['2', '2단'], ['3', '3단']], hint: '커서가 있는 구역 전체에 적용합니다. 단 사이 간격은 4mm 입니다.' },
  ], '바꾸기');
  if (!v) return;
  const err = ed.setColumns(Number(v.n));
  if (err) flash(err);
}

const PAGE_NUMBER_POS: [string, string][] = [
  ['0', '넣지 않음'],
  ['1', '위 왼쪽'],
  ['2', '위 가운데'],
  ['3', '위 오른쪽'],
  ['4', '아래 왼쪽'],
  ['5', '아래 가운데'],
  ['6', '아래 오른쪽'],
  ['7', '바깥쪽 위'],
  ['8', '바깥쪽 아래'],
];

export async function pageNumberDialog(ed: Editor, flash: Flash): Promise<void> {
  if (ed.readOnly) return flash('보기 권한으로는 고칠 수 없습니다.');
  const cur = ed.pageNumber();
  const v = await formDialog('쪽 번호 매기기', [
    { name: 'pos', label: '번호 위치', value: String(cur.pos || 5), type: 'select', options: PAGE_NUMBER_POS },
    { name: 'dash', label: '줄표 넣기 ( - 1 - )', value: cur.dash ? '1' : '', type: 'checkbox' },
  ], '넣기');
  if (!v) return;
  const err = ed.setPageNumber({ pos: Number(v.pos), dash: v.dash === '1' });
  if (err) flash(err);
}

export async function headerFooterDialog(ed: Editor, flash: Flash, header: boolean): Promise<void> {
  if (ed.readOnly) return flash('보기 권한으로는 고칠 수 없습니다.');
  const name = header ? '머리말' : '꼬리말';
  const cur = ed.headerFooter(header);
  const v = await formDialog(name, [
    { name: 'text', label: `${name} 글 (줄바꿈으로 여러 줄)`, value: cur.text, type: 'textarea', hint: `비우고 [적용]하면 ${name}을 없앱니다. 모든 쪽(양쪽)에 같게 나옵니다.` },
    { name: 'align', label: '정렬', value: cur.align, type: 'select', options: (['left', 'center', 'right', 'justify'] as Align[]).map((a): [string, string] => [a, ALIGN_NAMES[a]]) },
  ], '적용');
  if (!v) return;
  const err = ed.setHeaderFooter(header, { text: v.text ?? '', align: v.align as Align });
  if (err) flash(err);
}

// ── 그림 ──────────────────────────────────────────────────────

/** 그림 파일을 읽어 커서 문단 뒤에 넣는다 */
export async function insertImageFile(ed: Editor, flash: Flash, file: File): Promise<void> {
  if (ed.readOnly) return flash('보기 권한으로는 고칠 수 없습니다.');
  const ext = (file.type.split('/')[1] ?? file.name.split('.').pop() ?? '').toLowerCase().replace('x-ms-bmp', 'bmp');
  if (!PIC_EXTS.includes(ext)) return flash('PNG·JPG·GIF·BMP 그림만 넣을 수 있습니다.');
  if (file.size > PIC_MAX_BYTES) return flash('그림은 5MB 까지 넣을 수 있습니다.');
  let w = 0;
  let hgt = 0;
  try {
    const bmp = await createImageBitmap(file);
    w = bmp.width;
    hgt = bmp.height;
    bmp.close();
  } catch {
    return flash('그림 파일을 읽을 수 없습니다.');
  }
  const err = ed.insertPictureHere(new Uint8Array(await file.arrayBuffer()), ext, w, hgt, file.name);
  if (err) flash(err);
}

export function pickImageFile(ed: Editor, flash: Flash, done: () => void): void {
  const input = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/bmp', hidden: true });
  input.addEventListener('change', () => {
    const f = input.files?.[0];
    input.remove();
    if (f) void insertImageFile(ed, flash, f).then(done);
  });
  document.body.append(input);
  input.click();
}

export async function pictureSizeDialog(ed: Editor, flash: Flash): Promise<void> {
  const cur = ed.pictureSizeMm();
  if (!cur) return flash('이 편집기로 넣은 그림이 있는 줄에 커서를 두세요.');
  const v = await formDialog('그림 크기', [
    { name: 'w', label: '너비 (mm)', value: String(cur.width), type: 'number', min: 2, max: 1000, step: 0.1 },
    { name: 'h', label: '높이 (mm, 비우면 비율 유지)', value: '', type: 'number', min: 2, max: 1000, step: 0.1 },
  ], '바꾸기');
  if (!v) return;
  const w = Number(v.w);
  const hgt = v.h ? Number(v.h) : Math.round(((cur.height * w) / cur.width) * 10) / 10;
  const err = ed.setPictureSizeMm(w, hgt);
  if (err) flash(err);
}

// ── 칸 넣기·지우기 (Alt+Insert / Alt+Delete) ──────────────────

export async function tableAddDialog(ed: Editor, flash: Flash): Promise<void> {
  if (!ed.tableContext()) return flash('표 칸 안에 커서를 두세요.');
  const v = await formDialog('줄·칸 넣기', [{ name: 'where', label: '넣을 곳', value: 'below', type: 'select', options: [['above', '위쪽에 줄 넣기'], ['below', '아래쪽에 줄 넣기'], ['left', '왼쪽에 칸 넣기'], ['right', '오른쪽에 칸 넣기']] }], '넣기');
  if (!v) return;
  const err = v.where === 'above' || v.where === 'below' ? ed.insertTableRow(v.where === 'below') : ed.insertTableCol(v.where === 'right');
  if (err) flash(err);
}

export async function tableDeleteDialog(ed: Editor, flash: Flash): Promise<void> {
  if (!ed.tableContext()) return flash('표 칸 안에 커서를 두세요.');
  const v = await formDialog('줄·칸 지우기', [{ name: 'what', label: '지울 것', value: 'row', type: 'select', options: [['row', '지금 줄(행)'], ['col', '지금 칸(열)'], ['table', '표 전체']] }], '지우기');
  if (!v) return;
  const err = v.what === 'row' ? ed.deleteTableRow() : v.what === 'col' ? ed.deleteTableCol() : ed.deleteCurrentTable();
  if (err) flash(err);
}

// ── 단축키 안내 (F1) ──────────────────────────────────────────

export const SHORTCUTS: [string, [string, string][]][] = [
  ['글자 모양', [
    ['Alt+L', '글자 모양 대화상자'],
    ['Ctrl+B / I / U', '굵게 / 기울임 / 밑줄 (Alt+Shift+B / I / U 도 됨)'],
    ['Alt+Shift+P / S', '위첨자 / 아래첨자'],
    ['Alt+Shift+E / R', '글자 크게 / 작게 (Ctrl+] / [ 도 됨)'],
    ['Alt+Shift+N / W', '자간 좁게 / 넓게'],
    ['Alt+Shift+J / K', '장평 좁게 / 넓게'],
    ['Alt+Shift+C', '보통 모양 (덧입힌 글자 모양 지우기)'],
    ['Alt+C', '모양 복사 (커서 자리 모양 담기 → 고른 곳에 입히기)'],
  ]],
  ['문단 모양', [
    ['Alt+T', '문단 모양 대화상자'],
    ['Ctrl+Shift+M / L / C / R', '양쪽 / 왼쪽 / 가운데 / 오른쪽 정렬'],
    ['Ctrl+Shift+T / D', '배분 / 나눔 정렬'],
    ['Alt+Shift+A / Z', '줄 간격 좁게 / 넓게 (10%씩)'],
    ['Shift+Tab', '커서 자리에 맞춰 내어쓰기 (본문)'],
    ['Alt+Shift+Tab', '내어쓰기 없애기'],
    ['Ctrl+Enter', '쪽 나누기 (본문)'],
    ['F6', '스타일 고르기'],
    ['Ctrl+Shift+Insert', '문단 번호 (1. 가. 1) 가) …)'],
    ['Ctrl+Shift+Delete', '글머리표 (●)'],
    ['Ctrl+숫자패드 − / +', '한 수준 감소 / 증가'],
  ]],
  ['쪽·그림', [
    ['F7', '편집 용지 (용지 종류·방향·여백)'],
    ['[쪽 ▾]', '다단·쪽 번호·머리말·꼬리말'],
    ['그림 붙여넣기 / 끌어 놓기', '그림 넣기 (5MB 까지, 본문 너비에 맞춤)'],
  ]],
  ['편집', [
    ['Ctrl+Z / Ctrl+Y', '실행 취소 / 다시 실행'],
    ['Ctrl+F / Ctrl+H', '찾기 / 찾아 바꾸기'],
    ['Ctrl+F10', '문자표'],
    ['Ctrl+← / →', '단어 단위로 옮기기 (Shift: 고르기)'],
    ['Ctrl+Backspace / Delete', '앞 / 뒤 단어 지우기'],
    ['Ctrl+Home / End', '문서 처음 / 끝'],
    ['Ctrl+P', '인쇄'],
  ]],
  ['표', [
    ['Tab / Shift+Tab', '다음 칸 / 앞 칸 (마지막 칸에서 Tab: 줄 더하기)'],
    ['Ctrl+Enter', '아래에 줄 더하기'],
    ['Alt+Insert / Alt+Delete', '줄·칸 넣기 / 지우기'],
    ['F5', '칸 블록 (한 번: 칸, 두 번: 넓히기, 세 번: 표 전체)'],
    ['블록에서 화살표', '블록 옮기기 (Shift+화살표: 넓히기)'],
    ['블록에서 M / S', '칸 합치기 / 합친 칸 나누기'],
    ['블록에서 H / W', '행 높이 / 열 너비 같게'],
    ['블록에서 C', '칸 배경색'],
    ['블록에서 Ctrl+화살표', '칸 크기 바꾸기 (표 크기도 바뀜)'],
    ['블록에서 Alt+화살표', '이웃 칸과 크기 주고받기 (표 크기 그대로)'],
    ['블록에서 Ctrl+Shift+S / A', '블록 합계 / 평균 (빈 아래 줄에 적음)'],
    ['블록에서 Delete', '칸 내용 지우기'],
    ['Esc', '블록 끝내기'],
  ]],
];

export function helpDialog(view: View): void {
  const dialog = h('dialog', { class: 'share help-dialog', 'aria-label': '단축키' });
  dialog.append(
    h('h2', {}, '단축키'),
    h('p', { class: 'hint' }, '한/글과 같은 글쇠를 씁니다. Ctrl+N·Ctrl+T·Ctrl+W 처럼 브라우저가 먼저 가져가는 글쇠는 쓸 수 없어, 표 넣기는 도구 모음의 [표 ▾] 메뉴를 쓰세요.'),
    h('div', { class: 'help-cols' }, ...SHORTCUTS.map(([group, rows]) => h('section', {}, h('h3', {}, group), h('table', {}, ...rows.map(([k, d]) => h('tr', {}, h('th', {}, h('kbd', {}, k)), h('td', {}, d))))))),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'button', onclick: () => dialog.close() }, '닫기')),
  );
  dialog.addEventListener('close', () => {
    dialog.remove();
    view.focus();
  });
  document.body.append(dialog);
  dialog.showModal();
}

// ── 인쇄 (Ctrl+P) ─────────────────────────────────────────────

/** 모든 쪽을 SVG 로 그려 인쇄 창을 띄운다 (화면과 같은 조판) */
export function printDoc(ed: Editor, title: string, flash: Flash): void {
  let pages: string[];
  try {
    pages = ed.pageSvgs();
  } catch (e) {
    console.error(e);
    return flash('인쇄할 쪽을 그리지 못했습니다.');
  }
  if (!pages.length) return flash('인쇄할 쪽이 없습니다.');
  const size = /width="([\d.]+)"[^>]*height="([\d.]+)"/.exec(pages[0]!);
  const mm = (px: string): string => `${((Number(px) * 25.4) / 96).toFixed(1)}mm`;
  const pageSize = size ? `${mm(size[1]!)} ${mm(size[2]!)}` : 'A4';
  const frame = h('iframe', { class: 'print-frame', 'aria-hidden': 'true', tabindex: '-1' });
  document.body.append(frame);
  const doc = frame.contentDocument!;
  const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  doc.open();
  doc.write(
    `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(title)}</title><style>` +
      `@page{size:${pageSize};margin:0}html,body{margin:0;padding:0}` +
      `.page{width:100vw;height:100vh;page-break-after:always;break-after:page;overflow:hidden}` +
      `.page:last-child{page-break-after:auto;break-after:auto}.page svg{width:100%;height:100%;display:block}` +
      `</style></head><body>${pages.map((p) => `<div class="page">${p}</div>`).join('')}</body></html>`,
  );
  doc.close();
  const win = frame.contentWindow!;
  const done = (): void => {
    setTimeout(() => frame.remove(), 500);
  };
  win.addEventListener('afterprint', done);
  setTimeout(() => {
    win.focus();
    win.print();
    setTimeout(() => frame.isConnected && frame.remove(), 60_000);
  }, 100);
}

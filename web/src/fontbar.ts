// 한글 편집 도구 모음의 글꼴·글자 크기·글자 색

import { h } from './api.ts';
import { formDialog } from './shell.ts';
import { SIZE_CHOICES } from './editor/editor.ts';
import type { Editor } from './editor/editor.ts';
import type { View } from './editor/view.ts';
import { FONT_SIZE_MIN, FONT_SIZE_MAX, FONT_NAME_MAX } from '../../src/shared/hwp-adapter.ts';

/** 글꼴 목록. 기본 글꼴(맑은 고딕·KoPub)을 앞에, 그다음 한/글 문서에 흔한 글꼴 */
export const FONT_CHOICES = [
  '맑은 고딕',
  'KoPubWorld바탕체 Medium',
  'KoPubWorld돋움체 Medium',
  'KoPubWorld바탕체 Bold',
  'KoPubWorld돋움체 Bold',
  '함초롬바탕',
  '함초롬돋움',
  '바탕',
  '돋움',
  '굴림',
  '궁서',
  '휴먼명조',
  'HY헤드라인M',
  '나눔고딕',
  '나눔명조',
];


/** 색 고르기 판 (한/글 기본 색 판과 비슷한 차례) */
const PALETTE = [
  ['#000000', '검정'], ['#595959', '진한 회색'], ['#a6a6a6', '회색'], ['#ffffff', '흰색'],
  ['#c00000', '진한 빨강'], ['#ff0000', '빨강'], ['#ffc000', '주황'], ['#ffff00', '노랑'],
  ['#92d050', '연두'], ['#00b050', '초록'], ['#00b0f0', '하늘'], ['#0070c0', '파랑'],
  ['#002060', '남색'], ['#7030a0', '보라'], ['#ff66cc', '분홍'], ['#996633', '갈색'],
] as const;

const OTHER_FONT = '__other__';
const LAST_COLOR_KEY = 'hwpx.lastColor';

function loadLastColor(): string {
  try {
    const v = localStorage.getItem(LAST_COLOR_KEY);
    if (v && /^#[0-9a-f]{6}$/i.test(v)) return v;
  } catch {
    /* 저장소를 못 쓰면 기본값 */
  }
  return '#ff0000';
}

const fmtSize = (pt: number): string => (pt ? String(Math.round(pt * 10) / 10) : '');

export interface FontControls {
  els: HTMLElement[];
  refresh(): void;
  cleanup(): void;
}

export function fontControls(ed: Editor, view: View, flash: (msg: string) => void): FontControls {
  const keepFocus = (e: Event): void => e.preventDefault();
  const done = (ok: boolean): void => {
    if (!ok) flash(ed.readOnly ? '보기 권한으로는 고칠 수 없습니다.' : '이 값은 쓸 수 없습니다.');
    view.focus();
  };

  // ── 글꼴 ──
  const fontSel = h('select', { class: 'tool font-family', title: '글꼴', 'aria-label': '글꼴' });
  const custom = h('option', { value: '' }, ''); // 목록에 없는 지금 글꼴
  fontSel.append(custom);
  for (const f of FONT_CHOICES) fontSel.append(h('option', { value: f, style: `font-family: '${f}'` }, f));
  fontSel.append(h('option', { value: OTHER_FONT }, '다른 글꼴…'));
  let shownFont = '';
  fontSel.addEventListener('change', async () => {
    let name = fontSel.value;
    if (name === OTHER_FONT) {
      fontSel.value = shownFont;
      const v = await formDialog('다른 글꼴', [
        { name: 'font', label: '글꼴 이름', value: shownFont, type: 'text', hint: '보는 PC 에 설치된 글꼴이어야 그 모양으로 보입니다. 예) 나눔바른고딕, 한컴 윤고딕 230' },
      ], '바꾸기');
      name = v?.font?.trim() ?? '';
      if (!name) return view.focus();
      if (name.length > FONT_NAME_MAX) return done(false);
    }
    if (name) done(ed.setFont(name));
  });

  // ── 글자 크기 ──
  const sizes = h('datalist', { id: 'font-sizes' });
  for (const s of SIZE_CHOICES) sizes.append(h('option', { value: String(s) }));
  const sizeIn = h('input', {
    class: 'tool font-size',
    type: 'number',
    min: String(FONT_SIZE_MIN),
    max: String(FONT_SIZE_MAX),
    step: '0.5',
    list: 'font-sizes',
    title: '글자 크기 (pt)',
    'aria-label': '글자 크기 (pt)',
  });
  const applySize = (): void => {
    const pt = Number(sizeIn.value);
    if (!sizeIn.value || !(pt >= FONT_SIZE_MIN && pt <= FONT_SIZE_MAX)) {
      flash(`글자 크기는 ${FONT_SIZE_MIN}~${FONT_SIZE_MAX}pt 로 넣으세요.`);
      refresh();
      return;
    }
    if (Math.abs(pt - ed.formatState().size) < 0.05) return view.focus();
    done(ed.setFontSize(pt));
  };
  sizeIn.addEventListener('change', applySize);
  sizeIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applySize();
    } else if (e.key === 'Escape') {
      refresh();
      view.focus();
    }
  });
  const step = (d: 1 | -1): void => done(ed.stepFontSize(d));
  const bigger = h('button', { class: 'tool size-step', type: 'button', title: '글자 크게 (Ctrl+])', 'aria-label': '글자 크게', onmousedown: keepFocus, onclick: () => step(1) }, '가', h('sup', {}, '+'));
  const smaller = h('button', { class: 'tool size-step', type: 'button', title: '글자 작게 (Ctrl+[)', 'aria-label': '글자 작게', onmousedown: keepFocus, onclick: () => step(-1) }, '가', h('sup', {}, '−'));

  // ── 글자 색: 누르면 마지막 색을 입히고, ▾ 로 색을 고른다 ──
  let lastColor = loadLastColor();
  const bar = h('span', { class: 'color-bar' });
  const colorBtn = h('button', { class: 'tool color-apply', type: 'button', onmousedown: keepFocus, onclick: () => done(ed.setColor(lastColor)) }, h('span', { class: 'color-a' }, '가'), bar);
  const showLast = (): void => {
    bar.style.background = lastColor;
    colorBtn.title = `글자 색 ${lastColor} 입히기`;
    colorBtn.setAttribute('aria-label', `글자 색 ${lastColor} 입히기`);
  };
  showLast();
  const useColor = (c: string): void => {
    lastColor = c.toLowerCase();
    try {
      localStorage.setItem(LAST_COLOR_KEY, lastColor);
    } catch {
      /* 저장 못 해도 이번 화면에서는 쓴다 */
    }
    showLast();
    done(ed.setColor(lastColor));
  };
  const picker = h('input', { type: 'color', class: 'color-native', tabindex: '-1', 'aria-hidden': 'true' });
  picker.addEventListener('change', () => useColor(picker.value));

  const menu = h('div', { class: 'menu color-menu', role: 'menu', hidden: true, 'aria-label': '글자 색' });
  const grid = h('div', { class: 'swatches' });
  for (const [c, name] of PALETTE) {
    grid.append(
      h('button', {
        type: 'button',
        role: 'menuitem',
        class: 'swatch',
        title: name,
        'aria-label': name,
        style: `background:${c}`,
        onmousedown: keepFocus,
        onclick: () => {
          closeMenu();
          useColor(c);
        },
      }),
    );
  }
  menu.append(
    grid,
    h('hr', {}),
    h('button', {
      type: 'button',
      role: 'menuitem',
      onmousedown: keepFocus,
      onclick: () => {
        closeMenu();
        // 브라우저 색 고르기 창이 버튼 옆에 뜨도록 숨긴 입력을 그 자리에 둔다.
        const r = menuBtn.getBoundingClientRect();
        picker.style.left = `${r.left}px`;
        picker.style.top = `${r.bottom}px`;
        picker.value = lastColor;
        picker.click();
      },
    }, '다른 색…'),
  );
  const menuBtn = h('button', { class: 'tool color-more', type: 'button', title: '글자 색 고르기', 'aria-label': '글자 색 고르기', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onmousedown: keepFocus }, '▾');
  const closeMenu = (): void => {
    menu.hidden = true;
    menuBtn.setAttribute('aria-expanded', 'false');
  };
  menuBtn.addEventListener('click', () => {
    if (!menu.hidden) return closeMenu();
    const r = menuBtn.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(r.left - 40, window.innerWidth - 200))}px`;
    menu.style.top = `${r.bottom + 4}px`;
    menu.hidden = false;
    menuBtn.setAttribute('aria-expanded', 'true');
  });
  const onDocDown = (e: Event): void => {
    if (!menu.hidden && !menu.contains(e.target as Node) && e.target !== menuBtn) closeMenu();
  };
  document.addEventListener('pointerdown', onDocDown);
  document.body.append(menu, picker, sizes);
  const colorGroup = h('span', { class: 'split' }, colorBtn, menuBtn);

  // ── 지금 위치의 서식 보이기 ──
  function refresh(): void {
    const st = ed.formatState();
    shownFont = st.font;
    if (document.activeElement !== fontSel) {
      const known = FONT_CHOICES.includes(st.font);
      custom.hidden = known || !st.font;
      custom.value = known ? '' : st.font;
      custom.textContent = st.font;
      fontSel.value = st.font;
    }
    if (document.activeElement !== sizeIn) sizeIn.value = fmtSize(st.size);
  }

  const controls = [fontSel, sizeIn, bigger, smaller, colorBtn, menuBtn];
  if (ed.readOnly) for (const c of controls) (c as HTMLButtonElement).disabled = true;

  return {
    els: [fontSel, sizeIn, bigger, smaller, colorGroup],
    refresh,
    cleanup() {
      document.removeEventListener('pointerdown', onDocDown);
      menu.remove();
      picker.remove();
      sizes.remove();
    },
  };
}

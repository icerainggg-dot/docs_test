// 한글(HWPX) 편집 화면: 도구 모음 + 편집기 + 접속/저장 상태

import { api, h, errorMessage } from './api.ts';
import type { DocInfo } from './api.ts';
import { session, colorFor } from './session.ts';
import { initRhwp, HwpDocument } from './rhwp.ts';
import { Editor } from './editor/editor.ts';
import { isBodyKey as isBody } from '../../src/shared/model.ts';
import { View } from './editor/view.ts';
import { fontControls } from './fontbar.ts';
import { bindInput } from './editor/input.ts';
import type { InputUi } from './editor/input.ts';
import { formatBar, charShapeDialog, paraShapeDialog, findPanel, symbolsDialog, cellFillDialog, tableAddDialog, tableDeleteDialog, helpDialog, printDoc, pageSetupDialog, columnsDialog, pageNumberDialog, headerFooterDialog, insertImageFile, pickImageFile, pictureSizeDialog, cellBorderDialog } from './docdialogs.ts';
import { connectCollab, denyOverlay, flasher, titleField, shareButton, peerAvatars, statusWidgets, readOnlyBadge, formDialog, progressButtons } from './shell.ts';
import { readOnlyOf } from './status.ts';

declare global {
  interface Window {
    /** 자동 시험·디버깅용 */
    __editor?: Editor;
  }
}

type FormatAttr = 'b' | 'i' | 'u' | 's';
const SUFFIX = '한글 동시편집';

export async function showDoc(root: HTMLElement, meta: DocInfo): Promise<() => void> {
  const id = meta.id;
  const message = h('p', { class: 'loading', role: 'status' }, '문서를 여는 중…');
  root.append(message);
  const cleanups: (() => void)[] = [];
  const cleanup = (): void => cleanups.splice(0).reverse().forEach((fn) => fn());
  const backLink = (): HTMLAnchorElement => h('a', { href: '#/' }, '목록으로');

  let hwp: HwpDocument;
  try {
    const [base] = await Promise.all([api.base(id), initRhwp()]);
    const doc = new HwpDocument(base);
    hwp = doc;
    cleanups.push(() => doc.free());
  } catch (e) {
    message.replaceChildren(`문서를 열 수 없습니다: ${errorMessage(e)} `, backLink());
    return cleanup;
  }
  document.title = `${meta.title} — ${SUFFIX}`;

  const collab = connectCollab(id);
  cleanups.push(() => collab.provider.destroy());
  const ready = await collab.ready;
  const awareness = collab.provider.awareness;
  if (ready !== 'synced' || !awareness) {
    message.replaceChildren(ready === 'denied' ? '이 문서를 편집할 권한이 없습니다. ' : '동기화 서버에 연결하지 못했습니다. ', backLink());
    return cleanup;
  }

  const me = session.user!;
  let editor: Editor;
  try {
    editor = new Editor({ hwp, ydoc: collab.ydoc, awareness, user: { name: me.name, color: colorFor(me.id) } });
  } catch (e) {
    console.error(e);
    message.replaceChildren(`문서를 편집 상태로 만들지 못했습니다: ${errorMessage(e)}`);
    return cleanup;
  }
  const ed = editor;
  ed.readOnly = readOnlyOf(meta);
  ed.docId = id;
  cleanups.push(() => ed.destroy());
  window.__editor = ed;

  const { el: flashEl, flash } = flasher();
  const scroller = h('div', { class: 'scroller' });
  const view = new View(ed, scroller);

  // ── 도구 모음 ──
  const keepFocus = (e: Event): void => e.preventDefault();
  const fmtBtn = (attr: FormatAttr, label: string, title: string): HTMLButtonElement =>
    h(
      'button',
      {
        class: `tool fmt-${attr}`,
        title,
        'aria-label': title,
        'aria-pressed': 'false',
        'data-attr': attr,
        onmousedown: keepFocus,
        onclick: () => {
          if (!ed.toggleFormat(attr)) flash('보기 권한으로는 고칠 수 없습니다.');
          view.focus();
        },
      },
      label,
    );
  const tool = (label: string, title: string, fn: () => void): HTMLButtonElement =>
    h('button', { class: 'tool', title, 'aria-label': title, onmousedown: keepFocus, onclick: () => { fn(); view.focus(); } }, label);

  const fonts = fontControls(ed, view, flash);
  cleanups.push(fonts.cleanup);
  const finder = findPanel(ed, view, flash);
  cleanups.push(finder.cleanup);
  const ui: Required<InputUi> = {
    find: (replace) => finder.open(replace),
    symbols: () => symbolsDialog(ed, view, flash),
    charShape: () => void charShapeDialog(ed, flash).then(() => view.focus()),
    paraShape: () => void paraShapeDialog(ed, flash).then(() => view.focus()),
    print: () => printDoc(ed, meta.title, flash),
    help: () => helpDialog(view),
    cellFill: () => cellFillDialog(ed, view, flash),
    tableAdd: () => void tableAddDialog(ed, flash).then(() => view.focus()),
    tableDelete: () => void tableDeleteDialog(ed, flash).then(() => view.focus()),
    pageSetup: () => void pageSetupDialog(ed, flash).then(() => view.focus()),
    style: () => {
      const sel = document.querySelector<HTMLSelectElement>('.style-select');
      if (sel && !sel.disabled) sel.focus();
    },
    insertImage: (file) => void insertImageFile(ed, flash, file).then(() => view.focus()),
    notify: flash,
  };
  const back = (): void => view.focus();
  const fbar = formatBar(ed, view, flash, {
    ...ui,
    columns: () => void columnsDialog(ed, flash).then(back),
    pageNumber: () => void pageNumberDialog(ed, flash).then(back),
    headerFooter: (header) => void headerFooterDialog(ed, flash, header).then(back),
    pictureFile: () => pickImageFile(ed, flash, back),
    pictureSize: () => void pictureSizeDialog(ed, flash).then(back),
  });
  cleanups.push(fbar.cleanup);
  // 표 메뉴. 항목마다 지금 위치에서 쓸 수 있는지 따로 판단한다.
  type Where = 'body' | 'cell' | 'merged' | 'range';
  const insertTable = async (): Promise<string | null> => {
    const v = await formDialog('표 넣기', [
      { name: 'rows', label: '행 수', value: '3', type: 'number', min: 1, max: 100 },
      { name: 'cols', label: '열 수', value: '3', type: 'number', min: 1, max: 30 },
    ], '넣기');
    return v ? ed.insertTableHere(Number(v.rows), Number(v.cols)) : null;
  };
  const resizeCell = async (): Promise<string | null> => {
    const cur = ed.cellSizeMm();
    if (!cur) return '표 칸 안에 커서를 두세요.';
    const fields = [];
    if (cur.width !== null) fields.push({ name: 'w', label: '열 너비 (mm)', value: String(cur.width), type: 'number' as const, min: 0.5, max: 1000, step: 0.1 });
    if (cur.height !== null) fields.push({ name: 'h', label: '행 높이 (mm)', value: String(cur.height), type: 'number' as const, min: 0.5, max: 1000, step: 0.1, hint: '글자가 더 많으면 행은 저절로 높아집니다.' });
    if (!fields.length) return '합친 칸에서는 크기를 바꿀 수 없습니다. 합치지 않은 칸에서 하세요.';
    const v = await formDialog('칸 크기', fields, '바꾸기');
    if (!v) return null;
    const num = (x: string | undefined, before: number | null): number | null => (x === undefined || Number(x) === before ? null : Number(x));
    return ed.setCellSizeMm(num(v.w, cur.width), num(v.h, cur.height));
  };
  const tableItems: ([string, Where[], () => string | null | Promise<string | null>] | null)[] = [
    ['표 넣기…', ['body'], insertTable],
    null,
    ['위에 행 넣기', ['cell', 'merged'], () => ed.insertTableRow(false)],
    ['아래에 행 넣기', ['cell', 'merged'], () => ed.insertTableRow(true)],
    ['왼쪽에 열 넣기', ['cell', 'merged'], () => ed.insertTableCol(false)],
    ['오른쪽에 열 넣기', ['cell', 'merged'], () => ed.insertTableCol(true)],
    null,
    ['칸 블록 고르기 (F5)', ['cell', 'merged'], () => ed.cellBlock()],
    ['칸 합치기 (M)', ['range'], () => ed.mergeSelectedCells()],
    ['칸 나누기', ['merged', 'range'], () => ed.splitBlock()],
    ['칸 크기…', ['cell', 'merged'], resizeCell],
    ['칸 배경색…', ['cell', 'merged', 'range'], () => (ui.cellFill(), null)],
    ['칸 테두리…', ['cell', 'merged', 'range'], () => cellBorderDialog(ed, flash).then(() => null)],
    ['행 높이 같게', ['range'], () => ed.equalizeBlock('height')],
    ['열 너비 같게', ['range'], () => ed.equalizeBlock('width')],
    ['블록 합계', ['range'], () => ed.blockCalc('sum')],
    ['블록 평균', ['range'], () => ed.blockCalc('avg')],
    null,
    ['행 지우기', ['cell', 'merged'], () => ed.deleteTableRow()],
    ['열 지우기', ['cell', 'merged'], () => ed.deleteTableCol()],
    ['표 지우기', ['cell', 'merged', 'range'], () => (confirm('이 표를 지울까요? 실행 취소로 되돌릴 수 있지만 표의 테두리·색 같은 모양은 돌아오지 않습니다.') ? ed.deleteCurrentTable() : null)],
  ];
  const where = (): Where[] => {
    if (ed.cellSel) return ['range', 'cell'];
    const t = ed.tableContext();
    if (!t) return isBody(ed.selection().head.key) ? ['body'] : [];
    return t.rowSpan > 1 || t.colSpan > 1 ? ['merged'] : ['cell'];
  };
  const tableMenu = h('div', { class: 'menu', role: 'menu', hidden: true });
  const tableBtn = h(
    'button',
    { class: 'tool table-btn', title: '표 편집 (커서를 표 칸 안에 두세요)', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onmousedown: keepFocus },
    '표 ▾',
  );
  const closeMenu = (): void => {
    tableMenu.hidden = true;
    tableBtn.setAttribute('aria-expanded', 'false');
  };
  const menuButtons: { el: HTMLButtonElement; when: Where[] }[] = [];
  for (const item of tableItems) {
    if (!item) {
      tableMenu.append(h('hr', {}));
      continue;
    }
    const [label, when, run] = item;
    const el = h(
      'button',
      {
        class: label.endsWith('지우기') ? 'danger' : '',
        role: 'menuitem',
        type: 'button',
        onmousedown: keepFocus,
        onclick: async () => {
          closeMenu();
          const err = await run();
          if (err) flash(err);
          view.focus();
        },
      },
      label,
    );
    menuButtons.push({ el, when });
    tableMenu.append(el);
  }
  tableBtn.addEventListener('click', () => {
    if (!tableMenu.hidden) return closeMenu();
    const here = where();
    for (const b of menuButtons) b.el.disabled = !b.when.some((w) => here.includes(w));
    const r = tableBtn.getBoundingClientRect();
    tableMenu.style.left = `${Math.min(r.left, window.innerWidth - 180)}px`;
    tableMenu.style.top = `${r.bottom + 4}px`;
    tableMenu.hidden = false;
    tableBtn.setAttribute('aria-expanded', 'true');
  });
  const onDocDown = (e: Event): void => {
    if (!tableMenu.hidden && !tableMenu.contains(e.target as Node) && e.target !== tableBtn) closeMenu();
  };
  document.addEventListener('pointerdown', onDocDown);
  cleanups.push(() => document.removeEventListener('pointerdown', onDocDown));
  cleanups.push(() => tableMenu.remove());
  document.body.append(tableMenu);

  const zoomLabel = h('span', { class: 'zoom' }, '100%');
  const peersEl = h('div', { class: 'peers', 'aria-label': '함께 편집 중인 사람' });
  const status = statusWidgets(id, collab.provider);
  cleanups.push(status.stop);

  const setZoom = (z: number): void => {
    view.setZoom(z);
    zoomLabel.textContent = `${Math.round(view.zoom * 100)}%`;
  };

  const toolbar = h(
    'header',
    { class: 'toolbar' },
    h('a', { href: meta.folderId ? `#/f/${meta.folderId}` : '#/', class: 'tool back', title: meta.folder ? `${meta.folder.name} 폴더로` : '문서 목록', 'aria-label': '문서 목록' }, '←'),
    titleField(meta, flash, SUFFIX),
    readOnlyBadge(meta),
    h('span', { class: 'sep' }),
    tool('↶', '실행 취소 (Ctrl+Z)', () => ed.undo()),
    tool('↷', '다시 실행 (Ctrl+Y)', () => ed.redo()),
    h('span', { class: 'sep' }),
    ...fonts.els,
    h('span', { class: 'sep' }),
    fmtBtn('b', '가', '굵게 (Ctrl+B)'),
    fmtBtn('i', '가', '기울임 (Ctrl+I)'),
    fmtBtn('u', '가', '밑줄 (Ctrl+U)'),
    fmtBtn('s', '가', '취소선'),
    h('span', { class: 'sep' }),
    ed.readOnly ? null : tableBtn,
    ed.readOnly ? null : h('span', { class: 'sep' }),
    tool('−', '축소', () => setZoom(view.zoom - 0.1)),
    zoomLabel,
    tool('＋', '확대', () => setZoom(view.zoom + 0.1)),
    h('span', { class: 'grow' }),
    peersEl,
    status.conn,
    status.save,
    shareButton(meta),
    ...progressButtons(meta),
    h('a', { class: 'btn primary small', href: api.exportUrl(id), download: '' }, 'HWPX 받기'),
  );

  if (ed.readOnly) {
    for (const el of toolbar.querySelectorAll<HTMLButtonElement | HTMLInputElement>('.tool[data-attr], .tool[title^="실행"], .tool[title^="다시"]')) el.disabled = true;
  }

  message.remove();
  const shell = h('div', { class: 'doc' }, toolbar, fbar.el, scroller, flashEl);
  root.append(shell);
  cleanups.push(() => shell.remove());
  cleanups.push(() => view.destroy());
  bindInput(ed, view, ui);
  view.focus();
  collab.onDenied(() => denyOverlay(shell));

  const refreshUi = (): void => {
    const state = ed.formatState();
    for (const btn of toolbar.querySelectorAll<HTMLButtonElement>('[data-attr]')) {
      btn.setAttribute('aria-pressed', String(Boolean(state[btn.dataset.attr as FormatAttr])));
    }
    fonts.refresh();
    fbar.refresh();
    peerAvatars(peersEl, ed.peers());
    tableBtn.disabled = !where().length;
  };
  cleanups.push(ed.on(refreshUi));
  cleanups.push(ed.on((type) => {
    if (type === 'notice' && ed.notice) flash(ed.notice);
  }));
  refreshUi();
  return cleanup;
}

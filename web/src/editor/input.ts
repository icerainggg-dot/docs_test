// 키보드·한글 입력기·마우스 입력을 편집 명령으로 바꾼다.

import type { Editor, RichClip } from './editor.ts';
import type { View } from './view.ts';
import type { Align } from '../../../src/shared/hwp-adapter.ts';

/** 단축키로 여는 대화상자들 (문서 화면이 채운다) */
export interface InputUi {
  find?(replace: boolean): void;
  symbols?(): void;
  charShape?(): void;
  paraShape?(): void;
  print?(): void;
  help?(): void;
  cellFill?(): void;
  tableAdd?(): void;
  tableDelete?(): void;
  pageSetup?(): void;
  /** 스타일 고르기 (F6) */
  style?(): void;
  /** 그림 파일 넣기 (붙여넣기·끌어 놓기) */
  insertImage?(file: File): void;
  /** 명령이 안 될 때 까닭을 알린다 */
  notify?(msg: string): void;
}

/** 서식 있는 클립보드 형식 (같은 브라우저 안에서만 쓴다) */
const RICH_MIME = 'web application/x-docs-rich';
const RICH_FALLBACK = 'text/x-docs-rich';
/** 마지막으로 이 탭에서 복사한 것 (클립보드에 서식 형식을 못 실을 때 글자가 같으면 쓴다) */
let lastClip: RichClip | null = null;

/** Ctrl+Shift+글쇠 → 정렬 (한/글과 같게) */
const ALIGN_KEYS: Record<string, Align> = { KeyL: 'left', KeyC: 'center', KeyR: 'right', KeyM: 'justify', KeyT: 'distribute', KeyD: 'split' };

export function bindInput(editor: Editor, view: View, ui: InputUi = {}): void {
  const ta = view.input;
  const pagesEl = view.pagesEl;
  let composing = false;
  /** 칸 블록 중에 시작된 한글 조합은 버린다 (블록 글쇠는 keydown 에서 처리) */
  let dropComposition = false;

  const mod = (e: KeyboardEvent): boolean => e.ctrlKey || e.metaKey;
  const report = (err: string | null | undefined): void => {
    if (err) ui.notify?.(err);
  };

  /** Alt+Shift+글쇠: 한/글 글자·문단 모양 단축키. 한글 입력 상태여도 글쇠 자리(code)로 판단한다. */
  const altShift = (e: KeyboardEvent): boolean => {
    switch (e.code) {
      case 'KeyN':
        editor.adjustSpacing(-1);
        return true;
      case 'KeyW':
        editor.adjustSpacing(1);
        return true;
      case 'KeyJ':
        editor.adjustRatio(-1);
        return true;
      case 'KeyK':
        editor.adjustRatio(1);
        return true;
      case 'KeyB':
        editor.toggleFormat('b');
        return true;
      case 'KeyI':
        editor.toggleFormat('i');
        return true;
      case 'KeyU':
        editor.toggleFormat('u');
        return true;
      case 'KeyP':
        editor.toggleScript('sup');
        return true;
      case 'KeyS':
        editor.toggleScript('sub');
        return true;
      case 'KeyC':
        editor.resetCharShape();
        return true;
      case 'KeyE':
        editor.stepFontSize(1);
        return true;
      case 'KeyR':
        editor.stepFontSize(-1);
        return true;
      case 'KeyA':
        report(editor.stepLineSpacing(-10));
        return true;
      case 'KeyZ':
        report(editor.stepLineSpacing(10));
        return true;
      default:
        return false;
    }
  };

  /** Alt+글쇠 (Shift 없이) */
  const alt = (e: KeyboardEvent): boolean => {
    switch (e.code) {
      case 'KeyL':
        ui.charShape?.();
        return true;
      case 'KeyT':
        ui.paraShape?.();
        return true;
      case 'KeyC':
        editor.copyShape();
        return true;
      case 'Insert':
        ui.tableAdd?.();
        return true;
      case 'Delete':
        ui.tableDelete?.();
        return true;
      default:
        return false;
    }
  };

  /** 칸 블록(F5 또는 칸을 끌어 고름) 중의 글쇠. 처리했으면 true. */
  const blockKey = (e: KeyboardEvent): boolean => {
    if (!editor.cellSel) return false;
    const arrow: Record<string, [number, number, 'left' | 'right' | 'up' | 'down']> = {
      ArrowLeft: [0, -1, 'left'],
      ArrowRight: [0, 1, 'right'],
      ArrowUp: [-1, 0, 'up'],
      ArrowDown: [1, 0, 'down'],
    };
    const a = arrow[e.key];
    if (a) {
      if (mod(e)) report(editor.resizeBlock(a[2], false));
      else if (e.altKey) report(editor.resizeBlock(a[2], true));
      else editor.moveBlock(a[0], a[1], e.shiftKey);
      return true;
    }
    if (mod(e) && e.shiftKey && (e.code === 'KeyS' || e.code === 'KeyA')) {
      report(editor.blockCalc(e.code === 'KeyS' ? 'sum' : 'avg'));
      return true;
    }
    if (mod(e) || e.altKey) return false;
    switch (e.key === 'Escape' || e.key === 'Delete' || e.key === 'Backspace' || e.key === 'F5' ? e.key : e.code) {
      case 'Escape':
        editor.exitBlock();
        return true;
      case 'Delete':
      case 'Backspace':
        editor.clearBlock();
        return true;
      case 'F5':
        report(editor.cellBlock());
        return true;
      case 'KeyM':
        report(editor.mergeSelectedCells());
        return true;
      case 'KeyS':
        report(editor.splitBlock());
        return true;
      case 'KeyH':
        report(editor.equalizeBlock('height'));
        return true;
      case 'KeyW':
        report(editor.equalizeBlock('width'));
        return true;
      case 'KeyC':
        ui.cellFill?.();
        return true;
      case 'Enter':
      case 'Tab':
        editor.exitBlock();
        return true;
      default:
        // 블록 중에는 글자를 넣지 않는다 (한/글과 같게)
        return e.key.length === 1 || e.key === 'Process';
    }
  };

  /** Ctrl/⌘ 와 함께 누른 글쇠. 처리했으면 true. */
  const shortcut = (e: KeyboardEvent): boolean => {
    switch (e.key.toLowerCase()) {
      case 'b':
        editor.toggleFormat('b');
        return true;
      case 'i':
        editor.toggleFormat('i');
        return true;
      case 'u':
        editor.toggleFormat('u');
        return true;
      case 'z':
        if (e.shiftKey) editor.redo();
        else editor.undo();
        return true;
      case 'y':
        editor.redo();
        return true;
      case 'a':
        editor.selectAll();
        return true;
      case ']':
        editor.stepFontSize(1);
        return true;
      case '[':
        editor.stepFontSize(-1);
        return true;
      case 'f':
        ui.find?.(false);
        return true;
      case 'h':
        ui.find?.(true);
        return true;
      case 'p':
        ui.print?.();
        return true;
      default:
        return false; // 복사·붙여넣기 등은 브라우저 기본 동작 → 아래 이벤트로 처리
    }
  };

  ta.addEventListener('keydown', (e) => {
    // 글쇠 자리(code)로 판단하는 단축키는 한글 입력 상태여도 먼저 처리한다.
    if (!composing && blockKey(e)) {
      e.preventDefault();
      if (e.keyCode === 229) dropComposition = true;
      return;
    }
    if (!composing && e.altKey && !mod(e) && (e.shiftKey ? e.code !== 'Tab' && altShift(e) : alt(e))) {
      e.preventDefault();
      return;
    }
    if (!composing && mod(e) && e.shiftKey && !e.altKey && ALIGN_KEYS[e.code]) {
      e.preventDefault();
      report(editor.setAlign(ALIGN_KEYS[e.code]!));
      return;
    }
    if (!composing && e.key === 'F5') {
      e.preventDefault(); // 새로 고침 대신 칸 블록
      report(editor.cellBlock());
      return;
    }
    if (!composing && mod(e) && e.key === 'F10') {
      e.preventDefault();
      ui.symbols?.();
      return;
    }
    if (!composing && e.key === 'F7') {
      e.preventDefault();
      ui.pageSetup?.();
      return;
    }
    if (!composing && e.key === 'F6') {
      e.preventDefault();
      ui.style?.();
      return;
    }
    // 한/글: Ctrl+Shift+Insert 문단 번호, Ctrl+Shift+Delete 글머리표, Ctrl+숫자패드 −/+ 한 수준 증가/감소
    if (!composing && mod(e) && e.shiftKey && (e.key === 'Insert' || e.key === 'Delete')) {
      e.preventDefault();
      report(editor.toggleHead(e.key === 'Insert' ? 'num' : '●'));
      return;
    }
    if (!composing && mod(e) && (e.code === 'NumpadSubtract' || e.code === 'NumpadAdd')) {
      e.preventDefault();
      report(editor.stepLevel(e.code === 'NumpadSubtract' ? 1 : -1));
      return;
    }
    if (!composing && e.key === 'F1') {
      e.preventDefault();
      ui.help?.();
      return;
    }
    if (composing || e.isComposing || e.keyCode === 229) return;
    const shift = e.shiftKey;
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft':
        if (mod(e)) editor.moveWord(-1, shift);
        else editor.moveChar(-1, shift);
        break;
      case 'ArrowRight':
        if (mod(e)) editor.moveWord(1, shift);
        else editor.moveChar(1, shift);
        break;
      case 'ArrowUp':
        editor.moveLine(-1, shift);
        break;
      case 'ArrowDown':
        editor.moveLine(1, shift);
        break;
      case 'Home':
        if (mod(e)) editor.moveDocEdge(false, shift);
        else editor.moveLineEdge(false, shift);
        break;
      case 'End':
        if (mod(e)) editor.moveDocEdge(true, shift);
        else editor.moveLineEdge(true, shift);
        break;
      case 'Backspace':
        if (mod(e)) editor.deleteWord(-1);
        else editor.backspace();
        break;
      case 'Delete':
        if (mod(e)) editor.deleteWord(1);
        else editor.del();
        break;
      case 'Enter':
        // Ctrl+Enter: 본문에서는 쪽 나누기, 표 칸에서는 아래에 행 더하기 (한/글과 같게)
        if (mod(e)) report(editor.tableContext() ? editor.insertRowAndMove() : editor.pageBreak());
        else editor.enter();
        break;
      case 'Tab':
        // 표 칸: Tab 다음 칸, Shift+Tab 앞 칸 (마지막 칸에서 Tab 은 행 더하기)
        // 본문: Shift+Tab 은 커서 자리에 맞춰 내어쓰기, Alt+Shift+Tab 은 내어쓰기 없애기
        if (shift && e.altKey) editor.clearHangingIndent();
        else if (editor.nextCell(shift ? -1 : 1)) break;
        else if (shift) editor.hangingIndentAtCaret();
        else editor.type('\t');
        break;
      case 'Escape':
        handled = editor.exitBlock();
        break;
      default:
        handled = mod(e) && !e.altKey && shortcut(e);
    }
    if (handled) e.preventDefault();
  });

  ta.addEventListener('compositionstart', () => {
    composing = true;
    if (editor.cellSel) dropComposition = true;
    if (!dropComposition) editor.beginComposition();
  });
  ta.addEventListener('compositionupdate', (e) => {
    if (!dropComposition) editor.updateComposition(e.data || '');
  });
  ta.addEventListener('compositionend', (e) => {
    composing = false;
    if (!dropComposition) editor.endComposition(e.data || '');
    dropComposition = false;
    ta.value = '';
  });
  ta.addEventListener('input', (e) => {
    if (dropComposition && !composing) dropComposition = false;
    if (composing || (e as InputEvent).isComposing || editor.cellSel) {
      if (editor.cellSel && !composing) ta.value = '';
      return;
    }
    const text = ta.value;
    ta.value = '';
    if (text) editor.type(text);
  });

  // 복사·붙여넣기: 글자와 함께 서식(편집기 안에서만 읽는 형식)을 싣는다.
  const putClip = (e: ClipboardEvent): boolean => {
    const clip = editor.copyRich();
    if (!clip || !clip.text || !e.clipboardData) return false;
    e.clipboardData.setData('text/plain', clip.text);
    if (clip.paras.length) {
      const json = JSON.stringify(clip);
      for (const type of [RICH_MIME, RICH_FALLBACK]) {
        try {
          e.clipboardData.setData(type, json);
        } catch {
          /* 이 브라우저는 그 형식을 못 싣는다 */
        }
      }
    }
    lastClip = clip;
    e.preventDefault();
    return true;
  };
  ta.addEventListener('copy', (e) => {
    putClip(e);
  });
  ta.addEventListener('cut', (e) => {
    if (!putClip(e)) return;
    if (editor.cellSel) editor.clearBlock();
    else editor.deleteSelection();
  });
  ta.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text/plain') ?? '';
    e.preventDefault();
    const image = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (image && !text) {
      ui.insertImage?.(image);
      return;
    }
    let rich: RichClip | null = null;
    for (const type of [RICH_MIME, RICH_FALLBACK]) {
      if (rich) break;
      try {
        const raw = e.clipboardData?.getData(type);
        if (raw) rich = JSON.parse(raw) as RichClip;
      } catch {
        rich = null;
      }
    }
    if (!rich && lastClip && lastClip.text.replace(/\r/g, '') === text.replace(/\r/g, '')) rich = lastClip;
    if (rich && Array.isArray(rich.paras) && rich.paras.length && rich.text.replace(/\r/g, '') === text.replace(/\r/g, '')) editor.pasteRich(rich);
    else if (text) editor.type(text);
  });

  ta.addEventListener('focus', () => view.scroller.classList.add('focused'));
  ta.addEventListener('blur', () => view.scroller.classList.remove('focused'));

  // 마우스: 누르면 커서, 끌면 선택, 두 번 누르면 낱말 선택
  let dragging = false;
  pagesEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    view.focus();
    const pos = view.posFromPoint(e.clientX, e.clientY);
    if (!pos) return;
    editor.moveHead(pos, e.shiftKey);
    if (e.detail === 2) {
      editor.selectWord();
      return;
    }
    dragging = true;
    pagesEl.setPointerCapture(e.pointerId);
  });
  pagesEl.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const pos = view.posFromPoint(e.clientX, e.clientY);
    if (pos) editor.moveHead(pos, true);
  });
  const stop = (e: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    if (pagesEl.hasPointerCapture(e.pointerId)) pagesEl.releasePointerCapture(e.pointerId);
  };
  // 그림 파일을 쪽에 끌어 놓으면 놓은 자리 문단 뒤에 넣는다
  pagesEl.addEventListener('dragover', (e) => {
    if ([...(e.dataTransfer?.items ?? [])].some((i) => i.kind === 'file')) e.preventDefault();
  });
  pagesEl.addEventListener('drop', (e) => {
    const image = [...(e.dataTransfer?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (!image) return;
    e.preventDefault();
    const pos = view.posFromPoint(e.clientX, e.clientY);
    if (pos) editor.setCaret(pos);
    view.focus();
    ui.insertImage?.(image);
  });
  pagesEl.addEventListener('pointerup', stop);
  pagesEl.addEventListener('pointercancel', stop);
}

// 첫 화면: 업무 폴더 트리(최대 3단계) + 문서 목록, 문서 올리기/새로 만들기
//
// 문서 옮기기: 줄의 「옮기기」(폴더 고르기 창), 줄을 왼쪽 폴더로 끌어다 놓기,
// 여러 줄을 골라 한꺼번에 옮기기/지우기. 파일을 목록으로 끌어다 놓으면 올린다.

import { api, h, errorMessage } from './api.ts';
import type { DocKind, DocMeta, FolderInfo, Role } from './api.ts';
import { session } from './session.ts';
import { openShareDialog, openFolderGrants } from './share.ts';
import { statusButton, doneButton, fmtDateTime } from './status.ts';
import { openProfileDialog } from './profile.ts';
import { formDialog } from './shell.ts';

const fmtTime = (iso: string): string => new Date(iso).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' });
const fmtDay = (iso: string): string => new Date(iso).toLocaleDateString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit' });
const fmtClock = (d: Date): string => d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });

/** 최근 시각은 "3분 전", "어제 14:20" 처럼 가깝게 보여 준다. */
export function ago(iso: string, now = Date.now()): string {
  const t = new Date(iso);
  const diff = now - t.getTime();
  if (diff < 60_000) return '방금 전';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}분 전`;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  if (t.getTime() >= today.getTime()) return `${Math.floor(diff / 3600_000)}시간 전`;
  if (t.getTime() >= today.getTime() - 86400_000) return `어제 ${fmtClock(t)}`;
  if (t.getFullYear() === today.getFullYear()) return `${t.getMonth() + 1}월 ${t.getDate()}일`;
  return t.toLocaleDateString('ko-KR');
}

/** 사흘 안에 지워질 문서 */
const expiringSoon = (iso: string): boolean => Date.parse(iso) - Date.now() < 3 * 86400_000;
const KIND_LABEL: Record<DocKind, string> = { hwpx: '한글', xlsx: '엑셀' };
const ROLE_NOTE: Record<Role, string> = { owner: '', edit: '', view: '보기' };
const canWrite = (r: Role): boolean => r === 'owner' || r === 'edit';
const UPLOADABLE = /\.(hwpx|hwp|xlsx)$/i;
/** 끌어다 놓는 문서 id 목록 (다른 창·앱으로는 의미 없는 형식) */
const DOC_MIME = 'application/x-coedit-docs';
const SORT_KEY = 'coedit.sort';
type SortBy = 'recent' | 'name';

/** 폴더 목록을 트리 순서로 펼친다. 상위 폴더가 안 보이는 폴더는 맨 위에 둔다. */
function flattenTree(folders: FolderInfo[]): { f: FolderInfo; level: number }[] {
  const ids = new Set(folders.map((f) => f.id));
  const kids = new Map<string | null, FolderInfo[]>();
  for (const f of folders) {
    const p = f.parentId && ids.has(f.parentId) ? f.parentId : null;
    kids.set(p, [...(kids.get(p) ?? []), f]);
  }
  for (const list of kids.values()) list.sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  const out: { f: FolderInfo; level: number }[] = [];
  const walk = (p: string | null, level: number): void => {
    for (const f of kids.get(p) ?? []) {
      out.push({ f, level });
      walk(f.id, level + 1);
    }
  };
  walk(null, 0);
  return out;
}

const pathText = (p: { name: string }[]): string => p.map((x) => x.name).join(' › ');

/**
 * 옮길 폴더를 고르는 창. 편집할 수 있는 폴더만 고를 수 있다.
 * 고르면 폴더 id(폴더 밖은 null), 닫으면 undefined.
 */
function pickFolder(what: string, here: Set<string | null>, folders: FolderInfo[]): Promise<string | null | undefined> {
  return new Promise((resolve) => {
    let result: string | null | undefined;
    let chosen: string | null | undefined;
    const dialog = h('dialog', { class: 'share move-dialog', 'aria-label': '폴더로 옮기기' });
    const ok = h('button', { class: 'btn primary', type: 'submit', disabled: true }, '옮기기');
    const list = h('div', { class: 'pick-list', role: 'radiogroup', 'aria-label': '옮길 곳' });
    const filter = h('input', { type: 'search', class: 'pick-filter', placeholder: '폴더 이름으로 찾기', 'aria-label': '폴더 찾기' });

    const option = (id: string | null, label: string, level: number, sub?: string): HTMLLabelElement => {
      const isHere = here.size === 1 && here.has(id);
      const radio = h('input', { type: 'radio', name: 'target', value: id ?? '', disabled: isHere });
      radio.addEventListener('change', () => {
        chosen = id;
        ok.disabled = false;
      });
      const el = h(
        'label',
        { class: `pick lv${Math.min(level, 2)}${isHere ? ' here' : ''}`, 'data-search': `${label} ${sub ?? ''}`.toLowerCase() },
        radio,
        h('span', { class: 'pick-name' }, label),
        isHere ? h('span', { class: 'pick-note' }, '지금 있는 곳') : sub ? h('span', { class: 'pick-note' }, sub) : null,
      );
      // 두 번 누르면 바로 옮긴다.
      el.addEventListener('dblclick', () => !isHere && form.requestSubmit());
      return el;
    };
    const render = (): void => {
      const targets = flattenTree(folders.filter((f) => canWrite(f.role)));
      list.replaceChildren(
        option(null, '폴더 밖', 0, '어느 폴더에도 두지 않음'),
        ...targets.map(({ f, level }) => option(f.id, f.name, level, f.role === 'edit' ? `${f.ownerUser?.name ?? ''} 님 폴더` : undefined)),
      );
      if (!targets.length) list.append(h('p', { class: 'hint' }, '옮길 수 있는 업무 폴더가 없습니다. 아래 「새 폴더 만들기」로 만들 수 있습니다.'));
      filter.hidden = targets.length < 8;
    };
    filter.addEventListener('input', () => {
      const q = filter.value.trim().toLowerCase();
      for (const el of list.querySelectorAll<HTMLElement>('label.pick')) el.hidden = !!q && !el.dataset.search!.includes(q);
    });

    const makeFolder = async (): Promise<void> => {
      const v = await formDialog('새 업무 폴더', [{ name: 'name', label: '폴더 이름', value: '', hint: '맨 위에 만들고 고른 문서를 바로 옮깁니다.' }], '만들고 옮기기');
      if (!v?.name?.trim()) return;
      try {
        const f = await api.createFolder(v.name, null);
        result = f.id;
        dialog.close();
      } catch (e) {
        alert(errorMessage(e));
      }
    };

    const form = h(
      'form',
      { method: 'dialog' },
      h('h2', {}, '폴더로 옮기기'),
      h('p', { class: 'hint' }, `${what} 옮길 폴더를 고르세요. 편집 권한이 있는 폴더만 보입니다. 폴더에 권한이 있는 사람은 옮긴 문서도 열 수 있습니다.`),
      filter,
      list,
      h(
        'div',
        { class: 'actions' },
        h('button', { class: 'btn', type: 'button', onclick: () => void makeFolder() }, '+ 새 폴더 만들기'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn', type: 'button', onclick: () => dialog.close() }, '취소'),
        ok,
      ),
    );
    form.addEventListener('submit', () => {
      if (chosen !== undefined) result = chosen;
    });
    dialog.append(form);
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    });
    render();
    document.body.append(dialog);
    dialog.showModal();
    (list.querySelector<HTMLInputElement>('input:not(:disabled)') ?? filter).focus();
  });
}

/** view: undefined = 모든 문서, 'none' = 폴더 밖 문서, 그 밖 = 폴더 id */
export async function showHome(root: HTMLElement, view?: string): Promise<() => void> {
  const user = session.user!;
  const status = h('p', { class: 'status', role: 'status', 'aria-live': 'polite' });
  const listEl = h('ul', { class: 'doc-list', 'aria-label': '문서 목록' });
  const nav = h('nav', { class: 'folders', 'aria-label': '업무 폴더' });
  const heading = h('div', { class: 'folder-head' });
  const actions = h('div', { class: 'card actions' });
  const main = h('section', { class: 'home-main' });
  let folders: FolderInfo[] = [];
  let docs: DocMeta[] = [];
  /** 고른 문서(올린 사람만 고를 수 있다). 새로 고쳐도 남는다. */
  const selected = new Set<string>();
  /** 끌고 있는 문서 — 끄는 동안에는 목록을 새로 그리지 않는다. */
  let dragIds: string[] | null = null;
  let busy = false;
  /** 계속 저장하지 않는 문서의 보관 기간 (0 = 자동 삭제 안 함) */
  let retentionDays = 0;
  let sortBy: SortBy = localStorage.getItem(SORT_KEY) === 'name' ? 'name' : 'recent';

  // ── 알림 줄: 오류는 붉게 남기고, 잘된 일은 잠시 뒤 지운다 ──
  let sayTimer: ReturnType<typeof setTimeout> | undefined;
  function say(text: string, tone: 'info' | 'ok' | 'err' = 'info'): void {
    clearTimeout(sayTimer);
    status.textContent = text;
    status.className = `status ${tone}`;
    if (tone === 'ok') sayTimer = setTimeout(() => say(''), 6000);
  }

  const keepNew = h('input', { type: 'checkbox', id: 'keep-new' });
  const keepHint = h('span', { class: 'keep-hint' });
  const renderKeepHint = (): void => {
    keepHint.textContent = keepNew.checked
      ? '기간 없이 보관합니다.'
      : retentionDays
        ? `고르지 않으면 마지막 수정 뒤 ${retentionDays}일이 지나면 자동으로 지워집니다.`
        : '지금은 자동 삭제가 꺼져 있어 고르지 않아도 지워지지 않습니다.';
  };
  keepNew.addEventListener('change', renderKeepHint);
  const current = (): FolderInfo | undefined => (view && view !== 'none' ? folders.find((f) => f.id === view) : undefined);
  const writableHere = (): boolean => {
    const f = current();
    return !f || canWrite(f.role);
  };
  const byId = (id: string): DocMeta | undefined => docs.find((d) => d.id === id);
  const folderLabel = (id: string | null): string => {
    const f = id ? folders.find((x) => x.id === id) : undefined;
    return f ? `"${pathText(f.path)}" 폴더` : '폴더 밖';
  };
  const what = (list: DocMeta[]): string => (list.length === 1 ? `"${list[0]!.title}"` : `문서 ${list.length}개`);
  /** what() 에 조사를 붙인다: 제목 뒤에는 '을(를)', "문서 N개" 뒤에는 '를'. */
  const whatJ = (list: DocMeta[], one: '을(를)' | '은(는)' | '의', many: string): string => `${what(list)}${list.length === 1 ? one : many}`;

  const open = (meta: DocMeta): void => {
    location.hash = `#/d/${meta.id}`;
  };

  async function create(kind: DocKind): Promise<void> {
    say('새 문서 만드는 중…');
    try {
      open(await api.create(null, kind, current()?.id ?? null, keepNew.checked));
    } catch (e) {
      say(errorMessage(e), 'err');
    }
  }

  /** 파일 하나면 올린 뒤 바로 열고, 여러 개면 모두 올리고 목록에 남는다. */
  async function upload(files: File[]): Promise<void> {
    const ok = files.filter((f) => UPLOADABLE.test(f.name));
    const skipped = files.length - ok.length;
    if (!ok.length) {
      say('HWPX·XLSX 파일만 올릴 수 있습니다.', 'err');
      return;
    }
    const folderId = current()?.id ?? null;
    const kindOf = (f: File): DocKind => (/\.xlsx$/i.test(f.name) ? 'xlsx' : 'hwpx');
    if (ok.length === 1 && !skipped) {
      say(`"${ok[0]!.name}" 올리는 중…`);
      try {
        open(await api.create(ok[0]!, kindOf(ok[0]!), folderId, keepNew.checked));
      } catch (e) {
        say(errorMessage(e), 'err');
      }
      return;
    }
    busy = true;
    const failed: string[] = [];
    for (const [i, f] of ok.entries()) {
      say(`${ok.length}개 중 ${i + 1}번째 "${f.name}" 올리는 중…`);
      try {
        await api.create(f, kindOf(f), folderId, keepNew.checked);
      } catch (e) {
        failed.push(`${f.name}: ${errorMessage(e)}`);
      }
    }
    busy = false;
    const done = ok.length - failed.length;
    const notes = [skipped ? `HWPX·XLSX가 아닌 파일 ${skipped}개는 건너뛰었습니다.` : '', ...failed].filter(Boolean).join(' ');
    say(`${done}개 문서를 올렸습니다.${notes ? ` ${notes}` : ''}`, failed.length || skipped ? 'err' : 'ok');
    await refresh();
  }

  async function removeMany(list: DocMeta[]): Promise<void> {
    if (!list.length) return;
    const msg =
      list.length === 1
        ? `"${list[0]!.title}" 문서를 지울까요? 함께 편집하던 사람들도 더는 열 수 없습니다.`
        : `고른 문서 ${list.length}개를 지울까요? 함께 편집하던 사람들도 더는 열 수 없습니다.\n\n${list.map((d) => `· ${d.title}`).join('\n')}`;
    if (!confirm(msg)) return;
    const results = await Promise.allSettled(list.map((d) => api.remove(d.id)));
    const bad = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    for (const d of list) selected.delete(d.id);
    if (bad.length) say(`${list.length - bad.length}개를 지웠고 ${bad.length}개는 지우지 못했습니다: ${errorMessage(bad[0]!.reason)}`, 'err');
    else say(list.length === 1 ? `"${list[0]!.title}" 문서를 지웠습니다.` : `문서 ${list.length}개를 지웠습니다.`, 'ok');
    await refresh();
  }

  /** 문서를 폴더로 옮긴다. 이미 그 폴더에 있는 문서는 건너뛴다. */
  async function moveMany(ids: string[], folderId: string | null): Promise<void> {
    const list = ids.map(byId).filter((d): d is DocMeta => !!d && d.role === 'owner');
    const todo = list.filter((d) => (d.folderId ?? null) !== folderId);
    if (!todo.length) {
      if (list.length) say(`이미 ${folderLabel(folderId)}에 있습니다.`);
      return;
    }
    say(`${what(todo)} 옮기는 중…`);
    const results = await Promise.allSettled(todo.map((d) => api.moveToFolder(d.id, folderId)));
    const bad = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    todo.forEach((d, i) => results[i]!.status === 'fulfilled' && selected.delete(d.id));
    if (bad.length) say(`${todo.length - bad.length}개를 옮겼고 ${bad.length}개는 옮기지 못했습니다: ${errorMessage(bad[0]!.reason)}`, 'err');
    else say(`${whatJ(todo, '을(를)', '를')} ${folderLabel(folderId)}${folderId ? '로' : '으로'} 옮겼습니다.`, 'ok');
    await refresh();
  }

  async function askMove(list: DocMeta[]): Promise<void> {
    if (!list.length) return;
    const target = await pickFolder(whatJ(list, '을(를)', '를'), new Set(list.map((d) => d.folderId ?? null)), folders);
    if (target === undefined) return;
    await moveMany(
      list.map((d) => d.id),
      target,
    );
  }

  async function setKeepMany(list: DocMeta[], keep: boolean): Promise<void> {
    if (!list.length) return;
    if (!keep && retentionDays && !confirm(`${whatJ(list, '의', '의')} 계속 저장을 끌까요?\n마지막 수정 뒤 ${retentionDays}일이 지나면 자동으로 지워집니다.`)) return;
    const results = await Promise.allSettled(list.map((d) => api.setKeep(d.id, keep)));
    const bad = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (bad) say(errorMessage(bad.reason), 'err');
    else say(keep ? `${whatJ(list, '을(를)', '를')} 계속 저장합니다.` : `${whatJ(list, '은(는)', '는')} 보관 기간이 지나면 자동으로 지워집니다.`, 'ok');
    await refresh();
  }

  // ── 끌어다 놓기 ──
  function endDrag(): void {
    dragIds = null;
    root.classList.remove('dragging-docs');
    for (const el of root.querySelectorAll('.drop-over, .drag-src')) el.classList.remove('drop-over', 'drag-src');
  }

  function startDrag(e: DragEvent, d: DocMeta, li: HTMLElement): void {
    const ids = selected.has(d.id) ? docs.filter((x) => selected.has(x.id)).map((x) => x.id) : [d.id];
    dragIds = ids;
    const dt = e.dataTransfer!;
    dt.effectAllowed = 'move';
    dt.setData(DOC_MIME, ids.join(','));
    dt.setData('text/plain', ids.map((id) => byId(id)?.title ?? '').join('\n'));
    if (ids.length > 1) {
      // 여러 개를 끌 때는 "문서 N개" 꼬리표를 보여 준다.
      const ghost = h('div', { class: 'drag-ghost' }, `문서 ${ids.length}개`);
      document.body.append(ghost);
      dt.setDragImage(ghost, 10, 10);
      setTimeout(() => ghost.remove());
    }
    for (const id of ids) listEl.querySelector(`li[data-id="${id}"]`)?.classList.add('drag-src');
    li.classList.add('drag-src');
    // 클래스를 바로 붙이면 Chrome 이 끌기를 멈출 때가 있어 한 틀 뒤에 붙인다.
    requestAnimationFrame(() => dragIds && root.classList.add('dragging-docs'));
    say('왼쪽의 폴더에 놓으면 그 폴더로 옮겨집니다. 점선 테두리가 놓을 수 있는 곳입니다.');
  }

  /** 문서를 놓을 수 있는 폴더 링크로 만든다. */
  function dropTarget(el: HTMLElement, folderId: string | null): void {
    el.dataset.drop = folderId ?? 'none';
    el.addEventListener('dragover', (e) => {
      if (!dragIds || !e.dataTransfer?.types.includes(DOC_MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      el.classList.add('drop-over');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-over'));
    el.addEventListener('drop', (e) => {
      const ids = e.dataTransfer?.getData(DOC_MIME);
      if (!ids) return;
      e.preventDefault();
      endDrag();
      void moveMany(ids.split(','), folderId);
    });
  }

  function keepChip(d: DocMeta): HTMLElement | null {
    if (!retentionDays) return null;
    const mine = d.role === 'owner';
    if (d.keep) {
      return mine
        ? h('button', { type: 'button', class: 'chip keep on', 'aria-pressed': 'true', title: '누르면 계속 저장을 끕니다.', onclick: () => void setKeepMany([d], false) }, '계속 저장')
        : h('span', { class: 'chip keep on' }, '계속 저장');
    }
    if (!d.expiresAt) return null;
    const soon = expiringSoon(d.expiresAt);
    return h(
      'span',
      { class: `expire${soon ? ' soon' : ''}`, title: '계속 저장을 고르지 않은 문서는 마지막 수정 뒤 보관 기간이 지나면 지워집니다. 고치면 기간이 다시 시작됩니다.' },
      `${fmtDay(d.expiresAt)} 자동 삭제 예정`,
      mine ? h('button', { type: 'button', class: 'chip keep', 'aria-pressed': 'false', onclick: () => void setKeepMany([d], true) }, '계속 저장하기') : null,
    );
  }

  function row(d: DocMeta): HTMLLIElement {
    const mine = d.role === 'owner';
    const people = d.shares.map((g) => g.name).join(', ');
    const who = mine ? (people ? `${people}와 함께` : '내가 올림') : `${d.ownerUser?.name ?? '알 수 없음'} 님 문서`;
    const where = view !== d.folderId && d.path.length ? h('a', { class: 'in-folder', href: `#/f/${d.folderId}`, title: '폴더 열기' }, pathText(d.path)) : null;
    const pick = mine
      ? h('input', { type: 'checkbox', class: 'pick-doc', checked: selected.has(d.id), 'aria-label': `"${d.title}" 고르기` })
      : null;
    pick?.addEventListener('change', () => {
      if (pick.checked) selected.add(d.id);
      else selected.delete(d.id);
      li.classList.toggle('picked', pick.checked);
      renderBulk();
    });
    const li = h(
      'li',
      { 'data-id': d.id, class: selected.has(d.id) ? 'picked' : null, draggable: mine ? 'true' : null, title: mine ? '끌어서 왼쪽 폴더에 놓으면 옮겨집니다.' : null },
      h('span', { class: 'pick-cell' }, pick),
      h('span', { class: `kind kind-${d.kind}` }, KIND_LABEL[d.kind]),
      h(
        'span',
        { class: 'doc-main' },
        h(
          'a',
          { href: `#/d/${d.id}`, class: 'doc-title', draggable: 'false' },
          d.title,
          d.role === 'view' ? h('span', { class: 'ro' }, '보기 전용') : null,
          d.myDone ? h('span', { class: 'pill ok', title: `${fmtDateTime(d.myDone)}에 수정완료` }, '수정완료') : null,
        ),
        h(
          'span',
          { class: 'doc-sub' },
          where,
          h('span', {}, who),
          h('span', { class: 'when', title: `마지막 수정 ${fmtTime(d.updatedAt)}` }, ago(d.updatedAt)),
          keepChip(d),
        ),
      ),
      h(
        'span',
        { class: 'doc-actions' },
        mine ? h('button', { class: 'btn small', type: 'button', 'aria-label': `"${d.title}" 폴더 옮기기`, onclick: () => void askMove([d]) }, '옮기기') : null,
        h('button', { class: 'btn small', type: 'button', onclick: () => openShareDialog(d, () => void refresh()) }, mine ? '공유' : '권한'),
        h('a', { href: api.exportUrl(d.id), class: 'btn small', download: '' }, '받기'),
        statusButton(d),
        doneButton(d, () => void refresh()),
        mine ? h('button', { class: 'btn small danger', type: 'button', onclick: () => void removeMany([d]) }, '지우기') : null,
      ),
    );
    if (mine) {
      li.addEventListener('dragstart', (e) => startDrag(e, d, li));
      li.addEventListener('dragend', () => {
        endDrag();
        if (status.textContent?.startsWith('왼쪽의 폴더에')) say('');
      });
    }
    return li;
  }

  // ── 찾기·정렬·고르기 ──
  const search = h('input', { type: 'search', class: 'doc-search', placeholder: '문서 이름·올린 사람·폴더로 찾기', 'aria-label': '문서 찾기' });
  search.addEventListener('input', () => renderList());
  const sortSel = h(
    'select',
    { class: 'doc-sort', 'aria-label': '정렬' },
    h('option', { value: 'recent' }, '최근 수정순'),
    h('option', { value: 'name' }, '이름순'),
  );
  sortSel.value = sortBy;
  sortSel.addEventListener('change', () => {
    sortBy = sortSel.value === 'name' ? 'name' : 'recent';
    localStorage.setItem(SORT_KEY, sortBy);
    renderList();
  });
  const pickAll = h('input', { type: 'checkbox', 'aria-label': '보이는 내 문서 모두 고르기' });
  const pickAllLabel = h('label', { class: 'pick-all', title: '보이는 내 문서 모두 고르기' }, pickAll, h('span', {}, '모두'));
  pickAll.addEventListener('change', () => {
    for (const d of visible().filter((x) => x.role === 'owner')) {
      if (pickAll.checked) selected.add(d.id);
      else selected.delete(d.id);
    }
    renderList();
  });
  const listTools = h('div', { class: 'list-tools' }, pickAllLabel, search, sortSel);
  const bulk = h('div', { class: 'bulk-bar', role: 'region', 'aria-label': '고른 문서', hidden: true });

  function visible(): DocMeta[] {
    const q = search.value.trim().toLowerCase();
    const list = q
      ? docs.filter((d) => [d.title, d.ownerUser?.name ?? '', pathText(d.path)].join(' ').toLowerCase().includes(q))
      : [...docs];
    if (sortBy === 'name') list.sort((a, b) => a.title.localeCompare(b.title, 'ko'));
    else list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return list;
  }

  function renderBulk(): void {
    const picked = docs.filter((d) => selected.has(d.id));
    const mineShown = visible().filter((d) => d.role === 'owner');
    const shownPicked = mineShown.filter((d) => selected.has(d.id)).length;
    pickAllLabel.hidden = !mineShown.length;
    pickAll.checked = !!mineShown.length && shownPicked === mineShown.length;
    pickAll.indeterminate = shownPicked > 0 && shownPicked < mineShown.length;
    bulk.hidden = !picked.length;
    if (!picked.length) {
      bulk.replaceChildren();
      return;
    }
    const allKept = picked.every((d) => d.keep);
    bulk.replaceChildren(
      h('strong', {}, `${picked.length}개 고름`),
      h('button', { class: 'btn small primary', type: 'button', onclick: () => void askMove(picked) }, '폴더로 옮기기'),
      ...(retentionDays ? [h('button', { class: 'btn small', type: 'button', onclick: () => void setKeepMany(picked, !allKept) }, allKept ? '계속 저장 끄기' : '계속 저장')] : []),
      h('button', { class: 'btn small danger', type: 'button', onclick: () => void removeMany(picked) }, '지우기'),
      h('button', { class: 'btn small', type: 'button', onclick: () => (selected.clear(), renderList()) }, '고르기 취소'),
      h('span', { class: 'hint' }, '고른 문서 중 하나를 끌어 폴더에 놓아도 함께 옮겨집니다.'),
    );
  }

  function emptyState(): HTMLLIElement {
    const q = search.value.trim();
    if (q) return h('li', { class: 'empty' }, `"${q}"에 맞는 문서가 없습니다.`, h('button', { class: 'btn small', type: 'button', onclick: () => ((search.value = ''), renderList()) }, '찾기 지우기'));
    const f = current();
    const where = f ? '이 폴더에는' : view === 'none' ? '폴더 밖에는' : '아직';
    return h(
      'li',
      { class: 'empty' },
      h('strong', {}, `${where} 문서가 없습니다.`),
      writableHere()
        ? h('span', {}, '위의 「파일 올리기」로 HWPX·XLSX 파일을 올리거나 빈 문서를 만들어 보세요. 파일을 이 목록 위로 끌어다 놓아도 올라갑니다.')
        : h('span', {}, '이 폴더는 보기 권한만 있어 문서를 올릴 수 없습니다.'),
      f && writableHere() ? h('span', {}, '다른 곳의 문서는 「옮기기」나 끌어다 놓기로 이 폴더에 넣을 수 있습니다.') : null,
    );
  }

  function renderList(): void {
    const list = visible();
    listEl.replaceChildren(...list.map(row));
    if (!list.length) listEl.append(emptyState());
    listTools.hidden = !docs.length;
    renderBulk();
  }

  function renderNav(): void {
    const link = (href: string, label: string, on: boolean, level = 0, count?: number, note?: string): HTMLAnchorElement =>
      h(
        'a',
        { href, class: `lv${level}${on ? ' on' : ''}`, 'aria-current': on ? 'page' : null, title: label },
        h('span', { class: 'fname' }, label),
        note ? h('span', { class: 'fnote' }, note) : null,
        count !== undefined ? h('span', { class: 'count' }, String(count)) : null,
      );
    const outside = link('#/f/none', '폴더 밖 문서', view === 'none');
    dropTarget(outside, null);
    nav.replaceChildren(
      link('#/', '모든 문서', !view),
      outside,
      h('p', { class: 'nav-title' }, '업무 폴더'),
      ...flattenTree(folders).map(({ f, level }) => {
        const a = link(`#/f/${f.id}`, f.name, view === f.id, Math.min(level, 2), f.docCount, ROLE_NOTE[f.role]);
        if (canWrite(f.role)) dropTarget(a, f.id);
        return a;
      }),
      ...(folders.length ? [] : [h('p', { class: 'nav-empty' }, '폴더를 만들어 문서를 업무별로 모으고, 폴더째로 권한을 줄 수 있습니다.')]),
      h('button', { class: 'btn small new-folder', type: 'button', onclick: () => void newFolder(null) }, '+ 새 폴더'),
    );
  }

  function renderHeading(): void {
    const f = current();
    actions.hidden = !writableHere();
    if (!f) {
      heading.replaceChildren(h('h2', {}, view === 'none' ? '폴더 밖 문서' : '모든 문서'));
      return;
    }
    const owner = f.role === 'owner';
    const granted = f.grants.map((g) => `${g.name}(${g.role === 'edit' ? '편집' : '보기'})`).join(', ');
    heading.replaceChildren(
      ...(f.path.length > 1 ? [h('p', { class: 'crumbs' }, ...f.path.slice(0, -1).flatMap((p) => [h('a', { href: `#/f/${p.id}` }, p.name), ' › ']))] : []),
      h('h2', {}, f.name, f.role === 'view' ? h('span', { class: 'ro' }, '보기 전용') : null),
      h('p', { class: 'hint' }, `만든 사람: ${f.ownerUser?.name ?? '-'} · 이 폴더 권한: ${granted || '없음'}${f.depth > 1 ? ' · 상위 폴더 권한도 적용됩니다' : ''}`),
      h(
        'div',
        { class: 'folder-actions' },
        h('button', { class: 'btn small', type: 'button', onclick: () => openFolderGrants(f, () => void refresh()) }, owner ? '권한 관리' : '권한 보기'),
        f.canAddChild ? h('button', { class: 'btn small', type: 'button', onclick: () => void newFolder(f) }, '+ 하위 폴더') : null,
        owner ? h('button', { class: 'btn small', type: 'button', onclick: () => void renameFolder(f) }, '이름 바꾸기') : null,
        owner ? h('button', { class: 'btn small danger', type: 'button', onclick: () => void removeFolder(f) }, '폴더 지우기') : null,
      ),
    );
  }

  async function newFolder(parent: FolderInfo | null): Promise<void> {
    const v = await formDialog(
      parent ? '하위 폴더 만들기' : '새 업무 폴더',
      [{ name: 'name', label: '폴더 이름', value: '', hint: parent ? `"${pathText(parent.path)}" 안에 만듭니다.` : '예: 2027 예산 편성' }],
      '만들기',
    );
    if (!v?.name?.trim()) return;
    try {
      const f = await api.createFolder(v.name, parent?.id ?? null);
      location.hash = `#/f/${f.id}`;
    } catch (e) {
      say(errorMessage(e), 'err');
    }
  }

  async function renameFolder(f: FolderInfo): Promise<void> {
    const v = await formDialog('폴더 이름 바꾸기', [{ name: 'name', label: '폴더 이름', value: f.name }], '바꾸기');
    const name = v?.name?.trim();
    if (!name || name === f.name) return;
    try {
      await api.renameFolder(f.id, name);
      say(`폴더 이름을 "${name}"(으)로 바꿨습니다.`, 'ok');
    } catch (e) {
      say(errorMessage(e), 'err');
    }
    await refresh();
  }

  async function removeFolder(f: FolderInfo): Promise<void> {
    const up = f.parentId ? '상위 폴더로' : '폴더 밖으로';
    if (!confirm(`"${f.name}" 폴더와 그 하위 폴더를 지울까요? 안의 문서는 지워지지 않고 ${up} 옮겨집니다. 이 폴더 권한으로 열던 사람은 더는 열 수 없습니다.`)) return;
    try {
      await api.removeFolder(f.id);
      location.hash = f.parentId ? `#/f/${f.parentId}` : '#/';
    } catch (e) {
      say(errorMessage(e), 'err');
    }
  }

  async function refresh(): Promise<void> {
    try {
      let cfg: { retentionDays: number };
      [folders, docs, cfg] = await Promise.all([api.folders(), api.list(view), api.config()]);
      retentionDays = cfg.retentionDays;
      renderKeepHint();
    } catch (e) {
      say(errorMessage(e), 'err');
    }
    if (view && view !== 'none' && !current()) {
      // 폴더가 없어졌거나 권한을 잃었다.
      location.hash = '#/';
      return;
    }
    // 지워졌거나 남에게 넘어간 문서는 고른 목록에서 뺀다.
    const mineIds = new Set(docs.filter((d) => d.role === 'owner').map((d) => d.id));
    for (const id of selected) if (!mineIds.has(id)) selected.delete(id);
    document.title = `${current()?.name ?? '문서'} — 문서 동시편집`;
    renderNav();
    renderHeading();
    renderList();
  }

  const fileInput = h('input', { type: 'file', accept: '.hwpx,.hwp,.xlsx', multiple: true, hidden: true });
  fileInput.addEventListener('change', () => {
    const files = [...(fileInput.files ?? [])];
    fileInput.value = '';
    if (files.length) void upload(files);
  });
  actions.append(
    h('button', { class: 'btn primary', type: 'button', onclick: () => fileInput.click() }, '파일 올리기 (HWPX·XLSX)'),
    h('button', { class: 'btn', type: 'button', onclick: () => void create('hwpx') }, '빈 한글 문서'),
    h('button', { class: 'btn', type: 'button', onclick: () => void create('xlsx') }, '빈 엑셀 문서'),
    fileInput,
    h('span', { class: 'keep-new' }, h('label', { for: 'keep-new' }, keepNew, ' 계속 저장'), keepHint),
    h('span', { class: 'drop-tip' }, '파일을 문서 목록 위로 끌어다 놓아도 올라갑니다.'),
  );

  // ── 파일을 끌어다 놓아 올리기 ──
  const hasFiles = (e: DragEvent): boolean => !!e.dataTransfer?.types.includes('Files');
  main.addEventListener('dragover', (e) => {
    if (!hasFiles(e) || !writableHere()) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'copy';
    main.classList.add('file-over');
  });
  main.addEventListener('dragleave', (e) => {
    if (!main.contains(e.relatedTarget as Node | null)) main.classList.remove('file-over');
  });
  main.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    main.classList.remove('file-over');
    if (!writableHere()) return;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length) void upload(files);
  });
  // 놓을 곳 밖에 파일을 떨어뜨려도 브라우저가 파일을 열며 이 화면을 떠나지 않게 한다.
  const swallow = (e: DragEvent): void => {
    if (hasFiles(e)) e.preventDefault();
  };
  window.addEventListener('dragover', swallow);
  window.addEventListener('drop', swallow);

  const logout = async (): Promise<void> => {
    await api.logout();
    session.set(null);
    location.hash = '#/login';
  };

  main.append(heading, actions, status, listTools, bulk, listEl);
  root.append(
    h(
      'main',
      { class: 'home' },
      h(
        'header',
        { class: 'home-head' },
        h('h1', {}, '문서 동시편집'),
        h(
          'span',
          { class: 'me' },
          h('span', { class: 'me-name' }, `${user.name} (${user.username})`),
          h('button', { class: 'btn small', type: 'button', onclick: () => openProfileDialog() }, '내 정보'),
          user.role === 'admin' ? h('a', { class: 'btn small', href: '#/admin' }, '관리') : null,
          h('button', { class: 'btn small', type: 'button', onclick: () => void logout() }, '로그아웃'),
        ),
      ),
      h('div', { class: 'home-body' }, nav, main),
    ),
  );
  await refresh();
  main.dataset.dropLabel = current() ? `"${current()!.name}" 폴더에 올립니다` : view === 'none' ? '폴더 밖에 올립니다' : '여기에 놓으면 올립니다';
  // 다른 사람이 새로 공유한 문서가 보이도록 가끔, 그리고 창으로 돌아올 때 새로 고친다.
  // 끌거나 올리는 중, 또는 창이 열려 있을 때는 건너뛴다.
  const quiet = (): boolean => !!dragIds || busy || main.classList.contains('file-over') || !!document.querySelector('dialog[open]');
  const timer = setInterval(() => quiet() || void refresh(), 15000);
  const onFocus = (): void => {
    if (!quiet()) void refresh();
  };
  window.addEventListener('focus', onFocus);
  return () => {
    clearInterval(timer);
    clearTimeout(sayTimer);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('dragover', swallow);
    window.removeEventListener('drop', swallow);
  };
}

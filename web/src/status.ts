// 현황 창과 「수정완료」 단추.
//  - 편집 권한을 받은 사람은 자기 몫의 편집을 마치면 「수정완료」를 누른다. 누르면 취소하기 전까지 보기 전용으로 열린다.
//  - 「현황」은 편집 권한을 받은 사람(문서·폴더·부서로 받은 사람 모두)의 성명, 수정완료 여부, 최종 수정 시간을 보여 준다.

import { api, h, errorMessage } from './api.ts';
import type { DocMeta, EditorStatus } from './api.ts';

export const fmtDateTime = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleString('ko-KR', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';

/** 보기 권한이거나, 내가 수정완료를 눌렀으면 고칠 수 없다. */
export const readOnlyOf = (meta: DocMeta): boolean => meta.role === 'view' || !!meta.myDone;

/**
 * 수정완료 / 완료 취소. 편집 권한을 받은 사람에게만 단추를 만든다.
 * onChange 는 바뀐 문서 정보를 받는다 (편집 화면은 새 권한으로 다시 연다).
 */
export function doneButton(meta: DocMeta, onChange: (m: DocMeta) => void, opts: { small?: boolean } = {}): HTMLButtonElement | null {
  if (!meta.canComplete) return null;
  const done = !!meta.myDone;
  const btn = h(
    'button',
    {
      class: `btn${opts.small === false ? '' : ' small'}${done ? '' : ' done-btn'}`,
      type: 'button',
      title: done ? `${fmtDateTime(meta.myDone)}에 수정완료했습니다. 취소하면 다시 고칠 수 있습니다.` : '내 몫의 편집을 마쳤다고 알립니다. 취소하기 전까지는 고칠 수 없습니다.',
    },
    done ? '수정완료 취소' : '수정완료',
  );
  btn.addEventListener('click', async () => {
    if (!done && !confirm(`"${meta.title}" 수정을 마쳤나요?\n수정완료를 누르면 「수정완료 취소」를 누르기 전까지는 고칠 수 없습니다.`)) return;
    btn.disabled = true;
    try {
      const m = await api.setDone(meta.id, !done);
      Object.assign(meta, m);
      onChange(m);
    } catch (e) {
      alert(errorMessage(e));
      btn.disabled = false;
    }
  });
  return btn;
}

export function statusButton(meta: DocMeta): HTMLButtonElement {
  return h('button', { class: 'btn small', type: 'button', onclick: () => openStatusDialog(meta) }, '현황');
}

/** 현황 창 */
export function openStatusDialog(meta: DocMeta): void {
  const dialog = h('dialog', { class: 'share status-dialog', 'aria-labelledby': 'status-title' });
  const summary = h('p', { class: 'hint' }, '불러오는 중…');
  const body = h('tbody');
  const ownerLine = h('p', { class: 'hint' });
  const msg = h('p', { class: 'status', role: 'status' });

  const row = (e: EditorStatus): HTMLTableRowElement =>
    h(
      'tr',
      { class: e.done ? 'is-done' : '' },
      h('td', {}, h('b', {}, e.name), e.title ? ` ${e.title}` : '', h('div', { class: 'sub' }, [e.username, e.dept].filter(Boolean).join(' · '))),
      h(
        'td',
        { class: 'c' },
        e.done ? h('span', { class: 'pill ok', title: `${fmtDateTime(e.done)}에 완료` }, '수정완료') : h('span', { class: 'pill' }, '미완료'),
        e.done ? h('div', { class: 'sub' }, fmtDateTime(e.done)) : null,
      ),
      h('td', { class: 'c' }, e.lastEdit ? fmtDateTime(e.lastEdit) : h('span', { class: 'sub' }, '고친 적 없음')),
    );

  async function load(): Promise<void> {
    msg.textContent = '';
    try {
      const s = await api.docStatus(meta.id);
      const done = s.editors.filter((e) => e.done).length;
      summary.textContent = s.editors.length
        ? `편집 권한을 받은 사람 ${s.editors.length}명 중 ${done}명 수정완료${done === s.editors.length ? ' — 모두 마쳤습니다.' : ''}`
        : '편집 권한을 받은 사람이 없습니다. 「공유」에서 편집 권한을 주세요.';
      ownerLine.textContent = s.owner ? `올린 사람: ${s.owner.name} (${s.owner.username}) · 최종 수정 ${fmtDateTime(s.owner.lastEdit)}` : '';
      body.replaceChildren(...s.editors.map(row));
      if (!s.editors.length) body.append(h('tr', {}, h('td', { colspan: '3', class: 'empty' }, '편집 권한을 받은 사람이 없습니다.')));
    } catch (e) {
      msg.textContent = errorMessage(e);
    }
  }

  dialog.append(
    h('h2', { id: 'status-title' }, `"${meta.title}" 현황`),
    summary,
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        { class: 'users status-table' },
        h('thead', {}, h('tr', {}, h('th', {}, '성명'), h('th', { class: 'c' }, '수정완료'), h('th', { class: 'c' }, '최종 수정 시간'))),
        body,
      ),
    ),
    ownerLine,
    h('p', { class: 'hint' }, '문서·폴더·부서로 편집 권한을 받은 사람이 모두 나옵니다. 최종 수정 시간은 그 사람이 마지막으로 내용을 고친 시각입니다.'),
    msg,
    h(
      'div',
      { class: 'actions' },
      h('button', { class: 'btn', type: 'button', onclick: () => void load() }, '새로 고침'),
      h('form', { method: 'dialog' }, h('button', { class: 'btn', value: 'close' }, '닫기')),
    ),
  );
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  void load();
}

// 두 편집 화면(HWPX·XLSX)이 함께 쓰는 부분: 실시간 연결, 제목, 공유, 접속·저장 상태

import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { api, h, errorMessage } from './api.ts';
import type { DocMeta } from './api.ts';
import { openShareDialog } from './share.ts';
import { statusButton, doneButton } from './status.ts';

const fmtClock = (iso: string): string =>
  new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export interface Collab {
  ydoc: Y.Doc;
  provider: HocuspocusProvider;
  /** 처음 동기화 결과 */
  ready: Promise<'synced' | 'denied' | 'timeout'>;
  /** 권한을 잃었을 때 */
  onDenied(fn: () => void): void;
}

/** 실시간 연결. 로그인 쿠키로 서버가 권한을 확인한다. */
export function connectCollab(id: string): Collab {
  const ydoc = new Y.Doc();
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const provider = new HocuspocusProvider({ url: `${proto}://${location.host}/collab`, name: id, document: ydoc, token: 'cookie' });
  const denied = new Set<() => void>();
  let wasDenied = false;
  const deny = (): void => {
    if (wasDenied) return;
    wasDenied = true;
    for (const fn of denied) fn();
  };
  provider.on('authenticationFailed', deny);
  provider.on('close', ({ event }: { event: { reason?: string } }) => {
    if (event?.reason === 'Forbidden') deny();
    // 편집↔보기 권한이 바뀌면 새 권한으로 다시 연다.
    if (event?.reason === 'RoleChanged') location.reload();
  });
  const ready = new Promise<'synced' | 'denied' | 'timeout'>((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), 15000);
    provider.on('synced', () => {
      clearTimeout(timer);
      resolve('synced');
    });
    denied.add(() => {
      clearTimeout(timer);
      resolve('denied');
    });
  });
  return { ydoc, provider, ready, onDenied: (fn) => denied.add(fn) };
}

/** 권한을 잃으면 화면을 막는다. */
export function denyOverlay(root: HTMLElement): void {
  root.append(
    h(
      'div',
      { class: 'blocker', role: 'alertdialog', 'aria-label': '편집 권한 없음' },
      h('div', { class: 'card' }, h('p', {}, '이 문서를 편집할 권한이 없습니다.'), h('a', { class: 'btn primary', href: '#/' }, '문서 목록으로')),
    ),
  );
}

export function flasher(): { el: HTMLElement; flash(text: string): void } {
  const el = h('div', { class: 'flash', role: 'status' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    el,
    flash(text) {
      el.textContent = text;
      el.classList.add('show');
      clearTimeout(timer);
      timer = setTimeout(() => el.classList.remove('show'), 2500);
    },
  };
}

/** 제목 입력란 (올린 사람만 바꿀 수 있다) */
export function titleField(meta: DocMeta, flash: (t: string) => void, suffix: string): HTMLInputElement {
  const input = h('input', { class: 'title', value: meta.title, 'aria-label': '문서 제목', readonly: meta.role !== 'owner' });
  input.addEventListener('change', async () => {
    try {
      const m = await api.rename(meta.id, input.value);
      meta.title = m.title;
      document.title = `${m.title} — ${suffix}`;
    } catch (e) {
      flash(errorMessage(e));
      input.value = meta.title;
    }
  });
  return input;
}

export function shareButton(meta: DocMeta): HTMLButtonElement {
  return h(
    'button',
    { class: 'btn small', type: 'button', onclick: () => openShareDialog(meta, (m) => Object.assign(meta, m)) },
    meta.role === 'owner' ? '공유' : '권한',
  );
}

/** 보기 권한일 때 도구 모음에 붙이는 표시 */
export function readOnlyBadge(meta: DocMeta): HTMLElement | null {
  if (meta.myDone) return h('span', { class: 'ro', title: '수정완료를 눌렀습니다. 「수정완료 취소」를 누르면 다시 고칠 수 있습니다.' }, '수정완료 · 보기 전용');
  return meta.role === 'view' ? h('span', { class: 'ro', title: '보기 권한으로 열었습니다. 고칠 수 없습니다.' }, '보기 전용') : null;
}

/** 편집 화면 도구 모음 오른쪽: 현황, (편집 권한을 받은 사람이면) 수정완료 / 완료 취소 */
export function progressButtons(meta: DocMeta): HTMLElement[] {
  // 수정완료를 바꾸면 서버가 새 권한(보기 전용/편집)으로 다시 열게 한다. 연결이 늦게 닫혀도 바로 다시 연다.
  const done = doneButton(meta, () => location.reload());
  return [statusButton(meta), ...(done ? [done] : [])];
}

export interface PeerView {
  me: boolean;
  user: { name: string; color: string };
}

/** 동그라미에 넣을 글자: 세 글자 한글 이름은 이름(뒤 두 글자), 그 밖에는 앞 두 글자 */
export function initials(name: string): string {
  return /^[가-힣]{3}$/.test(name) ? name.slice(1) : name.slice(0, 2);
}

export function peerAvatars(el: HTMLElement, peers: PeerView[]): void {
  el.replaceChildren(
    ...peers.map((p) =>
      h(
        'span',
        { class: 'peer', style: `--c:${p.user.color}`, title: p.me ? `${p.user.name} (나)` : p.user.name },
        initials(p.user.name || '익명'),
      ),
    ),
  );
}

/** 접속 상태와 저장 상태 표시. 정리 함수를 돌려준다. */
export function statusWidgets(id: string, provider: HocuspocusProvider): { conn: HTMLElement; save: HTMLElement; stop(): void } {
  const conn = h('span', { class: 'conn' }, '연결됨');
  const save = h('span', { class: 'save' }, '');
  provider.on('status', ({ status }: { status: string }) => {
    const ok = status === 'connected';
    conn.textContent = ok ? '연결됨' : '연결 끊김 — 다시 연결하는 중';
    conn.classList.toggle('bad', !ok);
  });
  const poll = async (): Promise<void> => {
    try {
      const m = await api.get(id);
      if (!m.save) save.textContent = '';
      else if (m.save.ok) save.textContent = `저장됨 ${fmtClock(m.save.at)}`;
      else save.textContent = m.save.error ? '저장 실패' : `저장됨 (검사 불일치 ${m.save.diffs}건)`;
      save.classList.toggle('bad', Boolean(m.save && !m.save.ok));
    } catch {
      /* 다음에 다시 */
    }
  };
  const timer = setInterval(() => void poll(), 4000);
  void poll();
  return { conn, save, stop: () => clearInterval(timer) };
}

export interface FormField {
  name: string;
  label: string;
  value: string;
  type?: 'number' | 'text' | 'select' | 'checkbox' | 'textarea';
  min?: number;
  max?: number;
  step?: number;
  hint?: string;
  /** type 'select' 의 고를 거리: [값, 보이는 이름] */
  options?: [string, string][];
}

/** 작은 입력 창. 확인하면 입력값을, 닫으면 null 을 돌려준다. */
export function formDialog(title: string, fields: FormField[], submit = '확인'): Promise<Record<string, string> | null> {
  return new Promise((resolve) => {
    const dialog = h('dialog', { class: `share form-dialog${fields.length > 6 ? ' wide' : ''}`, 'aria-label': title });
    const inputs = fields.map((f): HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement => {
      if (f.type === 'textarea') {
        const ta = h('textarea', { name: f.name, id: `fd-${f.name}`, rows: '3' });
        ta.value = f.value;
        return ta;
      }
      if (f.type === 'select') {
        const sel = h('select', { name: f.name, id: `fd-${f.name}` });
        for (const [v, label] of f.options ?? []) sel.append(h('option', { value: v }, label));
        sel.value = f.value;
        return sel;
      }
      if (f.type === 'checkbox') return h('input', { name: f.name, id: `fd-${f.name}`, type: 'checkbox', checked: f.value === '1' });
      return h('input', {
        name: f.name,
        id: `fd-${f.name}`,
        type: f.type ?? 'text',
        value: f.value,
        min: f.min !== undefined ? String(f.min) : null,
        max: f.max !== undefined ? String(f.max) : null,
        step: f.step !== undefined ? String(f.step) : null,
      });
    });
    let result: Record<string, string> | null = null;
    const form = h(
      'form',
      { method: 'dialog' },
      h('h2', {}, title),
      ...fields.map((f, i) =>
        f.type === 'checkbox'
          ? h('div', { class: 'field check' }, h('label', {}, inputs[i]!, ' ', f.label), f.hint ? h('p', { class: 'hint' }, f.hint) : null)
          : h('div', { class: 'field' }, h('label', { for: `fd-${f.name}` }, f.label), inputs[i]!, f.hint ? h('p', { class: 'hint' }, f.hint) : null),
      ),
      h('div', { class: 'actions' }, h('button', { class: 'btn', value: 'cancel', type: 'button', onclick: () => dialog.close() }, '취소'), h('button', { class: 'btn primary', value: 'ok' }, submit)),
    );
    form.addEventListener('submit', () => {
      result = Object.fromEntries(inputs.map((el) => [el.name, el instanceof HTMLInputElement && el.type === 'checkbox' ? (el.checked ? '1' : '') : el.value]));
    });
    dialog.append(form);
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    });
    document.body.append(dialog);
    dialog.showModal();
    const first = inputs[0];
    if ((first instanceof HTMLInputElement && first.type !== 'checkbox') || first instanceof HTMLTextAreaElement) first.select();
    else first?.focus();
  });
}

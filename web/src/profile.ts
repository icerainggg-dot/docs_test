// 내 정보 창: 본인이 직위와 암호를 바꾼다. (아이디·성명·부서는 관리자가 바꾼다)

import { api, h, errorMessage } from './api.ts';
import { session } from './session.ts';

export function openProfileDialog(onChange?: () => void): void {
  const me = session.user;
  if (!me) return;
  const dialog = h('dialog', { class: 'share form-dialog profile-dialog', 'aria-labelledby': 'profile-title' });

  // ── 직위 ──
  const title = h('input', { type: 'text', id: 'pf-title', value: me.title ?? '', maxlength: '40', placeholder: '예: 주무관' });
  const titleMsg = h('p', { class: 'field-msg', role: 'status' });
  const titleForm = h(
    'form',
    { class: 'pf-section' },
    h('div', { class: 'field' }, h('label', { for: 'pf-title' }, '직위'), h('div', { class: 'search-row' }, title, h('button', { class: 'btn primary small', type: 'submit' }, '저장'))),
    titleMsg,
  );
  titleForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { user } = await api.updateProfile(title.value);
      session.set({ ...me, ...user });
      titleMsg.textContent = '직위를 저장했습니다.';
      titleMsg.className = 'field-msg ok';
      onChange?.();
    } catch (err) {
      titleMsg.textContent = errorMessage(err);
      titleMsg.className = 'field-msg err';
    }
  });

  // ── 암호 ──
  const cur = h('input', { type: 'password', id: 'pf-cur', autocomplete: 'current-password', required: true });
  const next = h('input', { type: 'password', id: 'pf-next', autocomplete: 'new-password', required: true, minlength: '8' });
  const again = h('input', { type: 'password', id: 'pf-again', autocomplete: 'new-password', required: true, minlength: '8' });
  const pwMsg = h('p', { class: 'field-msg', role: 'status' });
  const sso = me.source === 'sso';
  const pwForm = h(
    'form',
    { class: 'pf-section' },
    h('h3', {}, '암호 바꾸기'),
    sso
      ? h('p', { class: 'hint' }, 'SSO 로 로그인하는 계정은 SSO(통합 로그인)에서 암호를 바꾸세요.')
      : [
          h('div', { class: 'field' }, h('label', { for: 'pf-cur' }, '지금 암호'), cur),
          h('div', { class: 'field' }, h('label', { for: 'pf-next' }, '새 암호 (8자 이상)'), next),
          h('div', { class: 'field' }, h('label', { for: 'pf-again' }, '새 암호 확인'), again),
          h('p', { class: 'hint' }, '바꾸면 다른 PC·브라우저의 로그인은 모두 끊깁니다.'),
          h('button', { class: 'btn primary small', type: 'submit' }, '암호 바꾸기'),
          pwMsg,
        ],
  );
  pwForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const bad = (t: string): void => {
      pwMsg.textContent = t;
      pwMsg.className = 'field-msg err';
    };
    if (next.value !== again.value) return bad('새 암호와 확인이 다릅니다.');
    try {
      await api.changePassword(cur.value, next.value);
      pwForm.reset();
      pwMsg.textContent = '암호를 바꿨습니다.';
      pwMsg.className = 'field-msg ok';
    } catch (err) {
      bad(errorMessage(err));
    }
  });

  dialog.append(
    h('h2', { id: 'profile-title' }, '내 정보'),
    h(
      'dl',
      { class: 'pf-info' },
      h('dt', {}, '아이디(사번)'),
      h('dd', {}, me.username),
      h('dt', {}, '성명'),
      h('dd', {}, me.name),
      h('dt', {}, '부서'),
      h('dd', {}, me.dept || '(없음)'),
    ),
    h('p', { class: 'hint' }, '아이디·성명·부서를 바꾸려면 관리자에게 요청하세요.'),
    titleForm,
    pwForm,
    h('form', { method: 'dialog', class: 'actions' }, h('button', { class: 'btn', value: 'close' }, '닫기')),
  );
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  title.focus();
}

// 로그인·가입 화면
// 가입: 아이디는 사번(숫자 8~10자리, 중복 불가), 부서는 관리자가 등록한 조직도에서 고른다.
// 관리자가 「가입 승인」을 켜 두면 가입은 신청이 되고, 승인된 뒤에 로그인할 수 있다.

import { api, h, errorMessage } from './api.ts';
import type { SignupInfo } from './api.ts';
import { session } from './session.ts';
import { deptTree } from './org-tree.ts';

const EMPLOYEE_NO = /^\d{8,10}$/;

export async function showLogin(root: HTMLElement): Promise<() => void> {
  document.title = '로그인 — 문서 동시편집';
  const { signup: canSignup } = await api.me();
  let mode: 'login' | 'signup' = 'login';
  let info: SignupInfo | null = null;

  const status = h('p', { class: 'status', role: 'status' });
  const username = h('input', { type: 'text', id: 'login-username', autocomplete: 'username', required: true, maxlength: '32', autocapitalize: 'off', placeholder: '사번', 'aria-describedby': 'login-username-msg' });
  const usernameMsg = h('p', { class: 'field-msg', id: 'login-username-msg', 'aria-live': 'polite' });
  const name = h('input', { type: 'text', id: 'login-name', autocomplete: 'name', maxlength: '40' });
  const jobTitle = h('input', { type: 'text', id: 'login-title', maxlength: '40', placeholder: '예: 주무관 (나중에 「내 정보」에서 바꿀 수 있습니다)' });
  const dept = h('select', { id: 'login-dept' });
  const deptMsg = h('p', { class: 'field-msg' });
  const password = h('input', { type: 'password', id: 'login-password', autocomplete: 'current-password', required: true, minlength: '8' });
  const nameRow = h('div', { class: 'field', hidden: true }, h('label', { for: 'login-name' }, '성명 (다른 사람에게 보입니다)'), name);
  const titleRow = h('div', { class: 'field', hidden: true }, h('label', { for: 'login-title' }, '직위 (선택)'), jobTitle);
  const deptRow = h('div', { class: 'field', hidden: true }, h('label', { for: 'login-dept' }, '부서'), dept, deptMsg);
  const approvalNote = h('p', { class: 'hint notice', hidden: true }, '가입 신청 후 관리자가 승인하면 로그인할 수 있습니다.');
  const submit = h('button', { class: 'btn primary', type: 'submit' }, '로그인');
  const title = h('h1', {}, '로그인');
  const toggle = h('button', { type: 'button', class: 'linklike', hidden: !canSignup }, '계정이 없으면 가입하기');

  const setMsg = (el: HTMLElement, text: string, kind: 'ok' | 'err' | '' = ''): void => {
    el.textContent = text;
    el.className = `field-msg${kind ? ` ${kind}` : ''}`;
  };

  // ── 아이디(사번) 확인: 형식은 바로, 중복은 잠시 멈춘 뒤 서버에 묻는다 ──
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  let checkSeq = 0;
  const checkUsername = (now = false): void => {
    clearTimeout(checkTimer);
    if (mode !== 'signup') return;
    const v = username.value.trim();
    if (!v) return setMsg(usernameMsg, '사번을 숫자 8~10자리로 입력하세요.');
    if (!EMPLOYEE_NO.test(v)) return setMsg(usernameMsg, v.length < 8 ? `숫자 8~10자리 (지금 ${v.length}자리)` : '사번은 숫자 8~10자리입니다.', v.length < 8 && !now ? '' : 'err');
    const seq = ++checkSeq;
    checkTimer = setTimeout(async () => {
      try {
        const r = await api.checkUsername(v);
        if (seq !== checkSeq || mode !== 'signup') return;
        setMsg(usernameMsg, r.ok ? '사용할 수 있는 아이디입니다.' : (r.error ?? '쓸 수 없는 아이디입니다.'), r.ok ? 'ok' : 'err');
      } catch {
        /* 확인하지 못하면 가입할 때 서버가 알려 준다 */
      }
    }, now ? 0 : 300);
  };
  username.addEventListener('input', () => {
    if (mode !== 'signup') return;
    // 숫자만 받는다 (붙여 넣은 빈칸·하이픈도 걸러 낸다).
    const digits = username.value.replace(/\D/g, '').slice(0, 10);
    if (digits !== username.value) username.value = digits;
    checkUsername();
  });
  username.addEventListener('blur', () => checkUsername(true));

  function fillDepts(): void {
    const depts = info?.depts ?? [];
    dept.replaceChildren(
      h('option', { value: '' }, depts.length ? '부서를 고르세요' : '(등록된 부서 없음)'),
      ...deptTree(depts).map(({ d, level }) => h('option', { value: d.id }, `${'　'.repeat(level)}${d.name}`)),
    );
    // 첫 계정(관리자)은 부서가 아직 없어도 된다.
    const first = info?.first ?? false;
    dept.required = !first;
    deptRow.hidden = first && !depts.length;
    submit.disabled = !first && !depts.length;
    if (!first && !depts.length) setMsg(deptMsg, '관리자가 아직 부서를 등록하지 않아 가입할 수 없습니다. 관리자에게 문의하세요.', 'err');
    else if (first) setMsg(deptMsg, '처음 가입하는 계정은 관리자가 됩니다.');
    else setMsg(deptMsg, '관리자가 등록한 부서 중에서 고릅니다. 내 부서가 없으면 관리자에게 문의하세요.');
    approvalNote.hidden = !info?.approval;
    submit.textContent = info?.approval ? '가입 신청' : '가입하고 시작';
  }

  const setMode = async (m: typeof mode): Promise<void> => {
    mode = m;
    const su = m === 'signup';
    title.textContent = su ? '가입하기' : '로그인';
    submit.textContent = su ? '가입하고 시작' : '로그인';
    submit.disabled = false;
    nameRow.hidden = !su;
    titleRow.hidden = !su;
    deptRow.hidden = !su;
    approvalNote.hidden = true;
    name.required = su;
    dept.required = su;
    username.inputMode = su ? 'numeric' : '';
    username.maxLength = su ? 10 : 32;
    username.placeholder = su ? '숫자 8~10자리' : '사번';
    password.autocomplete = su ? 'new-password' : 'current-password';
    toggle.textContent = su ? '이미 계정이 있으면 로그인' : '계정이 없으면 가입하기';
    status.textContent = '';
    setMsg(usernameMsg, '');
    if (!su) return;
    if (/\D/.test(username.value)) username.value = '';
    setMsg(usernameMsg, '아이디는 사번입니다. 숫자 8~10자리로 입력하세요.');
    try {
      info = await api.signupInfo();
      if (mode === 'signup') fillDepts();
    } catch (e) {
      status.textContent = errorMessage(e);
    }
  };
  toggle.addEventListener('click', () => void setMode(mode === 'login' ? 'signup' : 'login'));

  const form = h(
    'form',
    { class: 'card login-form' },
    title,
    h('div', { class: 'field' }, h('label', { for: 'login-username' }, '아이디 (사번)'), username, usernameMsg),
    nameRow,
    deptRow,
    titleRow,
    h('div', { class: 'field' }, h('label', { for: 'login-password' }, '암호 (8자 이상)'), password),
    approvalNote,
    submit,
    toggle,
    canSignup ? null : h('p', { class: 'hint' }, '계정은 관리자에게 요청하세요.'),
    status,
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    status.textContent = '';
    if (mode === 'signup' && !name.value.trim()) {
      status.textContent = '성명을 입력하세요.';
      name.focus();
      return;
    }
    if (mode === 'signup' && !EMPLOYEE_NO.test(username.value.trim())) {
      setMsg(usernameMsg, '사번은 숫자 8~10자리입니다.', 'err');
      username.focus();
      return;
    }
    submit.disabled = true;
    try {
      if (mode === 'signup') {
        const r = await api.signup(username.value, name.value, password.value, dept.value, jobTitle.value);
        if (r.pending || !r.user) {
          // 승인을 기다린다: 로그인 화면으로 돌아가 안내한다.
          const id = username.value;
          await setMode('login');
          username.value = id;
          password.value = '';
          status.textContent = r.message ?? '가입 신청을 받았습니다. 관리자가 승인하면 로그인할 수 있습니다.';
          return;
        }
        session.set(r.user);
      } else {
        session.set((await api.login(username.value, password.value)).user);
      }
      location.hash = '#/';
    } catch (err) {
      status.textContent = errorMessage(err);
    } finally {
      submit.disabled = mode === 'signup' && !!info && !info.first && !info.depts.length;
    }
  });

  const legal = h(
    'p',
    { class: 'legal' },
    '본 제품은 한글과컴퓨터의 한/글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다. ',
    h('a', { href: '/third-party-licenses.txt', target: '_blank', rel: 'noopener' }, '오픈소스 고지'),
  );
  root.append(h('main', { class: 'login' }, h('p', { class: 'brand' }, '문서 동시편집'), form, legal));
  username.focus();
  return () => clearTimeout(checkTimer);
}

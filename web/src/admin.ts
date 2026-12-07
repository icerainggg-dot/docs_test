// 관리자 화면: 가입 설정·가입 신청 승인, 조직도(부서) 고치기, 구성원 관리, 인사·SSO 조직 동기화

import { api, h, errorMessage } from './api.ts';
import type { AdminUser, Department } from './api.ts';
import { session } from './session.ts';
import { deptTree, deptPath } from './org-tree.ts';

/** 부서 고르기 칸 */
function deptSelect(depts: Department[], value: string | null, label: string, opts: { none?: string; exclude?: Set<string> } = {}): HTMLSelectElement {
  const sel = h(
    'select',
    { 'aria-label': label },
    h('option', { value: '' }, opts.none ?? '(부서 없음)'),
    ...deptTree(depts)
      .filter(({ d }) => !opts.exclude?.has(d.id))
      .map(({ d, level }) => h('option', { value: d.id }, `${'　'.repeat(level)}${d.name}`)),
  );
  sel.value = value ?? '';
  return sel;
}

/** 부서와 하위 부서 id */
function subtree(depts: Department[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const d of depts) {
      if (d.parentId && out.has(d.parentId) && !out.has(d.id)) {
        out.add(d.id);
        grew = true;
      }
    }
  }
  return out;
}

/** 조직도 편집에서 아직 저장하지 않은 새 부서 행 */
interface DraftDept {
  key: string;
  /** 상위 부서: 저장된 부서 id, 새 행의 key, 또는 최상위(null) */
  parentId: string | null;
  name: string;
  /** 화면에서의 순서 (하위 부서 행은 상위 부서 바로 아래에 보인다) */
  order: number;
}

const DRAFT = 'new:';
const isDraftKey = (k: string | null): k is string => !!k && k.startsWith(DRAFT);

export async function showAdmin(root: HTMLElement): Promise<() => void> {
  if (session.user?.role !== 'admin') {
    location.hash = '#/';
    return () => {};
  }
  document.title = '관리 — 문서 동시편집';
  const status = h('p', { class: 'status', role: 'status', 'aria-live': 'polite' });
  const orgList = h('ul', { class: 'org-list', 'aria-label': '조직도' });
  const userBody = h('tbody');
  const pendingBody = h('tbody');
  const pendingCount = h('span', { class: 'badge' });
  const filter = h('input', { type: 'search', placeholder: '이름·아이디로 거르기', 'aria-label': '구성원 거르기' });
  const deptFilterHost = h('span');
  let depts: Department[] = [];
  let users: AdminUser[] = [];
  let deptFilter = '';

  const run = async (fn: () => Promise<unknown>, done?: string): Promise<void> => {
    try {
      await fn();
      if (done) status.textContent = done;
    } catch (e) {
      status.textContent = errorMessage(e);
    }
    await refresh();
  };

  // ── 가입 설정 ──
  const approval = h('input', { type: 'checkbox', id: 'set-approval', role: 'switch' });
  const signupState = h('p', { class: 'hint' });
  approval.addEventListener('change', async () => {
    const want = approval.checked;
    approval.disabled = true;
    try {
      const s = await api.admin.updateSettings({ signupApproval: want });
      approval.checked = s.signupApproval;
      status.textContent = s.signupApproval
        ? '이제 가입 신청은 관리자가 승인해야 완료됩니다.'
        : '이제 승인 없이 바로 가입됩니다. 이미 들어온 신청은 아래 「가입 신청」에서 승인하거나 거절하세요.';
    } catch (e) {
      approval.checked = !want;
      status.textContent = errorMessage(e);
    } finally {
      approval.disabled = false;
    }
  });

  // ── 문서 보관 기간 ──
  const retention = h('input', { type: 'number', id: 'set-retention', min: '0', max: '3650', step: '1', class: 'days-in' });
  const retentionState = h('p', { class: 'hint' });
  const showRetention = (days: number): void => {
    retention.value = String(days);
    retentionState.textContent = days
      ? `지금: 「계속 저장」을 고르지 않은 문서는 마지막 수정 뒤 ${days}일이 지나면 자동으로 지워집니다(한 시간마다 확인, 누가 열어 둔 문서는 닫힌 뒤에). 고치면 기간이 다시 시작됩니다.`
      : '지금: 자동 삭제를 하지 않습니다. 0보다 큰 날 수를 넣으면 「계속 저장」을 고르지 않은 문서를 그 기간 뒤에 지웁니다.';
  };
  const retentionForm = h(
    'form',
    { class: 'retention' },
    h('label', { class: 'inline', for: 'set-retention' }, '마지막 수정 뒤'),
    retention,
    h('span', { class: 'inline' }, '일이 지나면 삭제 (0 = 자동 삭제 안 함)'),
    h('button', { class: 'btn small primary', type: 'submit' }, '저장'),
  );
  retentionForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const days = Number(retention.value);
    if (!Number.isInteger(days) || days < 0 || days > 3650) {
      status.textContent = '보관 기간은 0부터 3650일 사이의 정수로 입력하세요.';
      return;
    }
    if (days && !confirm(`「계속 저장」을 고르지 않은 문서 중 마지막 수정 뒤 ${days}일이 지난 문서는 바로 지워집니다. 지운 문서는 되살릴 수 없습니다. 저장할까요?`)) return;
    try {
      const s = await api.admin.updateSettings({ retentionDays: days });
      showRetention(s.retentionDays);
      status.textContent = s.retentionDays ? `보관 기간을 ${s.retentionDays}일로 정했습니다.` : '자동 삭제를 껐습니다.';
    } catch (err) {
      status.textContent = errorMessage(err);
    }
  });

  // ── 가입 신청 (승인 대기) ──
  function renderPending(): void {
    const list = users.filter((u) => u.pending).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    pendingCount.textContent = list.length ? `${list.length}건` : '';
    pendingCount.hidden = !list.length;
    approveAll.disabled = !list.length;
    pendingBody.replaceChildren(
      ...list.map((u) =>
        h(
          'tr',
          {},
          h('td', {}, h('b', {}, u.name), h('div', { class: 'sub' }, u.username)),
          h('td', {}, deptPath(depts, u.deptId) || h('span', { class: 'sub' }, '(부서 없음)')),
          h('td', { class: 'sub' }, new Date(u.createdAt).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })),
          h(
            'td',
            { class: 'r' },
            h('button', { class: 'btn small primary', type: 'button', onclick: () => void run(() => api.admin.approveUser(u.id), `${u.name}(${u.username})의 가입을 승인했습니다.`) }, '승인'),
            ' ',
            h('button', {
              class: 'btn small danger',
              type: 'button',
              onclick: () => {
                if (confirm(`${u.name}(${u.username})의 가입 신청을 거절할까요? 신청 내용은 지워지고, 같은 사번으로 다시 신청할 수 있습니다.`)) {
                  void run(() => api.admin.rejectUser(u.id), `${u.name}의 가입 신청을 거절했습니다.`);
                }
              },
            }, '거절'),
          ),
        ),
      ),
    );
    if (!list.length) pendingBody.append(h('tr', {}, h('td', { colspan: '4', class: 'empty' }, '승인을 기다리는 가입 신청이 없습니다.')));
  }
  const approveAll = h('button', {
    class: 'btn small',
    type: 'button',
    onclick: () => {
      const list = users.filter((u) => u.pending);
      if (!list.length || !confirm(`가입 신청 ${list.length}건을 모두 승인할까요?`)) return;
      void run(async () => {
        for (const u of list) await api.admin.approveUser(u.id);
      }, `가입 신청 ${list.length}건을 승인했습니다.`);
    },
  }, '모두 승인');

  // ── 조직도: 행에서 바로 입력하고, 행마다 「저장」 또는 「전체 저장」 ──
  /** 저장된 부서에서 고친 내용 (이름·상위 부서) */
  const edits = new Map<string, { name?: string; parentId?: string | null }>();
  let drafts: DraftDept[] = [];
  let draftSeq = 0;
  /** 다시 그린 뒤 입력 칸에 커서를 둘 행 */
  let focusKey: string | null = null;
  /** 저장에 실패한 행 */
  const failed = new Set<string>();

  const saveAllBtn = h('button', { class: 'btn small primary', type: 'button', onclick: () => void saveAll() }, '전체 저장');
  const cancelAllBtn = h('button', {
    class: 'btn small',
    type: 'button',
    onclick: () => {
      if (!changeCount() || !confirm('저장하지 않은 조직도 입력을 모두 취소할까요?')) return;
      edits.clear();
      drafts = [];
      failed.clear();
      renderOrg();
      status.textContent = '저장하지 않은 입력을 취소했습니다.';
    },
  }, '모두 취소');

  const isDirty = (d: Department): boolean => {
    const e = edits.get(d.id);
    if (!e) return false;
    return (e.name !== undefined && e.name.trim() !== d.name) || (e.parentId !== undefined && e.parentId !== d.parentId);
  };
  const changeCount = (): number => depts.filter(isDirty).length + drafts.filter((x) => x.name.trim()).length;

  function updateSaveAll(): void {
    const n = changeCount();
    saveAllBtn.textContent = n ? `전체 저장 (${n})` : '전체 저장';
    saveAllBtn.disabled = !n;
    cancelAllBtn.disabled = !n && !drafts.length;
  }

  function addDraft(parentId: string | null): void {
    const seq = ++draftSeq;
    const key = `${DRAFT}${seq}`;
    // 하위 부서는 상위 부서 바로 아래에, 최상위 부서는 맨 아래에 보인다.
    drafts.push({ key, parentId, name: '', order: parentId ? -1e6 + seq : 1e6 + seq });
    focusKey = key;
    renderOrg();
  }

  /** 새 행과 그 아래에 만든 새 행을 함께 지운다. */
  function dropDraft(key: string): void {
    const gone = new Set([key]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const x of drafts) if (x.parentId && gone.has(x.parentId) && !gone.has(x.key)) (gone.add(x.key), (grew = true));
    }
    drafts = drafts.filter((x) => !gone.has(x.key));
    for (const k of gone) failed.delete(k);
  }

  function cancelRow(key: string): void {
    if (isDraftKey(key)) dropDraft(key);
    else edits.delete(key);
    failed.delete(key);
    renderOrg();
  }

  let created = 0;
  /** 새 행을 저장하고 부서 id 를 돌려준다. 상위 부서도 새 행이면 그것부터 저장한다. */
  async function saveDraft(key: string): Promise<string> {
    const dr = drafts.find((x) => x.key === key);
    if (!dr) throw new Error('저장할 행을 찾을 수 없습니다.');
    const name = dr.name.trim();
    if (!name) throw new Error('부서 이름을 입력하세요.');
    let parent = dr.parentId;
    if (isDraftKey(parent)) {
      try {
        parent = await saveDraft(parent);
      } catch (e) {
        throw new Error(`상위 부서를 먼저 저장하지 못했습니다 — ${errorMessage(e)}`);
      }
    }
    const d = await api.admin.createDept(name, parent);
    created++;
    drafts = drafts.filter((x) => x.key !== key);
    for (const x of drafts) if (x.parentId === key) x.parentId = d.id;
    failed.delete(key);
    return d.id;
  }

  async function saveEdit(id: string): Promise<void> {
    const d = depts.find((x) => x.id === id);
    const e = edits.get(id);
    if (!d || !e) return;
    const patch: { name?: string; parentId?: string | null } = {};
    if (e.name !== undefined && e.name.trim() !== d.name) {
      if (!e.name.trim()) throw new Error('부서 이름을 입력하세요.');
      patch.name = e.name.trim();
    }
    if (e.parentId !== undefined && e.parentId !== d.parentId) patch.parentId = e.parentId;
    if (Object.keys(patch).length) await api.admin.updateDept(id, patch);
    edits.delete(id);
    failed.delete(id);
  }

  const rowName = (key: string): string =>
    (isDraftKey(key) ? drafts.find((x) => x.key === key)?.name.trim() : (edits.get(key)?.name?.trim() ?? depts.find((x) => x.id === key)?.name)) || '(이름 없음)';

  async function saveRow(key: string): Promise<void> {
    try {
      const name = rowName(key);
      if (isDraftKey(key)) focusKey = await saveDraft(key);
      else {
        await saveEdit(key);
        focusKey = key;
      }
      status.textContent = `"${name}" 부서를 저장했습니다.`;
    } catch (e) {
      failed.add(key);
      focusKey = key;
      status.textContent = `"${rowName(key)}" 저장 실패: ${errorMessage(e)}`;
    }
    await refresh();
  }

  async function saveAll(): Promise<void> {
    saveAllBtn.disabled = true;
    const errors: string[] = [];
    let changed = 0;
    created = 0;
    // 1) 이미 있는 부서의 이름·상위 부서
    for (const d of depts.filter(isDirty)) {
      try {
        await saveEdit(d.id);
        changed++;
      } catch (e) {
        failed.add(d.id);
        errors.push(`${rowName(d.id)}: ${errorMessage(e)}`);
      }
    }
    // 2) 새 부서: 위에서 아래로 (상위 부서가 먼저 저장된다)
    let skipped = 0;
    for (const { d } of deptTree(orgNodes())) {
      if (!isDraftKey(d.id) || !drafts.some((x) => x.key === d.id)) continue;
      if (!d.name.trim()) {
        skipped++;
        continue;
      }
      try {
        await saveDraft(d.id);
      } catch (e) {
        failed.add(d.id);
        errors.push(`${rowName(d.id)}: ${errorMessage(e)}`);
      }
    }
    const done = changed + created;
    status.textContent = [
      done ? `${done}건을 저장했습니다.` : '',
      errors.length ? `저장하지 못한 ${errors.length}건 — ${errors.join(' / ')}` : '',
      skipped ? `이름이 비어 있는 새 행 ${skipped}개는 저장하지 않았습니다.` : '',
    ].filter(Boolean).join(' ') || '저장할 변경이 없습니다.';
    focusKey = null;
    await refresh();
  }

  /** 저장된 부서와 새 행을 함께 트리로 그릴 수 있게 모은다. */
  function orgNodes(): Department[] {
    const ids = new Set(depts.map((d) => d.id));
    return [
      ...depts,
      // 상위 부서가 사라진 새 행은 최상위로
      ...drafts.map((x) => ({ id: x.key, name: x.name, parentId: x.parentId && (ids.has(x.parentId) || isDraftKey(x.parentId)) ? x.parentId : null, order: x.order })),
    ];
  }

  function renderOrg(): void {
    const count = (id: string): number => users.filter((u) => u.deptId === id && !u.pending).length;
    orgList.replaceChildren(...deptTree(orgNodes()).map(({ d, level }) => orgRow(d, level, count)));
    if (!depts.length && !drafts.length) orgList.append(h('li', { class: 'empty' }, '아직 부서가 없습니다. 「+ 최상위 부서」로 시작하세요.'));
    updateSaveAll();
    if (focusKey) {
      const input = orgList.querySelector<HTMLInputElement>(`input[data-key="${CSS.escape(focusKey)}"]`);
      input?.focus();
      input?.scrollIntoView({ block: 'nearest' });
      focusKey = null;
    }
  }

  function orgRow(node: Department, level: number, count: (id: string) => number): HTMLLIElement {
    const key = node.id;
    const draft = isDraftKey(key);
    const saved = draft ? null : depts.find((x) => x.id === key)!;
    const parentName = node.parentId ? (orgNodes().find((x) => x.id === node.parentId)?.name.trim() || '새 부서') : '';
    const nameIn = h('input', {
      class: 'dname-in',
      'data-key': key,
      value: draft ? node.name : (edits.get(key)?.name ?? node.name),
      maxlength: '60',
      placeholder: draft ? (parentName ? `"${parentName}" 아래 새 부서 이름` : '새 최상위 부서 이름') : '부서 이름',
      'aria-label': draft ? (parentName ? `${parentName} 아래 새 부서 이름` : '새 최상위 부서 이름') : `${node.name} 부서 이름`,
      autocomplete: 'off',
    });
    const saveBtn = h('button', { class: 'btn small primary', type: 'button', onclick: () => void saveRow(key) }, '저장');
    const cancelBtn = h('button', { class: 'btn small', type: 'button', onclick: () => cancelRow(key) }, '취소');
    const li = h('li', { class: 'org-row', style: `--lv:${level}` });

    const sync = (): void => {
      const dirty = draft ? true : isDirty(saved!);
      li.classList.toggle('dirty', !draft && dirty);
      saveBtn.disabled = draft ? !nameIn.value.trim() : !dirty;
      cancelBtn.hidden = !draft && !dirty;
      updateSaveAll();
    };

    nameIn.addEventListener('input', () => {
      if (draft) {
        const dr = drafts.find((x) => x.key === key);
        if (dr) dr.name = nameIn.value;
      } else {
        edits.set(key, { ...edits.get(key), name: nameIn.value });
      }
      failed.delete(key);
      li.classList.remove('failed');
      sync();
    });
    nameIn.addEventListener('keydown', (e) => {
      if (e.isComposing) return; // 한글 조합 중의 Enter 는 글자 확정
      if (e.key === 'Enter') {
        e.preventDefault();
        if (draft ? nameIn.value.trim() : isDirty(saved!)) void saveRow(key);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cancelRow(key);
      }
    });

    let move: HTMLSelectElement | null = null;
    if (saved) {
      move = deptSelect(depts, edits.get(key)?.parentId !== undefined ? edits.get(key)!.parentId! : saved.parentId, `${saved.name} 상위 부서`, {
        none: '(최상위)',
        exclude: subtree(depts, saved.id),
      });
      move.addEventListener('change', () => {
        edits.set(key, { ...edits.get(key), parentId: move!.value || null });
        sync();
      });
    }

    li.className = `org-row${draft ? ' draft' : ''}${failed.has(key) ? ' failed' : ''}`;
    li.append(
      h(
        'span',
        { class: 'dname' },
        level ? h('span', { class: 'branch', 'aria-hidden': 'true' }, '└') : null,
        nameIn,
        saved ? h('span', { class: 'dcount' }, `${count(saved.id)}명`) : h('span', { class: 'dcount new' }, '새 부서'),
        saved?.externalId ? h('span', { class: 'ext' }, saved.externalId) : null,
      ),
      h(
        'span',
        { class: 'dactions' },
        h('button', { class: 'btn small', type: 'button', onclick: () => addDraft(key) }, '+ 하위 부서'),
        move ? h('label', { class: 'inline' }, '상위 ', move) : null,
        saveBtn,
        cancelBtn,
        saved
          ? h('button', {
              class: 'btn small danger',
              type: 'button',
              onclick: () => {
                if (confirm(`"${saved.name}" 부서를 지울까요? 이 부서에 준 문서·폴더 권한도 없어집니다.`)) void run(() => api.admin.removeDept(saved.id), '부서를 지웠습니다.');
              },
            }, '지우기')
          : null,
      ),
    );
    sync();
    return li;
  }

  // 저장하지 않은 조직도 입력이 있으면 창을 닫기 전에 묻는다.
  const beforeUnload = (e: BeforeUnloadEvent): void => {
    if (changeCount()) e.preventDefault();
  };
  window.addEventListener('beforeunload', beforeUnload);

  // ── 구성원 ──
  function renderUsers(): void {
    const me = session.user!;
    const q = filter.value.trim().toLowerCase();
    const inDept = deptFilter ? subtree(depts, deptFilter) : null;
    const shown = users
      .filter((u) => !u.pending)
      .filter((u) => !q || u.username.includes(q) || u.name.toLowerCase().includes(q))
      .filter((u) => !inDept || (u.deptId && inDept.has(u.deptId)))
      .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, 'ko'));
    userBody.replaceChildren(
      ...shown.map((u) => {
        const dept = deptSelect(depts, u.deptId, `${u.name} 부서`);
        dept.addEventListener('change', () => void run(() => api.admin.updateUser(u.id, { deptId: dept.value || null }), `${u.name}의 부서를 바꿨습니다.`));
        const title = h('input', { value: u.title, 'aria-label': `${u.name} 직위`, maxlength: '40', class: 'title-in' });
        title.addEventListener('change', () => void run(() => api.admin.updateUser(u.id, { title: title.value }), '직위를 바꿨습니다.'));
        const admin = h('input', { type: 'checkbox', 'aria-label': `${u.name} 관리자`, checked: u.role === 'admin', disabled: u.id === me.id });
        admin.addEventListener('change', () => void run(() => api.admin.updateUser(u.id, { role: admin.checked ? 'admin' : 'user' }), '관리자 지정을 바꿨습니다.'));
        const active = h('input', { type: 'checkbox', 'aria-label': `${u.name} 사용`, checked: u.active, disabled: u.id === me.id });
        active.addEventListener('change', () =>
          void run(() => api.admin.updateUser(u.id, { active: active.checked }), active.checked ? `${u.name} 계정을 다시 쓰게 했습니다.` : `${u.name} 계정을 사용 중지했습니다.`),
        );
        return h(
          'tr',
          { class: u.active ? '' : 'inactive' },
          h('td', {}, h('b', {}, u.name), h('div', { class: 'sub' }, u.username, u.source === 'sso' ? ' · SSO' : '')),
          h('td', {}, dept),
          h('td', {}, title),
          h('td', { class: 'c' }, admin),
          h('td', { class: 'c' }, active),
          h(
            'td',
            {},
            u.source === 'local'
              ? h('button', {
                  class: 'btn small',
                  type: 'button',
                  onclick: () => {
                    const pw = prompt(`${u.name}의 새 암호 (8자 이상). 바꾸면 그 사람의 로그인이 모두 끊깁니다.`);
                    if (pw) void run(() => api.admin.updateUser(u.id, { password: pw }), '암호를 바꿨습니다. 새 암호를 본인에게 알려 주세요.');
                  },
                }, '암호 초기화')
              : h('span', { class: 'sub' }, 'SSO 로그인'),
          ),
        );
      }),
    );
    if (!shown.length) userBody.append(h('tr', {}, h('td', { colspan: '6', class: 'empty' }, '해당하는 구성원이 없습니다.')));
  }

  // 구성원 추가
  const nu = {
    username: h('input', {
      'aria-label': '아이디 (사번)',
      placeholder: '사번 (숫자 8~10자리)',
      inputmode: 'numeric',
      pattern: '\\d{8,10}',
      maxlength: '10',
      title: '사번을 숫자 8~10자리로 입력하세요.',
      autocapitalize: 'off',
      required: true,
    }),
    name: h('input', { 'aria-label': '이름', placeholder: '이름', required: true }),
    password: h('input', { 'aria-label': '임시 암호', placeholder: '임시 암호 (8자 이상)', type: 'text', required: true, minlength: '8' }),
    title: h('input', { 'aria-label': '직위', placeholder: '직위' }),
    deptHost: h('span'),
    admin: h('input', { type: 'checkbox', 'aria-label': '관리자로' }),
  };
  const addForm = h(
    'form',
    { class: 'add-user' },
    nu.username,
    nu.name,
    nu.password,
    nu.deptHost,
    nu.title,
    h('label', { class: 'inline' }, nu.admin, ' 관리자'),
    h('button', { class: 'btn primary small', type: 'submit' }, '구성원 추가'),
  );
  addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const dept = nu.deptHost.querySelector('select');
    void run(
      () =>
        api.admin.createUser({
          username: nu.username.value,
          name: nu.name.value,
          password: nu.password.value,
          title: nu.title.value,
          deptId: dept?.value || null,
          role: nu.admin.checked ? 'admin' : 'user',
        }),
      `${nu.name.value} 계정을 만들었습니다. 아이디와 임시 암호를 본인에게 알려 주세요.`,
    ).then(() => addForm.reset());
  });

  // 조직 동기화
  const syncText = h('textarea', {
    rows: '6',
    'aria-label': '동기화할 조직 정보 (JSON)',
    placeholder:
      '{\n  "departments": [{ "externalId": "D100", "name": "기획조정실" }, { "externalId": "D110", "name": "정보화담당관", "parentExternalId": "D100" }],\n  "users": [{ "externalId": "E1001", "username": "hong", "name": "홍길동", "deptExternalId": "D110", "title": "주무관" }],\n  "deactivateMissing": false\n}',
  });
  const syncOut = h('pre', { class: 'sync-out' });
  const syncBtn = h('button', {
    class: 'btn small',
    type: 'button',
    onclick: async () => {
      let payload: unknown;
      try {
        payload = JSON.parse(syncText.value);
      } catch {
        syncOut.textContent = 'JSON 형식이 맞지 않습니다.';
        return;
      }
      try {
        syncOut.textContent = JSON.stringify(await api.admin.sync(payload), null, 2);
      } catch (e) {
        syncOut.textContent = errorMessage(e);
      }
      await refresh();
    },
  }, '동기화 실행');

  filter.addEventListener('input', renderUsers);

  nu.username.addEventListener('input', () => {
    const digits = nu.username.value.replace(/\D/g, '').slice(0, 10);
    if (digits !== nu.username.value) nu.username.value = digits;
  });

  async function refresh(): Promise<void> {
    try {
      const [o, u, s] = await Promise.all([api.admin.org(), api.admin.users(), api.admin.settings()]);
      [depts, users] = [o, u];
      approval.checked = s.signupApproval;
      if (document.activeElement !== retention) showRetention(s.retentionDays);
      signupState.textContent = s.signupOpen
        ? '켜면 스스로 가입한 사람은 아래 「가입 신청」에서 승인해야 로그인할 수 있습니다. 끄면 가입하자마자 쓸 수 있습니다.'
        : '지금은 서버 설정(SIGNUP=closed)으로 스스로 가입할 수 없어, 관리자가 「구성원」에서 계정을 만듭니다. 가입을 열면 이 설정이 적용됩니다.';
    } catch (e) {
      status.textContent = errorMessage(e);
    }
    // 서버에서 없어진 부서의 입력은 버린다.
    for (const id of edits.keys()) if (!depts.some((d) => d.id === id)) edits.delete(id);
    const df = deptSelect(depts, deptFilter || null, '부서로 거르기', { none: '모든 부서' });
    df.addEventListener('change', () => {
      deptFilter = df.value;
      renderUsers();
    });
    deptFilterHost.replaceChildren(df);
    const keep = nu.deptHost.querySelector('select')?.value ?? '';
    nu.deptHost.replaceChildren(deptSelect(depts, keep || null, '새 구성원 부서'));
    renderPending();
    renderOrg();
    renderUsers();
  }

  root.append(
    h(
      'main',
      { class: 'home admin' },
      h('header', { class: 'home-head' }, h('h1', {}, '관리'), h('a', { class: 'btn small', href: '#/' }, '← 문서로')),
      status,
      h(
        'section',
        { class: 'card' },
        h('h2', {}, '가입 설정'),
        h('label', { class: 'switch', for: 'set-approval' }, approval, h('span', {}, '회원가입 시 관리자 승인 후 가입 완료')),
        signupState,
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, '문서 보관 기간'),
        h('p', { class: 'hint' }, '문서를 만들거나 올릴 때 「계속 저장」을 고르지 않은 문서(임시 문서)를 자동으로 지우는 기간입니다. 이 기능 전에 만든 문서는 계속 저장으로 봅니다.'),
        retentionForm,
        retentionState,
      ),
      h(
        'section',
        { class: 'card' },
        h('div', { class: 'sec-head' }, h('h2', {}, '가입 신청 ', pendingCount), approveAll),
        h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'users pending' },
            h('thead', {}, h('tr', {}, ...['이름 · 사번', '부서', '신청 일시', ''].map((t) => h('th', {}, t)))),
            pendingBody,
          ),
        ),
      ),
      h(
        'section',
        { class: 'card' },
        h(
          'div',
          { class: 'sec-head' },
          h('h2', {}, '조직도'),
          h('span', { class: 'filters' }, h('button', { class: 'btn small', type: 'button', onclick: () => addDraft(null) }, '+ 최상위 부서'), cancelAllBtn, saveAllBtn),
        ),
        h(
          'p',
          { class: 'hint' },
          '부서 이름은 칸에서 바로 고칩니다. 「+ 하위 부서」를 누르면 바로 아래에 새 행이 생기니 이름을 입력하고 그 행의 「저장」(또는 Enter)을 누르세요. 여러 행을 입력한 뒤 「전체 저장」으로 한꺼번에 저장할 수도 있습니다. Esc 는 그 행의 입력을 취소합니다.',
        ),
        h('p', { class: 'hint' }, '부서에 준 문서·폴더 권한은 그 부서와 하위 부서 사람 모두에게 갑니다. 부서를 옮기면 권한도 따라 바뀝니다.'),
        orgList,
      ),
      h(
        'section',
        { class: 'card' },
        h('div', { class: 'sec-head' }, h('h2', {}, '구성원'), h('span', { class: 'filters' }, filter, deptFilterHost)),
        addForm,
        h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'users' },
            h('thead', {}, h('tr', {}, ...['이름', '부서', '직위', '관리자', '사용', ''].map((t) => h('th', {}, t)))),
            userBody,
          ),
        ),
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, '조직 동기화 (인사·SSO 시스템)'),
        h(
          'p',
          { class: 'hint' },
          '외부 시스템의 부서 코드·사번(externalId)으로 조직도와 구성원을 맞춥니다. 같은 내용을 관리용 API(POST /api/admin/sync)로 보낼 수도 있습니다. 이렇게 들어온 계정은 SSO로 로그인합니다.',
        ),
        syncText,
        syncBtn,
        syncOut,
      ),
    ),
  );
  await refresh();
  return () => window.removeEventListener('beforeunload', beforeUnload);
}

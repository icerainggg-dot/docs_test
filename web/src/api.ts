// 서버 API 와 화면 도우미

export type DocKind = 'hwpx' | 'xlsx';

export interface Person {
  id: string;
  username: string;
  name: string;
  title?: string;
  /** 부서 경로 (예: 기획조정실 > 정보화담당관) */
  dept?: string;
}

/** 로그인한 사람 */
export interface Me extends Person {
  role: 'admin' | 'user';
  deptId: string | null;
  /** 이 서버 계정 / SSO 계정 (SSO 는 여기서 암호를 바꾸지 않는다) */
  source?: 'local' | 'sso';
}

export type GrantRole = 'edit' | 'view';
export type Role = 'owner' | GrantRole;

/** 사람이나 부서에 준 권한 */
export interface Grant {
  type: 'user' | 'dept';
  id: string;
  role: GrantRole;
}

export interface GrantView extends Grant {
  name: string;
  /** 아이디 또는 부서 경로 */
  sub: string;
  active?: boolean;
}

export interface Department {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
  externalId?: string;
}

export interface AdminUser {
  id: string;
  username: string;
  name: string;
  title: string;
  deptId: string | null;
  role: 'admin' | 'user';
  active: boolean;
  source: 'local' | 'sso';
  externalId: string | null;
  /** 가입 신청 뒤 승인을 기다리는 중 */
  pending: boolean;
  createdAt: string;
}

/** 가입 화면에 필요한 정보 */
export interface SignupInfo {
  open: boolean;
  /** 가입하면 관리자 승인을 기다린다 */
  approval: boolean;
  /** 아직 계정이 없음 (첫 가입자가 관리자) */
  first: boolean;
  depts: Pick<Department, 'id' | 'name' | 'parentId' | 'order'>[];
}

export interface AdminSettings {
  signupApproval: boolean;
  /** 계속 저장하지 않는 문서를 마지막 수정 뒤 며칠 보관하는지 (0 = 자동 삭제 안 함) */
  retentionDays: number;
  /** 스스로 가입할 수 있는지 (서버 환경변수 SIGNUP) */
  signupOpen: boolean;
}

/** 서버의 문서 정보 */
export interface DocMeta {
  id: string;
  kind: DocKind;
  title: string;
  filename: string;
  owner: string;
  folderId: string | null;
  createdAt: string;
  updatedAt: string;
  save: { at: string; ok: boolean; diffs: number; error?: string; webdav: string | null } | null;
  /** 나의 권한: 올린 사람 / 편집 / 보기 */
  role: Role;
  ownerUser: Person | null;
  shares: GrantView[];
  folder: { id: string; name: string } | null;
  /** 폴더 경로 (맨 위부터) */
  path: { id: string; name: string }[];
  /** 내가 「수정완료」를 누른 시각 (편집 권한을 받은 사람만) */
  myDone: string | null;
  /** 「수정완료」를 누를 수 있는지 (편집 권한을 받은 사람) */
  canComplete: boolean;
  /** 계속 저장. 아니면 관리자가 정한 보관 기간이 지나면 자동으로 지워진다 */
  keep: boolean;
  /** 자동으로 지워질 시각 (계속 저장이거나 자동 삭제가 꺼져 있으면 null) */
  expiresAt: string | null;
}

/** 현황: 편집 권한을 받은 사람 한 명 */
export interface EditorStatus {
  id: string;
  username: string;
  name: string;
  title: string;
  dept: string;
  /** 수정완료를 누른 시각 */
  done: string | null;
  /** 마지막으로 고친 시각 */
  lastEdit: string | null;
}

/** 업무 폴더 */
export interface FolderInfo {
  id: string;
  name: string;
  parentId: string | null;
  depth: number;
  canAddChild: boolean;
  owner: string;
  /** owner: 이 폴더나 상위 폴더를 만든 사람 (권한을 정할 수 있음) */
  role: Role;
  ownerUser: Person | null;
  grants: GrantView[];
  path: { id: string; name: string }[];
  docCount: number;
}

export interface DocInfo extends DocMeta {
  versions: string[];
}

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function json<T>(res: Response): Promise<T> {
  if (res.ok) return (res.status === 204 ? null : await res.json()) as T;
  let message = `요청 실패 (${res.status})`;
  try {
    message = ((await res.json()) as { error?: string }).error || message;
  } catch {
    /* 그대로 */
  }
  if (res.status === 401 && !location.hash.startsWith('#/login')) location.hash = '#/login';
  throw new ApiError(message, res.status);
}

const send = (url: string, method: string, body?: unknown): Promise<Response> =>
  fetch(url, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export const api = {
  me: async (): Promise<{ user: Me | null; signup: boolean }> => {
    const res = await fetch('/api/auth/me');
    const data = (await res.json()) as { user?: Me; signup: boolean };
    return { user: res.ok ? (data.user ?? null) : null, signup: data.signup };
  },
  login: (username: string, password: string): Promise<{ user: Me }> =>
    send('/api/auth/login', 'POST', { username, password }).then((r) => json<{ user: Me }>(r)),
  signupInfo: (): Promise<SignupInfo> => fetch('/api/auth/signup-info').then((r) => json<SignupInfo>(r)),
  /** 아이디(사번) 형식·중복 확인 */
  checkUsername: (u: string): Promise<{ ok: boolean; error?: string }> =>
    fetch(`/api/auth/check-username?u=${encodeURIComponent(u)}`).then((r) => json<{ ok: boolean; error?: string }>(r)),
  /** 가입. 관리자 승인이 필요하면 { pending: true } */
  signup: (username: string, name: string, password: string, deptId: string, title = ''): Promise<{ user?: Me; pending?: boolean; message?: string }> =>
    send('/api/auth/signup', 'POST', { username, name, password, deptId, title }).then((r) => json<{ user?: Me; pending?: boolean; message?: string }>(r)),
  logout: (): Promise<Response> => send('/api/auth/logout', 'POST'),
  /** 내 직위 바꾸기 */
  updateProfile: (title: string): Promise<{ user: Me }> => send('/api/auth/profile', 'PATCH', { title }).then((r) => json<{ user: Me }>(r)),
  /** 내 암호 바꾸기 (지금 암호 확인) */
  changePassword: (current: string, next: string): Promise<{ ok: boolean }> =>
    send('/api/auth/password', 'POST', { current, next }).then((r) => json<{ ok: boolean }>(r)),
  /** 아이디 여러 개로 한꺼번에 찾기 */
  lookup: (ids: string[]): Promise<{ users: Person[]; missing: string[] }> =>
    fetch(`/api/people/lookup?ids=${encodeURIComponent(ids.join(','))}`).then((r) => json(r)),
  /** 권한 줄 사람·부서 찾기 */
  people: (q: string): Promise<{ users: Person[]; depts: { id: string; name: string; path: string }[] }> =>
    fetch(`/api/people?q=${encodeURIComponent(q)}`).then((r) => json(r)),

  /** folder: 폴더 id, 'none'(폴더 밖), 없으면 전체 */
  list: (folder?: string): Promise<DocMeta[]> =>
    fetch(folder ? `/api/docs?folder=${encodeURIComponent(folder)}` : '/api/docs').then((r) => json<DocMeta[]>(r)),
  get: (id: string): Promise<DocInfo> => fetch(`/api/docs/${id}`).then((r) => json<DocInfo>(r)),
  /** keep: 계속 저장 (고르지 않으면 보관 기간이 지나면 지워진다) */
  create: (file: File | null, kind: DocKind = 'hwpx', folderId?: string | null, keep = false): Promise<DocMeta> =>
    fetch(`/api/docs?filename=${encodeURIComponent(file?.name || '')}&kind=${kind}${folderId ? `&folder=${folderId}` : ''}${keep ? '&keep=1' : ''}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file || new Uint8Array(),
    }).then((r) => json<DocMeta>(r)),
  rename: (id: string, title: string): Promise<DocMeta> => send(`/api/docs/${id}`, 'PATCH', { title }).then((r) => json<DocMeta>(r)),
  setShares: (id: string, grants: Grant[]): Promise<DocMeta> => send(`/api/docs/${id}/shares`, 'PUT', { grants }).then((r) => json<DocMeta>(r)),
  /** 계속 저장 켜기/끄기 (올린 사람) */
  setKeep: (id: string, keep: boolean): Promise<DocMeta> => send(`/api/docs/${id}/keep`, 'PUT', { keep }).then((r) => json<DocMeta>(r)),
  /** 화면에 필요한 서버 설정 */
  config: (): Promise<{ retentionDays: number }> => fetch('/api/config').then((r) => json<{ retentionDays: number }>(r)),
  /** 수정완료 / 완료 취소 */
  setDone: (id: string, done: boolean): Promise<DocMeta> => send(`/api/docs/${id}/done`, 'PUT', { done }).then((r) => json<DocMeta>(r)),
  /** 현황: 편집 권한을 받은 사람과 수정완료 여부, 최종 수정 시간 */
  docStatus: (id: string): Promise<{ owner: { name: string; username: string; lastEdit: string | null } | null; editors: EditorStatus[] }> =>
    fetch(`/api/docs/${id}/status`).then((r) => json(r)),
  remove: (id: string): Promise<null> => send(`/api/docs/${id}`, 'DELETE').then((r) => json<null>(r)),
  moveToFolder: (id: string, folderId: string | null): Promise<DocMeta> =>
    send(`/api/docs/${id}/folder`, 'PUT', { folderId }).then((r) => json<DocMeta>(r)),

  folders: (): Promise<FolderInfo[]> => fetch('/api/folders').then((r) => json<FolderInfo[]>(r)),
  createFolder: (name: string, parentId: string | null = null): Promise<FolderInfo> =>
    send('/api/folders', 'POST', { name, parentId }).then((r) => json<FolderInfo>(r)),
  renameFolder: (id: string, name: string): Promise<FolderInfo> => send(`/api/folders/${id}`, 'PATCH', { name }).then((r) => json<FolderInfo>(r)),
  setFolderGrants: (id: string, grants: Grant[]): Promise<FolderInfo> =>
    send(`/api/folders/${id}/grants`, 'PUT', { grants }).then((r) => json<FolderInfo>(r)),
  org: (): Promise<Department[]> => fetch('/api/org').then((r) => json<Department[]>(r)),
  removeFolder: (id: string): Promise<null> => send(`/api/folders/${id}`, 'DELETE').then((r) => json<null>(r)),
  base: async (id: string): Promise<Uint8Array> => {
    const res = await fetch(`/api/docs/${id}/base`);
    if (!res.ok) throw new ApiError('원본 문서를 받지 못했습니다.', res.status);
    return new Uint8Array(await res.arrayBuffer());
  },
  model: <T>(id: string): Promise<T> => fetch(`/api/docs/${id}/model`).then((r) => json<T>(r)),
  exportUrl: (id: string): string => `/api/docs/${id}/export`,

  admin: {
    users: (): Promise<AdminUser[]> => fetch('/api/admin/users').then((r) => json<AdminUser[]>(r)),
    createUser: (u: { username: string; name: string; password: string; deptId: string | null; title: string; role: 'admin' | 'user' }): Promise<AdminUser> =>
      send('/api/admin/users', 'POST', u).then((r) => json<AdminUser>(r)),
    updateUser: (id: string, patch: Partial<Omit<AdminUser, 'id' | 'username' | 'source' | 'pending' | 'createdAt'>> & { password?: string }): Promise<AdminUser> =>
      send(`/api/admin/users/${id}`, 'PATCH', patch).then((r) => json<AdminUser>(r)),
    approveUser: (id: string): Promise<AdminUser> => send(`/api/admin/users/${id}/approve`, 'POST').then((r) => json<AdminUser>(r)),
    /** 가입 신청 거절 (신청한 계정을 지운다) */
    rejectUser: (id: string): Promise<null> => send(`/api/admin/users/${id}`, 'DELETE').then((r) => json<null>(r)),
    settings: (): Promise<AdminSettings> => fetch('/api/admin/settings').then((r) => json<AdminSettings>(r)),
    updateSettings: (patch: { signupApproval?: boolean; retentionDays?: number }): Promise<AdminSettings> =>
      send('/api/admin/settings', 'PATCH', patch).then((r) => json<AdminSettings>(r)),
    org: (): Promise<Department[]> => fetch('/api/admin/org').then((r) => json<Department[]>(r)),
    createDept: (name: string, parentId: string | null): Promise<Department> =>
      send('/api/admin/org', 'POST', { name, parentId }).then((r) => json<Department>(r)),
    updateDept: (id: string, patch: { name?: string; parentId?: string | null; order?: number; externalId?: string }): Promise<Department> =>
      send(`/api/admin/org/${id}`, 'PATCH', patch).then((r) => json<Department>(r)),
    removeDept: (id: string): Promise<null> => send(`/api/admin/org/${id}`, 'DELETE').then((r) => json<null>(r)),
    sync: (payload: unknown): Promise<Record<string, unknown>> => send('/api/admin/sync', 'POST', payload).then((r) => json<Record<string, unknown>>(r)),
  },
  versionUrl: (id: string, name: string): string => `/api/docs/${id}/versions/${name}`,
};

export const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type AttrValue = string | boolean | null | undefined | ((e: Event) => void);
type Child = Node | string | number | null | undefined | false;

/** 작은 DOM 만들기 도우미. on* 속성은 이벤트 처리기로 붙는다. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, AttrValue> = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = String(v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
  return el;
}

import { api } from './api.ts';
import { session } from './session.ts';
import { showLogin } from './login.ts';
import { showHome } from './home.ts';
import { showDoc } from './docpage.ts';
import { showSheet } from './sheet/sheetpage.ts';
import { showAdmin } from './admin.ts';

const app = document.getElementById('app');
if (!app) throw new Error('#app 이 없습니다.');
let cleanup: (() => void) | null = null;
let seq = 0;

/**
 * 화면 하나를 그린다. 화면마다 새 그릇(display: contents)에 그려서, 문서를 여는 동안 다른 화면으로 옮겨 가면
 * 늦게 끝난 앞 화면을 통째로 치운다 (두 화면이 겹쳐 보이지 않게).
 */
async function route(app: HTMLElement): Promise<void> {
  const mine = ++seq;
  cleanup?.();
  cleanup = null;
  const root = document.createElement('div');
  root.className = 'view';
  app.replaceChildren(root);
  const show = async (fn: (root: HTMLElement) => Promise<() => void>): Promise<void> => {
    const done = await fn(root);
    if (mine === seq) cleanup = done;
    else {
      done();
      root.remove();
    }
  };
  if (!session.user && !location.hash.startsWith('#/login')) {
    const { user } = await api.me();
    if (mine !== seq) return;
    if (!user) {
      location.hash = '#/login';
      return;
    }
    session.set(user);
  }
  if (location.hash.startsWith('#/login')) return show(showLogin);
  if (location.hash === '#/admin') return show(showAdmin);
  const folder = /^#\/f\/(none|f[a-z0-9]{11})$/.exec(location.hash);
  if (folder?.[1]) return show((r) => showHome(r, folder[1]));
  const m = /^#\/d\/([a-z0-9]{12})$/.exec(location.hash);
  if (!m?.[1]) return show((r) => showHome(r));
  const id = m[1];
  try {
    const meta = await api.get(id);
    if (mine !== seq) return;
    await show((r) => (meta.kind === 'xlsx' ? showSheet(r, meta) : showDoc(r, meta)));
  } catch {
    if (mine === seq) location.hash = '#/';
  }
}

window.addEventListener('hashchange', () => void route(app));
void route(app);

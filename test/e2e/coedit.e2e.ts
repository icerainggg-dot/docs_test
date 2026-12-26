/// <reference lib="dom" />
// 브라우저로 실제 사용 흐름을 확인하는 자동 시험.
//   npm run build && npm run test:e2e
// SHOTS=<폴더> 를 주면 화면 갈무리를 남긴다.
// Playwright 는 프로젝트 의존성이 아니라 실행 환경에 설치된 것을 쓴다.

import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { request as httpsRequest } from 'node:https';
import { createRequire } from 'node:module';
import { createServer } from '../../server/index.ts';
import type { DocMeta } from '../../server/store.ts';
import { sampleHwpx } from '../unit/helpers.ts';
import { sampleXlsx } from '../unit/xlsx-sample.ts';
import { openDocument } from '../../src/shared/rhwp-node.ts';
import { parseXlsx } from '../../src/shared/xlsx/parse.ts';
// 화면이 자동 시험용으로 window 에 걸어 두는 객체 중 이 시험이 쓰는 부분
interface E2EEditor {
  list(key: string): { map<T>(fn: (p: { get(k: string): unknown }) => T): T[] };
  lists: { keys(): IterableIterator<string> };
  rec: { ref(key: string): { sec: number; parent: number; ctrl: number; cell: number } | null; ids(key: string): string[] };
  hwpPos(p: { key: string; idx: number; off: number }): { ref: unknown; idx: number; off: number } | null;
  adapter: {
    cursorRect(ref: unknown, idx: number, off: number): { pageIndex: number; x: number; y: number; height: number };
    tableDims(sec: number, para: number, ctrl: number): { rowCount: number; colCount: number; cellCount: number } | null;
    cellSize(sec: number, para: number, ctrl: number, cell: number): { width: number; height: number };
    charProps(ref: unknown, idx: number, off: number): { fontFamily: string; fontSize: number; textColor: string; spacings: number[] };
    paraIndent(ref: unknown, idx: number): number;
    paraProps(ref: unknown, idx: number): { alignment: string; lineSpacing: number };
  };
  cellSel: unknown;
  headerFooter(header: boolean): { text: string; align: string };
  pageSetup(): { landscape: boolean };
  headAt(): { hd: string; lv: number };
}
interface E2ESheet {
  display(sheet: number, row: number, col: number): { text: string };
}
interface E2EGrid {
  clientRectOf(row: number, col: number): { x: number; y: number; w: number; h: number };
}
declare global {
  interface Window {
    __editor?: E2EEditor;
    __sheet?: E2ESheet;
    __grid?: E2EGrid;
  }
}

// ── Playwright 중 이 시험이 쓰는 부분 ──
interface Locator {
  count(): Promise<number>;
  click(): Promise<void>;
  fill(v: string): Promise<void>;
  first(): Locator;
  textContent(): Promise<string | null>;
  getAttribute(name: string): Promise<string | null>;
  selectOption(value: { label: string }): Promise<unknown>;
  setInputFiles(file: { name: string; mimeType: string; buffer: Buffer }): Promise<void>;
  waitFor(opts?: { state?: string; timeout?: number }): Promise<void>;
  dragTo(target: Locator): Promise<void>;
}
interface Page {
  goto(url: string): Promise<unknown>;
  reload(): Promise<unknown>;
  url(): string;
  on(event: 'pageerror', fn: (e: Error) => void): void;
  on(event: 'console', fn: (m: { type(): string; text(): string }) => void): void;
  once(event: 'dialog', fn: (d: { accept(text?: string): Promise<void> }) => void): void;
  waitForSelector(sel: string, opts?: { timeout?: number }): Promise<unknown>;
  waitForURL(re: RegExp): Promise<void>;
  waitForFunction(fn: () => unknown): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  evaluate<R>(fn: () => R): Promise<R>;
  evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>;
  locator(sel: string, opts?: { hasText?: string | RegExp }): Locator;
  getByRole(role: string, opts: { name: string | RegExp; exact?: boolean }): Locator;
  getByLabel(text: string, opts?: { exact?: boolean }): Locator;
  screenshot(opts: { path: string }): Promise<unknown>;
  context(): BrowserContext;
  mouse: { click(x: number, y: number, opts?: { clickCount?: number }): Promise<void>; dblclick(x: number, y: number): Promise<void> };
  keyboard: { type(text: string, opts?: { delay?: number }): Promise<void>; press(key: string): Promise<void>; down(key: string): Promise<void>; up(key: string): Promise<void> };
}
interface BrowserContext {
  newPage(): Promise<Page>;
  newCDPSession(page: Page): Promise<{ send(method: string, params?: object): Promise<unknown> }>;
}
interface Browser {
  newContext(opts?: object): Promise<BrowserContext>;
  close(): Promise<void>;
}
const { chromium } = createRequire(import.meta.url)('playwright') as { chromium: { launch(): Promise<Browser> } };

const shots = process.env.SHOTS;
const dataDir = await mkdtemp(path.join(os.tmpdir(), 'coedit-e2e-'));
// E2E_TLS=1 이면 자체 서명 인증서로 HTTPS·wss 서비스를 시험한다.
const useTls = process.env.E2E_TLS === '1';
let tlsOpt: { cert: Buffer; key: Buffer } | null = null;
if (useTls) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'coedit-e2e-cert-'));
  const conf = path.join(dir, 'c.cnf');
  writeFileSync(conf, '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost,IP:127.0.0.1\n');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-config', conf], { stdio: 'pipe' });
  tlsOpt = { cert: readFileSync(path.join(dir, 'c.pem')), key: readFileSync(path.join(dir, 'k.pem')) };
  await rm(dir, { recursive: true, force: true });
}
const srv = await createServer({ dataDir, debounce: 100, maxDebounce: 500, tls: tlsOpt });
const port = await srv.listen(0, '127.0.0.1');
const origin = `${useTls ? 'https' : 'http'}://127.0.0.1:${port}`;

/** 로그인하지 않은 요청 (Node 쪽). HTTPS 면 시험 인증서를 믿는다. */
function anonStatus(p: string, method = 'GET'): Promise<number> {
  if (!tlsOpt) return fetch(`${origin}${p}`, { method }).then((r) => r.status);
  return new Promise((resolve, reject) => {
    const req = httpsRequest({ host: '127.0.0.1', servername: 'localhost', port, path: p, method, ca: tlsOpt!.cert }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}
const browser = await chromium.launch();
let failed = false;

await srv.users.create('20250101', '김가람', 'password1234');
await srv.users.create('20250102', '이나래', 'password1234');
await srv.users.create('20250103', '박다온', 'password1234');
const ids = Object.fromEntries((await srv.users.list()).map((u) => [u.username, u.id]));

const waitFor = async (fn: () => boolean | Promise<boolean>, what: string, ms = 8000): Promise<void> => {
  const t0 = Date.now();
  for (;;) {
    if (await fn()) return;
    if (Date.now() - t0 > ms) throw new Error(`시간 초과: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

/** 로그인 화면으로 들어온다. */
async function login(username: string): Promise<Page> {
  // 자체 서명 인증서는 시험 브라우저에서만 받아들인다.
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: shots ? 2 : 1, ignoreHTTPSErrors: useTls });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => {
    failed = true;
    console.error(`[${username}] 페이지 오류:`, e.message);
  });
  page.on('console', (m) => {
    if (m.type() === 'error' && !/401|404|403/.test(m.text())) console.error(`[${username}] console:`, m.text());
  });
  if (process.env.E2E_DEBUG) {
    page.on('response' as 'console', ((r: { url(): string; status(): number }) => {
      if (r.url().includes('/api/')) console.log(`[${username}]`, r.status(), r.url().replace(origin, ''));
    }) as never);
  }
  await page.goto(origin);
  await page.waitForURL(/#\/login$/);
  await page.getByLabel('아이디').fill(username);
  await page.getByLabel('암호 (8자 이상)').fill('password1234');
  await page.getByRole('button', { name: '로그인', exact: true }).click();
  await page.waitForSelector('.doc-list');
  return page;
}

async function upload(page: Page, name: string, bytes: Uint8Array): Promise<string> {
  // 파일 경로로 넘기면 한글 이름에서 변경 이벤트가 나지 않아(시험 도구 문제) 내용으로 넘긴다.
  await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(bytes) });
  await page.waitForURL(/#\/d\/[a-z0-9]{12}$/);
  return page.url().split('/').pop()!;
}

/** 공유 창에서 사람을 찾아 편집 권한을 준다. */
async function share(page: Page, who: string): Promise<void> {
  await page.getByRole('button', { name: '공유', exact: true }).click();
  await page.getByLabel('사람이나 부서 찾기').fill(who);
  await page.getByRole('button', { name: '추가', exact: true }).first().click();
  await page.waitForSelector(`dialog.share .members >> text=${who}`);
  await page.getByRole('button', { name: '닫기' }).click();
}

async function openFromList(page: Page, title: string): Promise<void> {
  await page.goto(`${origin}/#/`);
  await page.reload();
  await page.waitForSelector('.doc-list li');
  await page.getByRole('link', { name: title }).click();
}

const docInfo = async (id: string): Promise<DocMeta> => (await srv.store.meta(id))!;

// HWPX 도우미 (page.evaluate 안의 함수는 브라우저에서 돈다)
const bodyTexts = (page: Page): Promise<string[]> =>
  page.evaluate(() => window.__editor!.list('s0').map((p) => String(p.get('t'))));
/** 표 칸 열쇠 (견본 표의 행·열 번호로, 원본 행·열만) */
const hwpCellKey = (page: Page, row: number, col: number): Promise<string> =>
  page.evaluate(([r, c]: [number, number]) => [...window.__editor!.lists.keys()].find((k) => k.endsWith(`|r${r}|k${c}`))!, [row, col] as [number, number]);
/** 견본 표의 지금 크기 "행x열" */
const tableShape = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const ed = window.__editor!;
    const key = [...ed.lists.keys()].find((k) => k.startsWith('c|'))!;
    const ref = ed.rec.ref(key)!;
    const d = ed.adapter.tableDims(ref.sec, ref.parent, ref.ctrl)!;
    return `${d.rowCount}x${d.colCount}`;
  });

/** 본문의 표들 "문단번호:행x열(칸수)" */
const tablesOf = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const ed = window.__editor!;
    const out: string[] = [];
    ed.rec.ids('s0').forEach((_, i) => {
      const d = ed.adapter.tableDims(0, i, 0);
      if (d) out.push(`${i}:${d.rowCount}x${d.colCount}(${d.cellCount})`);
    });
    return out;
  });

async function clickText(page: Page, idx: number, off: number, key = 's0', shift = false): Promise<void> {
  const pt = await page.evaluate(([idx, off, key]: [number, number, string]) => {
    const ed = window.__editor!;
    const hp = ed.hwpPos({ key, idx, off })!;
    const r = ed.adapter.cursorRect(hp.ref, hp.idx, hp.off);
    const el = document.querySelectorAll('.page')[r.pageIndex]!.getBoundingClientRect();
    return { x: el.left + r.x + 0.5, y: el.top + r.y + r.height / 2 };
  }, [idx, off, key] as [number, number, string]);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.click(pt.x, pt.y);
  if (shift) await page.keyboard.up('Shift');
}

async function tableMenu(page: Page, item: string): Promise<void> {
  await page.locator('.table-btn').click();
  await page.getByRole('menuitem', { name: item }).click();
}

// XLSX 도우미
async function clickCell(page: Page, row: number, col: number, dbl = false): Promise<void> {
  const r = await page.evaluate(([row, col]: [number, number]) => window.__grid!.clientRectOf(row, col), [row, col] as [number, number]);
  if (dbl) await page.mouse.dblclick(r.x + r.w / 2, r.y + r.h / 2);
  else await page.mouse.click(r.x + r.w / 2, r.y + r.h / 2);
}
const shown = (page: Page, sheet: number, row: number, col: number): Promise<string> =>
  page.evaluate(([s, r, c]: [number, number, number]) => window.__sheet!.display(s, r, c).text, [sheet, row, col] as [number, number, number]);

try {
  const garam = await login('20250101');
  const narae = await login('20250102');
  const daon = await login('20250103');

  // ── 1) HWPX: 올리기 → 공유 → 동시편집 ──
  const hwpxId = await upload(garam, '시험 서식.hwpx', sampleHwpx());
  await garam.waitForFunction(() => window.__editor);
  assert.deepEqual((await bodyTexts(garam)).filter(Boolean), ['동시편집 시험 문서', '둘째 문단입니다.', '끝 문단']);

  // 공유 전에는 남이 열 수 없다.
  await daon.goto(`${origin}/#/d/${hwpxId}`);
  await daon.waitForURL(/#\/$/);

  await share(garam, '이나래');
  await openFromList(narae, '시험 서식');
  await narae.waitForFunction(() => window.__editor);
  await waitFor(async () => (await garam.locator('.peer').count()) === 2, '참여자 두 명 표시');

  await clickText(garam, 0, 10);
  await clickText(narae, 1, 0);
  await Promise.all([garam.keyboard.type(' — 가람', { delay: 15 }), narae.keyboard.type('나래: ', { delay: 15 })]);
  await waitFor(async () => {
    const [a, b] = [await bodyTexts(garam), await bodyTexts(narae)];
    return a[0] === '동시편집 시험 문서 — 가람' && a[1] === '나래: 둘째 문단입니다.' && JSON.stringify(a) === JSON.stringify(b);
  }, 'HWPX 동시 입력');
  await waitFor(async () => (await garam.locator('.caret.remote span').textContent().catch(() => '')) === '이나래', '상대 커서');

  // 한글 조합 입력
  await clickText(garam, 2, 0);
  const cdp = await garam.context().newCDPSession(garam);
  for (const text of ['ㅎ', '하', '한']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await waitFor(async () => ((await bodyTexts(narae))[2] ?? '').startsWith('한'), '조합 중 글자가 상대에게 보임');
  await cdp.send('Input.insertText', { text: '한' });
  await garam.keyboard.type('글 ');
  await waitFor(async () => ((await bodyTexts(narae))[2] ?? '').startsWith('한글 '), 'HWPX 한글 입력');

  // 글꼴·크기·색: 가람이 고른 글자에 입히면 나래 문서에도 그대로
  const lookAt = (page: Page, idx: number, off: number): Promise<string> =>
    page.evaluate(([idx, off]: [number, number]) => {
      const ed = window.__editor!;
      const hp = ed.hwpPos({ key: 's0', idx, off })!;
      const c = ed.adapter.charProps(hp.ref, hp.idx, hp.off);
      return `${c.fontFamily}/${c.fontSize / 100}/${c.textColor}`;
    }, [idx, off] as [number, number]);
  await clickText(garam, 1, 0);
  await clickText(garam, 1, 3, 's0', true); // "나래:" 고르기
  await garam.locator('select.font-family').selectOption({ label: '굴림' });
  await garam.locator('input.font-size').fill('18');
  await garam.keyboard.press('Enter');
  await garam.getByRole('button', { name: '글자 색 고르기' }).click();
  await garam.getByRole('menuitem', { name: '파랑', exact: true }).click();
  await waitFor(async () => (await lookAt(narae, 1, 1)) === '굴림/18/#0070c0', '글꼴·크기·색이 상대 문서에 반영된다');
  assert.notEqual((await lookAt(narae, 1, 4)).split('/')[0], '굴림', '고르지 않은 글자는 그대로');
  assert.equal(await garam.evaluate(() => (document.querySelector('input.font-size') as HTMLInputElement).value), '18');
  assert.equal(await garam.evaluate(() => (document.querySelector('select.font-family') as HTMLSelectElement).value), '굴림', '도구 모음이 지금 글꼴을 보여 준다');
  // 커서만 두고 서식을 정한 뒤 입력하면 새 글자만 그 서식 (색 버튼은 마지막 색=파랑)
  await clickText(garam, 1, ((await bodyTexts(garam))[1] ?? '').length);
  await garam.locator('input.font-size').fill('24');
  await garam.keyboard.press('Enter');
  await garam.locator('.color-apply').click();
  await garam.keyboard.type('!');
  await waitFor(async () => ((await bodyTexts(narae))[1] ?? '').endsWith('!'), '서식 정한 뒤 입력');
  const endOff = ((await bodyTexts(narae))[1] ?? '').length - 1;
  await waitFor(async () => (await lookAt(narae, 1, endOff)).endsWith('/24/#0070c0'), '새 글자에 정한 크기·색');
  // Ctrl+] 로 고른 글자를 한 단계 크게
  await clickText(garam, 1, endOff);
  await clickText(garam, 1, endOff + 1, 's0', true);
  await garam.keyboard.press('Control+]');
  await waitFor(async () => (await lookAt(narae, 1, endOff)).endsWith('/28/#0070c0'), 'Ctrl+] 로 크게');
  if (shots) await garam.screenshot({ path: path.join(shots, 'font-toolbar.png') });

  // 한/글 자간 Alt+Shift+N / W, 내어쓰기 Shift+Tab / Alt+Shift+Tab
  const spAt = (page: Page, idx: number, off: number): Promise<number> =>
    page.evaluate(([idx, off]: [number, number]) => {
      const ed = window.__editor!;
      const hp = ed.hwpPos({ key: 's0', idx, off })!;
      return ed.adapter.charProps(hp.ref, hp.idx, hp.off).spacings[0]!;
    }, [idx, off] as [number, number]);
  const indAt = (page: Page, idx: number): Promise<number> =>
    page.evaluate((idx: number) => {
      const ed = window.__editor!;
      const hp = ed.hwpPos({ key: 's0', idx, off: 0 })!;
      return ed.adapter.paraIndent(hp.ref, hp.idx);
    }, idx);
  const sp0 = await spAt(narae, 0, 1);
  await clickText(garam, 0, 0);
  await clickText(garam, 0, 4, 's0', true);
  await garam.keyboard.press('Alt+Shift+KeyN');
  await garam.keyboard.press('Alt+Shift+KeyN');
  await waitFor(async () => (await spAt(narae, 0, 1)) === sp0 - 2, 'Alt+Shift+N 두 번 → 자간 -2%');
  await garam.keyboard.press('Alt+Shift+KeyW');
  await waitFor(async () => (await spAt(narae, 0, 1)) === sp0 - 1, 'Alt+Shift+W → 자간 +1%');
  assert.equal(await spAt(narae, 0, 6), sp0, '고르지 않은 글자의 자간은 그대로');
  assert.equal(await garam.locator('.flash').textContent(), `자간 ${sp0 - 1}%`, '바뀐 자간을 잠깐 보여 준다');

  await clickText(garam, 1, 4); // "나래: " 뒤
  await garam.keyboard.press('Shift+Tab');
  const want = await garam.evaluate(() => {
    const ed = window.__editor!;
    const a = ed.hwpPos({ key: 's0', idx: 1, off: 4 })!;
    const caret = ed.adapter.cursorRect(a.ref, a.idx, 4);
    const first = ed.adapter.cursorRect(a.ref, a.idx, 0);
    return -2 * Math.round(((caret.x - first.x) * 150) / 2);
  });
  assert.ok(want < 0, '커서가 줄 처음보다 오른쪽');
  const yInd = (page: Page, idx: number): Promise<unknown> => page.evaluate((idx: number) => window.__editor!.list('s0').map((p) => p.get('ind'))[idx], idx);
  await waitFor(async () => (await yInd(narae, 1)) === want && Math.abs((await indAt(narae, 1)) - want) <= 16, 'Shift+Tab 내어쓰기가 상대에게');
  assert.equal(((await bodyTexts(narae))[1] ?? '').includes('\t'), false, 'Shift+Tab 은 탭 글자를 넣지 않는다');
  await garam.keyboard.press('Alt+Shift+Tab');
  await waitFor(async () => (await indAt(narae, 1)) === 0, 'Alt+Shift+Tab 으로 내어쓰기 없앰');
  await garam.keyboard.press('Control+z');
  await waitFor(async () => Math.abs((await indAt(narae, 1)) - want) <= 16, '실행 취소하면 다시 내어쓰기');
  await garam.keyboard.press('Control+z');
  await waitFor(async () => (await indAt(narae, 1)) === 0, '한 번 더 실행 취소하면 원래대로');

  // 표 편집: 가람이 행을 넣고, 나래가 새 칸에 입력하고, 가람이 열을 지운다.
  assert.equal(await tableShape(garam), '2x2');
  await garam.locator('.table-btn').click();
  assert.equal(await garam.getByRole('menuitem', { name: '위에 행 넣기' }).getAttribute('disabled'), '', '표 밖에서는 행 넣기가 꺼져 있다');
  assert.equal(await garam.getByRole('menuitem', { name: '표 넣기…' }).getAttribute('disabled'), null, '본문에서는 표 넣기가 켜져 있다');
  await garam.keyboard.press('Escape');
  await garam.locator('.table-btn').click();
  await clickText(garam, 0, 2, await hwpCellKey(garam, 0, 1)); // 홍길동 칸
  await garam.locator('.table-btn').click();
  await garam.getByRole('menuitem', { name: '아래에 행 넣기' }).click();
  await waitFor(async () => (await tableShape(narae)) === '3x2', '상대에게 행 추가가 보인다');
  const newCell = await narae.evaluate(() => [...window.__editor!.lists.keys()].find((k) => /\|r[0-9a-z]{10,}\|k1$/.test(k))!);
  await clickText(narae, 0, 0, newCell);
  await narae.keyboard.type('과장');
  await waitFor(async () => (await garam.evaluate((k: string) => window.__editor!.list(k).map((p) => String(p.get('t'))).join(''), newCell)) === '과장', '새 칸 입력이 전달된다');
  await clickText(garam, 0, 0, await hwpCellKey(garam, 0, 0)); // 이름 칸 (첫 열)
  await garam.locator('.table-btn').click();
  await garam.getByRole('menuitem', { name: '열 지우기' }).click();
  await waitFor(async () => (await tableShape(narae)) === '3x1', '열 지우기가 전달된다');
  await garam.keyboard.press('Control+z');
  await waitFor(async () => (await tableShape(narae)) === '3x2', '열 지우기 실행 취소');

  // 칸 합치기: 첫 행의 두 칸을 Shift+누르기로 골라 합친다 → 나누기
  await clickText(garam, 0, 0, await hwpCellKey(garam, 0, 0));
  await clickText(garam, 0, 0, await hwpCellKey(garam, 0, 1), true);
  await garam.waitForSelector('.overlay .sel.cells');
  await tableMenu(garam, '칸 합치기');
  await waitFor(async () => ((await tablesOf(narae))[0] ?? '').endsWith('3x2(5)'), '상대에게 칸 합치기가 보인다');
  const merged = await narae.evaluate((k: string) => window.__editor!.list(k).map((p) => String(p.get('t'))).join('/'), await hwpCellKey(narae, 0, 0));
  assert.equal(merged, '이름/홍길동', '합친 칸에 두 칸 내용이 모인다');
  await tableMenu(garam, '칸 나누기');
  await waitFor(async () => ((await tablesOf(narae))[0] ?? '').endsWith('3x2(6)'), '칸 나누기');

  // 칸 크기: 첫 열 너비를 50mm 로
  await clickText(garam, 0, 0, await hwpCellKey(garam, 1, 0));
  await tableMenu(garam, '칸 크기…');
  await garam.getByLabel('열 너비 (mm)').fill('50');
  await garam.getByRole('button', { name: '바꾸기', exact: true }).click();
  const width = (page: Page, key: string): Promise<number> =>
    page.evaluate((k: string) => {
      const ed = window.__editor!;
      const r = ed.rec.ref(k)!;
      return ed.adapter.cellSize(r.sec, r.parent, r.ctrl, r.cell).width;
    }, key);
  await waitFor(async () => Math.abs((await width(narae, await hwpCellKey(narae, 1, 0))) - 14173) < 5, '열 너비가 상대에게도');

  // 표 넣기 → 표 지우기
  const tablesBefore = await tablesOf(narae);
  await clickText(garam, 3, 0); // 본문 끝 문단
  await tableMenu(garam, '표 넣기…');
  await garam.getByLabel('행 수').fill('2');
  await garam.getByLabel('열 수').fill('4');
  await garam.getByRole('button', { name: '넣기', exact: true }).click();
  await waitFor(async () => (await tablesOf(narae)).length === tablesBefore.length + 1, '새 표가 상대에게 보인다');
  assert.ok((await tablesOf(narae)).some((t) => t.endsWith('2x4(8)')));
  await garam.keyboard.type('새 표');
  await waitFor(async () => (await narae.evaluate(() => [...window.__editor!.lists.keys()].filter((k) => k.startsWith('c|')).map((k) => window.__editor!.list(k).map((p) => String(p.get('t'))).join('')))).includes('새 표'), '새 표 칸 입력');
  // 한/글 표 단축키: Tab 다음 칸, F5 칸 블록 → Shift+→ 넓히기 → M 합치기
  const cellTexts = (page: Page): Promise<string[]> =>
    page.evaluate(() => [...window.__editor!.lists.keys()].filter((k) => k.startsWith('c|')).map((k) => window.__editor!.list(k).map((p) => String(p.get('t'))).join('')));
  await garam.keyboard.press('Tab');
  await garam.keyboard.type('둘째');
  await waitFor(async () => (await cellTexts(narae)).includes('둘째'), 'Tab 으로 다음 칸에 입력');
  assert.equal((await cellTexts(narae)).some((t) => t.includes('\t')), false, '표에서 Tab 은 탭 글자를 넣지 않는다');
  await garam.keyboard.press('Shift+Tab');
  await garam.keyboard.press('F5');
  await garam.waitForSelector('.overlay .sel.cells');
  await garam.keyboard.press('Shift+ArrowRight');
  await garam.keyboard.press('KeyM');
  await waitFor(async () => (await tablesOf(narae)).some((t) => t.endsWith('2x4(7)')), 'F5 블록 → M 으로 칸 합치기');
  await garam.keyboard.press('Control+z');
  await waitFor(async () => (await tablesOf(narae)).some((t) => t.endsWith('2x4(8)')), '칸 합치기 실행 취소');
  garam.once('dialog', (d) => void d.accept());
  await tableMenu(garam, '표 지우기');
  await waitFor(async () => (await tablesOf(narae)).length === tablesBefore.length, '표 지우기가 상대에게도');

  // 문단 정렬 (Ctrl+Shift+C) · 줄 간격 (Alt+Shift+Z) · 찾아 바꾸기 (Ctrl+H)
  const paraOf = (page: Page, i: number): Promise<{ alignment: string; lineSpacing: number }> =>
    page.evaluate((i: number) => {
      const ed = window.__editor!;
      const hp = ed.hwpPos({ key: 's0', idx: i, off: 0 })!;
      return ed.adapter.paraProps(hp.ref, i);
    }, i);
  await clickText(garam, 1, 1);
  await garam.keyboard.press('Control+Shift+KeyC');
  await waitFor(async () => (await paraOf(narae, 1)).alignment === 'center', '가운데 정렬이 상대에게');
  const ls0 = (await paraOf(narae, 1)).lineSpacing;
  await garam.keyboard.press('Alt+Shift+KeyZ');
  await waitFor(async () => (await paraOf(narae, 1)).lineSpacing === ls0 + 10, '줄 간격 넓게가 상대에게');
  await garam.keyboard.press('Control+z');
  await garam.keyboard.press('Control+z');
  await waitFor(async () => (await paraOf(narae, 1)).alignment !== 'center' && (await paraOf(narae, 1)).lineSpacing === ls0, '정렬·줄 간격 실행 취소');
  await garam.locator('.formatbar').waitFor();
  await garam.keyboard.press('Control+h');
  await garam.getByLabel('찾을 말').fill('가람');
  await garam.getByLabel('바꿀 말').fill('가람님');
  await garam.getByRole('button', { name: '모두 바꾸기' }).click();
  await waitFor(async () => (await bodyTexts(narae)).join('\n').includes('가람님'), '모두 바꾸기가 상대에게');
  await garam.keyboard.press('Escape');
  await garam.keyboard.press('Control+z');
  await waitFor(async () => !(await bodyTexts(narae)).join('\n').includes('가람님'), '모두 바꾸기 실행 취소 (한 번에)');

  // 문단 번호 (Ctrl+Shift+Insert) · 편집 용지 (F7) · 머리말
  await clickText(garam, 1, 1);
  await garam.keyboard.press('Control+Shift+Insert');
  await waitFor(() => narae.evaluate(() => {
    const ed = window.__editor!;
    const hp = ed.hwpPos({ key: 's0', idx: 1, off: 0 })!;
    return (ed.adapter.paraProps(hp.ref, 1) as unknown as { headType: string }).headType === 'Number';
  }), '문단 번호가 상대에게');
  await garam.keyboard.press('Control+z');
  await garam.keyboard.press('F7');
  await garam.getByLabel('용지 방향').selectOption({ label: '가로' });
  await garam.getByRole('button', { name: '바꾸기', exact: true }).click();
  await waitFor(() => narae.evaluate(() => window.__editor!.pageSetup().landscape), '편집 용지 가로가 상대에게');
  await garam.getByRole('button', { name: /^쪽: 편집 용지/ }).click();
  await garam.getByRole('menuitem', { name: '머리말…' }).click();
  await garam.getByLabel('머리말 글 (줄바꿈으로 여러 줄)').fill('내부 검토용');
  await garam.getByRole('button', { name: '적용', exact: true }).click();
  await waitFor(async () => (await narae.evaluate(() => window.__editor!.headerFooter(true).text)) === '내부 검토용', '머리말이 상대에게');
  await garam.keyboard.press('Control+z');
  await garam.keyboard.press('Control+z');
  await waitFor(() => narae.evaluate(() => !window.__editor!.pageSetup().landscape && window.__editor!.headerFooter(true).text === ''), '편집 용지·머리말 실행 취소');
  if (shots) {
    await mkdir(shots, { recursive: true });
    await garam.waitForTimeout(300);
    await garam.screenshot({ path: path.join(shots, '2-hwpx-table.png') });
  }
  if (shots) {
    await mkdir(shots, { recursive: true });
    await garam.waitForTimeout(300);
    await garam.screenshot({ path: path.join(shots, '2-hwpx.png') });
  }

  // ── 2) XLSX: 올리기 → 공유 → 셀 동시편집 ──
  await garam.goto(`${origin}/#/`);
  await garam.waitForSelector('.doc-list li');
  const xlsxId = await upload(garam, '부서 예산.xlsx', await sampleXlsx());
  await garam.waitForFunction(() => window.__grid);
  assert.equal(await shown(garam, 0, 6, 4), '8,250,000', '숫자 서식으로 보인다');
  assert.equal(await shown(garam, 0, 7, 4), '48.5%');
  assert.equal(await garam.locator('.tab').count(), 2);

  await share(garam, '이나래');
  await openFromList(narae, '부서 예산');
  await narae.waitForFunction(() => window.__grid);

  // 가람: B5 에 숫자 입력 → 나래 화면의 합계가 다시 계산된다.
  await clickCell(garam, 5, 2);
  await garam.keyboard.type('3100000');
  await garam.keyboard.press('Enter');
  await waitFor(async () => (await shown(narae, 0, 6, 4)) === '9,250,000', '상대 화면에서 수식이 다시 계산됨');
  assert.equal(await shown(narae, 0, 5, 2), '3,100,000');

  // 나래: E3 에 한글 (IME 조합) → 가람 화면에 보인다.
  await clickCell(narae, 3, 5);
  const cdp2 = await narae.context().newCDPSession(narae);
  for (const text of ['ㅂ', '비', '빅', '비고']) await cdp2.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await cdp2.send('Input.insertText', { text: '비고' });
  await narae.keyboard.press('Enter');
  await waitFor(async () => (await shown(garam, 0, 3, 5)) === '비고', '한글 셀 입력이 전달됨');

  // 나래: 수식 입력줄로 수식 입력
  await clickCell(narae, 4, 5);
  await narae.locator('.fx').click();
  await narae.keyboard.type('=D4/1000');
  await narae.keyboard.press('Enter');
  await waitFor(async () => (await shown(garam, 0, 4, 5)) === '1750', '수식 입력줄로 넣은 수식');

  // 상대가 고르고 있는 셀이 이름과 함께 보인다.
  await waitFor(async () => (await garam.locator('.peer-cell span').textContent().catch(() => '')) === '이나래', 'XLSX 상대 셀 표시');

  // 지우기와 실행 취소
  await clickCell(garam, 7, 1);
  await garam.keyboard.press('Delete');
  await waitFor(async () => (await shown(narae, 0, 7, 1)) === '', '셀 지우기 전달');
  await garam.keyboard.press('Control+z');
  await waitFor(async () => (await shown(narae, 0, 7, 1)) === '정보과 비율', '실행 취소 전달');

  // 두 번째 시트
  await garam.getByRole('tab', { name: '요약' }).click();
  assert.equal(await shown(garam, 1, 1, 2), '9250000', '다른 시트도 다시 계산된다 (서식 없는 셀)');

  if (shots) {
    await clickCell(narae, 6, 2);
    await garam.getByRole('tab', { name: '예산' }).click();
    await clickCell(garam, 5, 2);
    await garam.waitForTimeout(400);
    await garam.screenshot({ path: path.join(shots, '3-xlsx-garam.png') });
    await narae.screenshot({ path: path.join(shots, '4-xlsx-narae.png') });
  }

  // 저장된 파일 확인
  await waitFor(async () => Boolean((await docInfo(xlsxId)).save?.ok) && !srv.server.hocuspocus.debouncer.isDebounced(xlsxId), 'XLSX 자동 저장');
  await waitFor(async () => {
    const latest = await srv.store.versions(xlsxId);
    return latest.length > 0;
  }, '저장본');
  const ydoc = srv.server.hocuspocus.documents.get(xlsxId)!;
  const { renderXlsx } = await import('../../server/saver.ts');
  const model = parseXlsx((await srv.store.base(xlsxId))!);
  const saved = parseXlsx(renderXlsx((await srv.store.base(xlsxId))!, model, ydoc).bytes);
  assert.equal(saved.sheets[0]!.cells.B5?.v, 3100000);
  assert.equal(saved.sheets[0]!.cells.E3?.v, '비고');
  assert.equal(saved.sheets[0]!.cells.E4?.f, 'D4/1000');
  assert.equal(saved.sheets[0]!.cells.D6?.v, 9250000);

  // ── 3) 권한 거두기: 열어 둔 화면이 막힌다 ──
  assert.equal(await anonStatus(`/api/docs/${xlsxId}/shares`, 'PUT'), 401, '로그인하지 않은 요청은 거절');
  // 화면의 공유 창으로 권한을 뺀다.
  await garam.getByRole('button', { name: '공유', exact: true }).click();
  await garam.getByRole('button', { name: '빼기', exact: true }).click();
  await garam.waitForSelector('dialog.share >> text=아직 권한을 받은 사람이나 부서가 없습니다.');
  await garam.getByRole('button', { name: '닫기' }).click();
  await narae.waitForSelector('.blocker', { timeout: 5000 });

  // HWPX 저장본도 확인
  assert.equal(await anonStatus(`/api/docs/${hwpxId}/export`), 401);
  const hwpxDoc = srv.server.hocuspocus.documents.get(hwpxId);
  if (hwpxDoc) {
    const { renderHwpx } = await import('../../server/saver.ts');
    const out = renderHwpx((await srv.store.base(hwpxId))!, hwpxDoc);
    assert.deepEqual(out.diffs, []);
    const d = openDocument(out.bytes);
    assert.equal(d.getTextRange(0, 0, 0, 100), '동시편집 시험 문서 — 가람');
    d.free();
  }

  if (shots) await narae.screenshot({ path: path.join(shots, '5-revoked.png') });

  // ── 4) 업무 폴더: 구성원은 문서마다 공유받지 않아도 폴더 안 문서를 연다 ──
  await garam.goto(`${origin}/#/`);
  await garam.waitForSelector('.doc-list li');
  await garam.getByRole('button', { name: '+ 새 폴더' }).click();
  await garam.getByLabel('폴더 이름').fill('2027 예산 편성');
  await garam.getByRole('button', { name: '만들기', exact: true }).click();
  await garam.waitForURL(/#\/f\/f[a-z0-9]{11}$/);
  const folderId = garam.url().split('/').pop()!;
  await garam.waitForSelector('.folder-head >> text=2027 예산 편성');

  // 폴더 권한: 다온에게 편집
  await garam.getByRole('button', { name: '권한 관리' }).click();
  await garam.getByLabel('사람이나 부서 찾기').fill('다온');
  await garam.getByRole('button', { name: '추가', exact: true }).click();
  await garam.waitForSelector('dialog.share .members >> text=박다온');
  await garam.getByRole('button', { name: '닫기' }).click();

  // 폴더 안에 새 엑셀 문서 만들기 → 폴더 화면으로 돌아와 기존 한글 문서도 옮기기
  await garam.getByRole('button', { name: '빈 엑셀 문서' }).click();
  await garam.waitForURL(/#\/d\/[a-z0-9]{12}$/);
  await garam.waitForFunction(() => window.__grid);
  const inFolder = garam.url().split('/').pop()!;
  assert.equal((await srv.store.meta(inFolder))!.folderId, folderId, '폴더 안에 만들어진다');
  await garam.locator('.tool.back').click();
  await garam.waitForURL(new RegExp(`#/f/${folderId}$`));
  await garam.goto(`${origin}/#/`);
  await garam.waitForSelector('.doc-list li');
  await garam.getByLabel('"시험 서식" 폴더 옮기기').click();
  await garam.locator('dialog.move-dialog label.pick', { hasText: '2027 예산 편성' }).click();
  await garam.getByRole('button', { name: '옮기기', exact: true }).click();
  await waitFor(async () => (await srv.store.meta(hwpxId))!.folderId === folderId, '문서 옮기기');

  // 다온: 폴더가 보이고, 폴더 안 문서 두 개를 연다 (아까는 열 수 없던 한글 문서 포함)
  await daon.goto(`${origin}/#/`);
  await daon.reload();
  await daon.locator('.folders a', { hasText: '2027 예산 편성' }).click();
  await daon.waitForURL(new RegExp(`#/f/${folderId}$`));
  await waitFor(async () => (await daon.locator('.doc-list li .doc-title').count()) === 2, '폴더 안 문서 두 개');
  await daon.getByRole('link', { name: '시험 서식', exact: true }).click();
  await daon.waitForFunction(() => window.__editor);
  assert.equal(((await bodyTexts(daon))[0] ?? '').startsWith('동시편집 시험 문서'), true, '폴더 구성원으로 한글 문서를 연다');

  if (shots) {
    await garam.goto(`${origin}/#/f/${folderId}`);
    await garam.waitForSelector('.doc-list li .doc-title');
    await garam.screenshot({ path: path.join(shots, '1-folder.png') });
    await garam.goto(`${origin}/#/`);
    await garam.waitForSelector('.doc-list li .doc-title');
    await garam.screenshot({ path: path.join(shots, '1-home.png') });
  }

  // ── 5) 관리자: 조직도를 만들고 다온을 부서에 넣는다 ──
  await garam.goto(`${origin}/#/admin`);
  await garam.waitForSelector('.org-list');
  // 새 행에 바로 입력하고 Enter(행 저장), 하위 부서는 행의 「저장」 버튼으로
  await garam.getByRole('button', { name: '+ 최상위 부서' }).click();
  await garam.keyboard.type('기획조정실');
  await garam.keyboard.press('Enter');
  await garam.waitForSelector('.org-row:not(.draft) input[value="기획조정실"]');
  await garam.getByRole('button', { name: '+ 하위 부서' }).click();
  await garam.keyboard.type('정보화담당관');
  await garam.locator('.org-row.draft button.primary').click(); // 그 행의 「저장」
  await garam.waitForSelector('.org-row:not(.draft) input[value="정보화담당관"]');
  await garam.getByLabel('박다온 부서').selectOption({ label: '　정보화담당관' });
  await waitFor(async () => (await srv.users.get(ids['20250103']!))?.deptId !== null, '부서 지정');
  // 부서를 바꾸면 목록을 다시 그리므로, 다시 그려진 뒤에 직위를 넣는다.
  await waitFor(async () => (await garam.locator('.org-list >> text=1명').count()) === 1, '목록 다시 그리기');
  await garam.getByLabel('박다온 직위').fill('주무관');
  await garam.keyboard.press('Tab');
  await waitFor(async () => (await srv.users.get(ids['20250103']!))?.title === '주무관', '직위 지정');
  if (shots) await garam.screenshot({ path: path.join(shots, '6-admin.png') });

  // ── 6) 폴더 권한을 사람 대신 부서(보기)로 → 다온은 보기 전용으로 열린다 ──
  await garam.goto(`${origin}/#/f/${folderId}`);
  await garam.waitForSelector('.folder-head');
  await garam.getByRole('button', { name: '권한 관리' }).click();
  await garam.getByRole('button', { name: '빼기', exact: true }).click();
  await garam.waitForSelector('dialog.share >> text=아직 권한을 받은 사람이나 부서가 없습니다.');
  await daon.waitForSelector('.blocker', { timeout: 5000 });
  await garam.getByLabel('줄 권한').selectOption({ label: '보기' });
  await garam.getByLabel('사람이나 부서 찾기').fill('기획조정');
  await garam.getByRole('button', { name: '추가', exact: true }).click();
  await garam.waitForSelector('dialog.share .members >> text=기획조정실');
  await garam.getByRole('button', { name: '닫기' }).click();

  await daon.goto(`${origin}/#/d/${hwpxId}`);
  await daon.reload();
  await daon.waitForFunction(() => window.__editor);
  await daon.waitForSelector('.toolbar .ro');
  const before = await bodyTexts(daon);
  await clickText(daon, 0, 0);
  await daon.keyboard.type('몰래');
  await daon.waitForTimeout(300);
  assert.deepEqual(await bodyTexts(daon), before, '보기 전용에서는 고쳐지지 않는다');

  // ── 7) 하위 폴더 (3단계까지) ──
  await garam.getByRole('button', { name: '+ 하위 폴더' }).click();
  await garam.getByLabel('폴더 이름').fill('정보화 예산');
  await garam.getByRole('button', { name: '만들기', exact: true }).click();
  await garam.waitForSelector('.folder-head >> text=정보화 예산');
  await garam.getByRole('button', { name: '+ 하위 폴더' }).click();
  await garam.getByLabel('폴더 이름').fill('서버 도입');
  await garam.getByRole('button', { name: '만들기', exact: true }).click();
  await garam.waitForSelector('.folder-head >> text=서버 도입');
  assert.equal(await garam.getByRole('button', { name: '+ 하위 폴더' }).count(), 0, '3단계에서는 더 만들 수 없다');
  assert.equal(await garam.locator('.crumbs a').count(), 2, '경로 표시');
  if (shots) {
    await garam.getByRole('button', { name: '빈 엑셀 문서' }).click();
    await garam.waitForURL(/#\/d\//);
    await garam.waitForFunction(() => window.__grid);
    await garam.locator('.tool.back').click();
    await garam.waitForSelector('.doc-list li .doc-title');
    await garam.screenshot({ path: path.join(shots, '7-tree.png') });
    await daon.screenshot({ path: path.join(shots, '8-readonly.png') });
  }

  // ── 8) 끌어다 놓기: 문서 줄을 왼쪽 폴더에 놓으면 옮겨진다 ──
  await garam.goto(`${origin}/#/`);
  await garam.waitForSelector('.doc-list li .doc-title');
  await garam.locator('.doc-list li', { hasText: '시험 서식' }).dragTo(garam.locator('.folders a', { hasText: '폴더 밖 문서' }));
  await waitFor(async () => (await srv.store.meta(hwpxId))!.folderId === null, '끌어서 폴더 밖으로');
  await garam.locator('.doc-list li', { hasText: '시험 서식' }).dragTo(garam.locator('.folders a', { hasText: '서버 도입' }));
  const deep = (await srv.folders.all()).find((f) => f.name === '서버 도입')!;
  await waitFor(async () => (await srv.store.meta(hwpxId))!.folderId === deep.id, '끌어서 하위 폴더로');

  assert.equal(failed, false, '페이지 오류가 없어야 한다');
  console.log('✓ 동시편집 e2e 시험 통과');
} catch (e) {
  failed = true;
  console.error('✗ e2e 시험 실패:', e);
} finally {
  await browser.close();
  await srv.close();
  await rm(dataDir, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}

// 동시편집 서버 (HWPX·XLSX).
//   - REST  : 로그인, 업무 폴더, 문서 올리기/목록/원본/내보내기/버전, 권한(편집·보기, 사람·부서), 관리자
//   - WS    : Hocuspocus(Yjs) 동기화 — 같은 포트의 WebSocket 업그레이드, 문서 권한 확인(보기 권한은 읽기 전용)
//   - 저장  : 편집이 멈추면 원본 + Y 상태로 파일을 다시 만들어 저장

import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import * as Y from 'yjs';
import { unzipSync } from 'fflate';
import { Server } from '@hocuspocus/server';
import { initRhwp, openDocument, blankHwpx, DEFAULT_HWP_FONTS, type HwpFonts } from '../src/shared/rhwp-node.ts';
import { seedYDoc, upgradeTables, needsUpgrade } from '../src/shared/model.ts';
import { parseXlsx } from '../src/shared/xlsx/parse.ts';
import { blankXlsx } from '../src/shared/xlsx/write.ts';
import type { WorkbookModel } from '../src/shared/xlsx/types.ts';
import { Store } from './store.ts';
import type { DocKind, DocMeta, SaveStatus } from './store.ts';
import { renderHwpx, renderXlsx } from './saver.ts';
import { webdavFromEnv } from './webdav.ts';
import type { WebDav } from './webdav.ts';
import { UserStore, UserError } from './users.ts';
import type { User } from './users.ts';
import { authRouter, requireUser, checkOrigin, parseCookies, sameOrigin, COOKIE } from './auth.ts';
import { FolderStore, MAX_FOLDER_DEPTH } from './folders.ts';
import type { Folder } from './folders.ts';
import { OrgStore } from './org.ts';
import { Access, atLeast } from './access.ts';
import type { Grant, Role, Who } from './access.ts';
import { adminRouter } from './admin.ts';
import { SettingsStore } from './settings.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

type Logger = Pick<Console, 'log' | 'warn' | 'error'>;

export interface ServerOptions {
  dataDir?: string;
  webDir?: string;
  webdav?: WebDav | null;
  /** 편집이 멈춘 뒤 저장까지 기다리는 시간(ms) */
  debounce?: number;
  /** 편집이 계속되어도 이 시간(ms)이 지나면 저장 */
  maxDebounce?: number;
  /** 누구나 스스로 가입할 수 있는지 (기본: 환경변수 SIGNUP 이 closed 가 아니면 가능) */
  signup?: boolean;
  /** HTTPS 에서만 로그인 쿠키를 보낸다 (기본: HTTPS 로 서비스하거나 환경변수 COOKIE_SECURE=1 이면) */
  secureCookie?: boolean;
  /**
   * HTTPS 인증서·개인 키 (PEM). 주면 HTTPS(와 wss) 로만 서비스한다.
   * 기본: 환경변수 TLS_CERT_FILE, TLS_KEY_FILE 의 파일
   */
  tls?: { cert: string | Buffer; key: string | Buffer } | null;
  /** HTTPS 일 때 이 포트로 들어온 HTTP 요청을 HTTPS 로 넘긴다 (기본: 환경변수 HTTP_REDIRECT_PORT) */
  httpRedirectPort?: number | null;
  /**
   * 새 한글 문서의 기본 글꼴 (기본: 본문 KoPubWorld바탕체 Medium, 쪽 번호·머리말 맑은 고딕).
   * 환경변수 HWP_FONT_BATANG, HWP_FONT_DOTUM 으로 바꿀 수 있습니다.
   */
  hwpFonts?: HwpFonts;
  log?: Logger;
}

/** 환경변수의 인증서 파일을 읽는다. */
function tlsFromEnv(env: NodeJS.ProcessEnv = process.env): ServerOptions['tls'] {
  if (!env.TLS_CERT_FILE && !env.TLS_KEY_FILE) return null;
  if (!env.TLS_CERT_FILE || !env.TLS_KEY_FILE) throw new Error('TLS_CERT_FILE 과 TLS_KEY_FILE 을 함께 지정하세요.');
  return { cert: readFileSync(env.TLS_CERT_FILE), key: readFileSync(env.TLS_KEY_FILE) };
}

export interface CoeditServer {
  app: express.Express;
  server: Server;
  store: Store;
  users: UserStore;
  folders: FolderStore;
  org: OrgStore;
  settings: SettingsStore;
  access: Access;
  /** 보관 기간이 지난 임시 문서를 지금 지운다 (지운 문서 id) */
  purgeExpired(now?: number): Promise<string[]>;
  readonly redirectPort: number | null;
  listen(port?: number, host?: string): Promise<number>;
  close(): Promise<void>;
}

/** 실시간 접속마다 붙는 정보 */
interface ConnContext {
  userId: string;
  readOnly: boolean;
}

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const MIME: Record<DocKind, string> = {
  hwpx: 'application/hwp+zip',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** 올린 파일의 종류를 알아낸다. */
function detectKind(bytes: Uint8Array, filename: string): DocKind {
  if (/\.xls$/i.test(filename)) throw new UserError('예전 엑셀 형식(.xls)은 열 수 없습니다. 엑셀에서 .xlsx 로 저장한 뒤 올리세요.');
  if (/\.(csv|ods|xlsm|xlsb)$/i.test(filename)) throw new UserError('XLSX 파일만 올릴 수 있습니다.');
  // zip 이면서 xl/workbook.xml 이 있으면 XLSX
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try {
      const names = Object.keys(unzipSync(bytes, { filter: (f) => f.name === 'xl/workbook.xml' }));
      if (names.length) return 'xlsx';
    } catch {
      /* zip 이 아니면 한글 문서로 본다 */
    }
  }
  return 'hwpx';
}

const DAY = 86400_000;

export async function createServer({
  dataDir = process.env.DATA_DIR || path.join(here, '..', 'data'),
  webDir = path.join(here, '..', 'dist', 'web'),
  webdav = webdavFromEnv(),
  debounce = 2000,
  maxDebounce = 10000,
  signup = process.env.SIGNUP !== 'closed',
  tls = tlsFromEnv(),
  secureCookie = process.env.COOKIE_SECURE === '1' || !!tls,
  httpRedirectPort = process.env.HTTP_REDIRECT_PORT ? Number(process.env.HTTP_REDIRECT_PORT) : null,
  hwpFonts = {
    batang: process.env.HWP_FONT_BATANG?.trim() || DEFAULT_HWP_FONTS.batang,
    dotum: process.env.HWP_FONT_DOTUM?.trim() || DEFAULT_HWP_FONTS.dotum,
  },
  log = console,
}: ServerOptions = {}): Promise<CoeditServer> {
  await initRhwp();
  const store = new Store(dataDir);
  const users = new UserStore(dataDir);
  const folders = new FolderStore(dataDir);
  const org = new OrgStore(dataDir);
  const settings = new SettingsStore(dataDir);
  const access = new Access(folders, org, users);

  // XLSX 해석 결과는 문서마다 한 번만 읽는다.
  const models = new Map<string, WorkbookModel>();
  async function modelOf(id: string): Promise<WorkbookModel | null> {
    const hit = models.get(id);
    if (hit) return hit;
    const json = await store.modelJson(id);
    if (!json) return null;
    const m = JSON.parse(json) as WorkbookModel;
    models.set(id, m);
    return m;
  }

  // 사람마다 마지막으로 고친 시각. 고칠 때마다 여기에 적고, 저장할 때 문서 정보에 함께 기록한다.
  const recentEdits = new Map<string, Map<string, string>>();
  function noteEdit(docId: string, userId: string): void {
    let m = recentEdits.get(docId);
    if (!m) recentEdits.set(docId, (m = new Map()));
    m.set(userId, new Date().toISOString());
  }
  function takeEdits(docId: string): Record<string, string> {
    const m = recentEdits.get(docId);
    recentEdits.delete(docId);
    return m ? Object.fromEntries(m) : {};
  }
  /** 기록된 것과 아직 기록하지 않은 것을 합친 마지막 수정 시각 */
  const lastEditsOf = (meta: DocMeta): Record<string, string> => ({ ...meta.lastEdits, ...Object.fromEntries(recentEdits.get(meta.id) ?? []) });

  /** 편집 권한이 있어도 「수정완료」를 누른 사람은 취소 전까지 보기 전용으로 연다. */
  const readOnlyFor = (meta: DocMeta, role: Role, userId: string): boolean => role === 'view' || (role === 'edit' && !!meta.done?.[userId]);

  /**
   * 보관 기간이 지난 임시 문서(계속 저장을 고르지 않은 문서)를 지운다.
   * 기준은 마지막 수정 시각이고, 지금 누가 열어 둔 문서는 다음 차례로 미룬다. 지운 문서 id 를 돌려준다.
   */
  async function purgeExpired(now = Date.now()): Promise<string[]> {
    const { retentionDays } = await settings.get();
    if (!retentionDays) return [];
    const gone: string[] = [];
    for (const m of await store.list()) {
      if (m.keep || now - Date.parse(m.updatedAt) < retentionDays * DAY) continue;
      if (hocuspocus.documents.get(m.id)?.getConnectionsCount()) continue;
      models.delete(m.id);
      recentEdits.delete(m.id);
      await store.remove(m.id);
      gone.push(m.id);
      log.log(`[자동 삭제] ${m.id} "${m.title}" — 마지막 수정 ${m.updatedAt}, 보관 기간 ${retentionDays}일`);
    }
    return gone;
  }

  // Y 상태와 저장본을 기록한다. 문서가 열려 있으면 살아 있는 Y 문서를 쓴다.
  async function persist(id: string, ydoc: Y.Doc): Promise<Uint8Array | null> {
    const meta = await store.meta(id);
    const base = await store.base(id);
    if (!meta || !base) return null;
    await store.saveYdoc(id, Y.encodeStateAsUpdate(ydoc));
    const save: SaveStatus = { at: new Date().toISOString(), ok: true, diffs: 0, webdav: null };
    let bytes: Uint8Array | null = null;
    try {
      let out: { bytes: Uint8Array; diffs: unknown[] };
      if (meta.kind === 'xlsx') {
        const model = await modelOf(id);
        if (!model) throw new Error('XLSX 해석 결과가 없습니다.');
        out = renderXlsx(base, model, ydoc);
      } else {
        out = renderHwpx(base, ydoc);
      }
      bytes = out.bytes;
      save.diffs = out.diffs.length;
      save.ok = out.diffs.length === 0;
      if (out.diffs.length) log.warn(`[저장 검사] ${id}: 불일치 ${out.diffs.length}건`, out.diffs.slice(0, 3));
      await store.saveFile(id, meta.kind, bytes);
    } catch (e) {
      save.ok = false;
      save.error = errorMessage(e);
      log.error(`[저장 실패] ${id}:`, e);
    }
    const updated = await store.updateMeta(id, { updatedAt: save.at, save, lastEdits: { ...meta.lastEdits, ...takeEdits(id) } });
    if (bytes && webdav && updated) {
      try {
        save.webdav = await webdav.put(updated, bytes);
      } catch (e) {
        save.webdav = errorMessage(e);
        log.warn(`[WebDAV] ${id}:`, save.webdav);
      }
      await store.updateMeta(id, { save });
    }
    return bytes;
  }

  /**
   * 열려 있는 모든 실시간 연결의 권한을 다시 검사한다 (권한·조직·계정이 바뀐 뒤).
   * 권한이 없어졌으면 끊고(Forbidden), 편집↔보기가 바뀌었으면 끊어서 새 권한으로 다시 열게 한다(RoleChanged).
   */
  async function recheck(): Promise<void> {
    for (const [id, doc] of hocuspocus.documents) {
      const meta = await store.meta(id);
      for (const conn of doc.getConnections()) {
        const ctx = conn.context as ConnContext | undefined;
        const role = meta && ctx ? await access.docRole(meta, await access.who(ctx.userId)) : null;
        if (!role) conn.close({ code: 4403, reason: 'Forbidden' });
        else if (readOnlyFor(meta!, role, ctx!.userId) !== ctx!.readOnly) conn.close({ code: 4409, reason: 'RoleChanged' });
      }
    }
  }

  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY);
  // 보안 머리글. HTTPS 로 들어온 요청에는 앞으로도 HTTPS 로만 오라고 알린다(HSTS).
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy':
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    });
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.use('/api', checkOrigin);
  app.use('/api/auth', authRouter({ users, org, settings, signup, secureCookie }));

  const api = express.Router();
  api.use(requireUser(users));
  const asyncRoute =
    (fn: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response, next: NextFunction): void => {
      fn(req, res).catch(next);
    };
  const notFound = (res: Response, what = '문서를'): void => {
    res.status(404).json({ error: `${what} 찾을 수 없습니다.` });
  };
  const me = (req: Request): User => req.user!;
  const whoOf = (req: Request): Promise<Who> => access.who(me(req));

  // ── 화면에 보낼 모양 ──
  const personView = async (u: User): Promise<object> => ({
    id: u.id,
    username: u.username,
    name: u.name,
    title: u.title,
    dept: u.deptId ? await org.pathName(u.deptId) : '',
  });

  async function grantsView(grants: Grant[]): Promise<object[]> {
    const people = new Map((await users.getMany(grants.filter((g) => g.type === 'user').map((g) => g.id))).map((u) => [u.id, u]));
    const out: object[] = [];
    for (const g of grants) {
      if (g.type === 'user') {
        const u = people.get(g.id);
        if (u) out.push({ ...g, name: u.name, sub: u.username, active: u.active });
      } else {
        const d = await org.get(g.id);
        if (d) out.push({ ...g, name: d.name, sub: await org.pathName(d.id) });
      }
    }
    return out;
  }

  async function folderPath(folderId: string | null): Promise<{ id: string; name: string }[]> {
    return (await folders.chain(folderId)).reverse().map((f) => ({ id: f.id, name: f.name }));
  }

  async function docView(full: DocMeta, role: Role, userId: string): Promise<object> {
    const { done, lastEdits, ...meta } = full;
    void lastEdits;
    const { retentionDays } = await settings.get();
    const owner = await users.get(meta.owner);
    const folder = await folders.get(meta.folderId);
    return {
      ...meta,
      role,
      // 나의 「수정완료」 시각. 편집 권한을 받은 사람만 누를 수 있다(올린 사람은 아님).
      myDone: role === 'edit' ? (done?.[userId] ?? null) : null,
      canComplete: role === 'edit',
      // 계속 저장하지 않는 문서가 자동으로 지워질 시각 (자동 삭제를 끄면 null)
      expiresAt: meta.keep || !retentionDays ? null : new Date(Date.parse(meta.updatedAt) + retentionDays * DAY).toISOString(),
      ownerUser: owner ? await personView(owner) : null,
      shares: await grantsView(meta.shares),
      folder: folder ? { id: folder.id, name: folder.name } : null,
      path: await folderPath(meta.folderId),
    };
  }

  async function folderView(f: Folder, role: Role, docCount: number): Promise<object> {
    const owner = await users.get(f.owner);
    const chain = await folders.chain(f.id);
    return {
      id: f.id,
      name: f.name,
      parentId: f.parentId,
      depth: chain.length,
      canAddChild: chain.length < MAX_FOLDER_DEPTH && atLeast(role, 'edit'),
      owner: f.owner,
      role,
      ownerUser: owner ? await personView(owner) : null,
      grants: await grantsView(f.grants),
      path: chain.reverse().map((x) => ({ id: x.id, name: x.name })),
      docCount,
      createdAt: f.createdAt,
    };
  }

  /** 경로의 문서를 읽고 권한을 확인한다. 권한이 없으면 문서가 없는 것처럼 답한다. */
  async function docFor(req: Request, res: Response, need: Role = 'view'): Promise<{ meta: DocMeta; role: Role } | null> {
    const id = String(req.params.id);
    const meta = Store.isId(id) ? await store.meta(id) : null;
    const role = meta ? await access.docRole(meta, await whoOf(req)) : null;
    if (!meta || !role) {
      notFound(res);
      return null;
    }
    if (!atLeast(role, need)) {
      res.status(403).json({ error: need === 'owner' ? '문서를 올린 사람만 할 수 있습니다.' : '편집 권한이 없습니다.' });
      return null;
    }
    return { meta, role };
  }

  /** 경로의 폴더를 읽고 권한을 확인한다. */
  async function folderFor(req: Request, res: Response, need: Role = 'view'): Promise<{ folder: Folder; role: Role } | null> {
    const folder = await folders.get(String(req.params.fid));
    const role = folder ? await access.folderRole(folder.id, await whoOf(req)) : null;
    if (!folder || !role) {
      notFound(res, '폴더를');
      return null;
    }
    if (!atLeast(role, need)) {
      res.status(403).json({ error: need === 'owner' ? '폴더를 만든 사람(또는 상위 폴더를 만든 사람)만 할 수 있습니다.' : '이 폴더의 편집 권한이 없습니다.' });
      return null;
    }
    return { folder, role };
  }

  // ── 사람·부서 찾기 (권한 줄 때) ──
  api.get('/people', asyncRoute(async (req, res) => {
    const q = String(req.query.q ?? '').slice(0, 50);
    const found = (await users.search(q)).filter((u) => u.id !== me(req).id);
    const depts = await org.search(q);
    res.json({
      users: await Promise.all(found.map(personView)),
      depts: await Promise.all(depts.map(async (d) => ({ id: d.id, name: d.name, path: await org.pathName(d.id) }))),
    });
  }));

  // 아이디 여러 개로 한꺼번에 찾기 (공유할 때 "ID1, ID2, ID3")
  api.get('/people/lookup', asyncRoute(async (req, res) => {
    const ids = [...new Set(String(req.query.ids ?? '').split(/[,\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))].slice(0, 200);
    const all = await users.list();
    const found: object[] = [];
    const missing: string[] = [];
    for (const id of ids) {
      const u = all.find((x) => x.username === id && x.active && !x.pending);
      if (u) found.push(await personView(u));
      else missing.push(id);
    }
    res.json({ users: found, missing });
  }));

  // ── 문서 ──

  // 문서 목록. ?folder=<폴더 id> 면 그 폴더만, ?folder=none 이면 폴더에 넣지 않은 것만.
  api.get('/docs', asyncRoute(async (req, res) => {
    const who = await whoOf(req);
    const filter = typeof req.query.folder === 'string' ? req.query.folder : '';
    const out: object[] = [];
    for (const m of await store.list()) {
      if (filter === 'none' && m.folderId && (await access.folderRole(m.folderId, who))) continue;
      if (filter && filter !== 'none' && m.folderId !== filter) continue;
      const role = await access.docRole(m, who);
      if (role) out.push(await docView(m, role, who.id));
    }
    res.json(out);
  }));

  // 문서 만들기: 본문에 파일 바이트를 실어 보내면 그 문서로, 비어 있으면 ?kind= 의 빈 문서로 시작한다.
  api.post('/docs', express.raw({ type: () => true, limit: '100mb' }), asyncRoute(async (req, res) => {
    const filename = String(req.query.filename || '').slice(0, 200);
    let folderId: string | null = null;
    if (req.query.folder) {
      const f = await folders.get(String(req.query.folder));
      const role = f ? await access.folderRole(f.id, await whoOf(req)) : null;
      if (!f || !role) return notFound(res, '폴더를');
      if (!atLeast(role, 'edit')) {
        res.status(403).json({ error: '이 폴더에 문서를 올릴 권한이 없습니다(보기 권한).' });
        return;
      }
      folderId = f.id;
    }
    const body: unknown = req.body;
    const uploaded = Buffer.isBuffer(body) && body.length ? new Uint8Array(body) : null;
    let kind: DocKind;
    try {
      kind = uploaded ? detectKind(uploaded, filename) : req.query.kind === 'xlsx' ? 'xlsx' : 'hwpx';
    } catch (e) {
      res.status(400).json({ error: errorMessage(e) });
      return;
    }
    const base = uploaded ?? (kind === 'xlsx' ? blankXlsx() : blankHwpx(hwpFonts));
    let title = String(req.query.title || '').trim().slice(0, 200);
    if (!title) title = filename.replace(/\.(hwpx?|hml|xlsx)$/i, '') || (kind === 'xlsx' ? '새 통합 문서' : '새 문서');

    const ydoc = new Y.Doc();
    let model: WorkbookModel | undefined;
    try {
      if (kind === 'xlsx') {
        model = parseXlsx(base);
      } else {
        const hwp = openDocument(base);
        try {
          seedYDoc(ydoc, hwp);
        } finally {
          hwp.free();
        }
      }
    } catch (e) {
      res.status(400).json({ error: `문서를 열 수 없습니다: ${errorMessage(e)}` });
      return;
    }
    const keep = req.query.keep === '1' || req.query.keep === 'true';
    const meta = await store.create({ kind, title, filename, owner: me(req).id, folderId, keep, base, ydocUpdate: Y.encodeStateAsUpdate(ydoc), model });
    if (model) models.set(meta.id, model);
    res.status(201).json(await docView(meta, 'owner', me(req).id));
  }));

  api.get('/docs/:id', asyncRoute(async (req, res) => {
    const d = await docFor(req, res);
    if (!d) return;
    res.json({ ...(await docView(d.meta, d.role, me(req).id)), versions: await store.versions(d.meta.id) });
  }));

  // 계속 저장 켜기/끄기 (올린 사람). 끄면 관리자가 정한 보관 기간이 지나면 자동으로 지워진다.
  api.put('/docs/:id/keep', express.json(), asyncRoute(async (req, res) => {
    const d = await docFor(req, res, 'owner');
    if (!d) return;
    const keep = (req.body as { keep?: unknown } | undefined)?.keep;
    if (typeof keep !== 'boolean') {
      res.status(400).json({ error: 'keep 은 true 나 false 여야 합니다.' });
      return;
    }
    const updated = await store.updateMeta(d.meta.id, { keep });
    res.json(await docView(updated!, d.role, me(req).id));
  }));

  // 화면에 필요한 서버 설정
  api.get('/config', asyncRoute(async (req, res) => {
    const { retentionDays } = await settings.get();
    res.json({ retentionDays });
  }));

  // 수정완료 / 완료 취소: 편집 권한을 받은 사람이 자기 몫의 편집을 마쳤다고 알린다.
  // 완료하면 취소하기 전까지 그 사람에게는 보기 전용으로 열린다.
  api.put('/docs/:id/done', express.json(), asyncRoute(async (req, res) => {
    const d = await docFor(req, res, 'edit');
    if (!d) return;
    if (d.role !== 'edit') {
      res.status(400).json({ error: '수정완료는 편집 권한을 받은 사람이 누릅니다. 올린 사람은 「현황」에서 확인하세요.' });
      return;
    }
    const want = (req.body as { done?: unknown } | undefined)?.done === true;
    const uid = me(req).id;
    // 다른 사람이 방금 바꾼 것을 덮어쓰지 않도록 최신 정보를 읽어 고친다.
    const cur = (await store.meta(d.meta.id))!;
    const done = { ...cur.done };
    if (want) done[uid] ??= new Date().toISOString();
    else delete done[uid];
    const updated = await store.updateMeta(d.meta.id, { done });
    await recheck(); // 열어 둔 화면을 보기 전용(또는 다시 편집)으로 연다
    res.json(await docView(updated!, d.role, uid));
  }));

  // 현황: 이 문서의 편집 권한이 있는 사람(문서·폴더·부서로 받은 사람, 올린 사람 제외)과
  // 각자의 수정완료 여부, 최종 수정 시간
  api.get('/docs/:id/status', asyncRoute(async (req, res) => {
    const d = await docFor(req, res);
    if (!d) return;
    const meta = d.meta;
    const edits = lastEditsOf(meta);
    const rows: object[] = [];
    for (const u of await users.list()) {
      if (!u.active || u.pending || u.id === meta.owner) continue;
      if ((await access.docRole(meta, await access.who(u))) !== 'edit') continue;
      rows.push({
        id: u.id,
        username: u.username,
        name: u.name,
        title: u.title,
        dept: u.deptId ? await org.pathName(u.deptId) : '',
        done: meta.done?.[u.id] ?? null,
        lastEdit: edits[u.id] ?? null,
      });
    }
    const owner = await users.get(meta.owner);
    res.json({
      owner: owner ? { name: owner.name, username: owner.username, lastEdit: edits[owner.id] ?? null } : null,
      editors: rows.sort((a, b) => (a as { name: string }).name.localeCompare((b as { name: string }).name, 'ko')),
    });
  }));

  api.patch('/docs/:id', express.json(), asyncRoute(async (req, res) => {
    const d = await docFor(req, res, 'owner');
    if (!d) return;
    const body = req.body as { title?: unknown } | undefined;
    const title = String(body?.title || '').trim().slice(0, 200);
    if (!title) {
      res.status(400).json({ error: '제목이 비어 있습니다.' });
      return;
    }
    const updated = await store.updateMeta(d.meta.id, { title });
    res.json(await docView(updated!, d.role, me(req).id));
  }));

  // 문서 권한: 올린 사람이 사람·부서별 편집/보기 권한 목록을 통째로 정한다.
  api.put('/docs/:id/shares', express.json(), asyncRoute(async (req, res) => {
    const d = await docFor(req, res, 'owner');
    if (!d) return;
    const shares = await access.cleanGrants((req.body as { grants?: unknown } | undefined)?.grants, [d.meta.owner]);
    const updated = await store.updateMeta(d.meta.id, { shares });
    await recheck();
    res.json(await docView(updated!, d.role, me(req).id));
  }));

  // 문서를 폴더에 넣거나 꺼낸다. 문서를 올린 사람이, 편집 권한이 있는 폴더로만 옮길 수 있다.
  api.put('/docs/:id/folder', express.json(), asyncRoute(async (req, res) => {
    const d = await docFor(req, res, 'owner');
    if (!d) return;
    const body = req.body as { folderId?: unknown } | undefined;
    let folderId: string | null = null;
    if (body?.folderId) {
      const f = await folders.get(String(body.folderId));
      const role = f ? await access.folderRole(f.id, await whoOf(req)) : null;
      if (!f || !role) return notFound(res, '폴더를');
      if (!atLeast(role, 'edit')) {
        res.status(403).json({ error: '이 폴더에 문서를 넣을 권한이 없습니다(보기 권한).' });
        return;
      }
      folderId = f.id;
    }
    const updated = await store.updateMeta(d.meta.id, { folderId });
    await recheck();
    res.json(await docView(updated!, d.role, me(req).id));
  }));

  api.delete('/docs/:id', asyncRoute(async (req, res) => {
    const d = await docFor(req, res, 'owner');
    if (!d) return;
    for (const conn of hocuspocus.documents.get(d.meta.id)?.getConnections() ?? []) conn.close({ code: 4403, reason: 'Forbidden' });
    models.delete(d.meta.id);
    await store.remove(d.meta.id);
    res.status(204).end();
  }));

  api.get('/docs/:id/base', asyncRoute(async (req, res) => {
    const d = await docFor(req, res);
    if (!d) return;
    const bytes = await store.base(d.meta.id);
    if (!bytes) return notFound(res);
    res.set('Cache-Control', 'private, max-age=31536000, immutable');
    res.type('application/octet-stream').send(Buffer.from(bytes));
  }));

  api.get('/docs/:id/model', asyncRoute(async (req, res) => {
    const d = await docFor(req, res);
    if (!d) return;
    const json = d.meta.kind === 'xlsx' ? await store.modelJson(d.meta.id) : null;
    if (!json) return notFound(res, 'XLSX 정보를');
    res.set('Cache-Control', 'private, max-age=31536000, immutable');
    res.type('application/json').send(json);
  }));

  const sendFile = (res: Response, kind: DocKind, title: string, bytes: Uint8Array): void => {
    res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(title)}.${kind}`);
    res.set('Cache-Control', 'no-store');
    res.type(MIME[kind]).send(Buffer.from(bytes));
  };

  // 지금 상태를 파일로 내려받는다 (보기 권한도 가능).
  api.get('/docs/:id/export', asyncRoute(async (req, res) => {
    const d = await docFor(req, res);
    if (!d) return;
    let ydoc: Y.Doc | undefined = hocuspocus.documents.get(d.meta.id);
    if (!ydoc) {
      const update = await store.ydoc(d.meta.id);
      if (!update) return notFound(res);
      ydoc = new Y.Doc();
      Y.applyUpdate(ydoc, update);
    }
    const bytes = await persist(d.meta.id, ydoc);
    if (!bytes) {
      res.status(500).json({ error: '파일을 만들지 못했습니다.' });
      return;
    }
    sendFile(res, d.meta.kind, d.meta.title, bytes);
  }));

  api.get('/docs/:id/versions/:name', asyncRoute(async (req, res) => {
    const d = await docFor(req, res);
    if (!d) return;
    const name = String(req.params.name);
    const bytes = await store.version(d.meta.id, name);
    if (!bytes) return notFound(res, '저장본을');
    sendFile(res, d.meta.kind, `${d.meta.title} ${name.replace(/\.(hwpx|xlsx)$/, '')}`, bytes);
  }));

  // ── 업무 폴더 (최대 3단계) ──

  // 내가 볼 수 있는 모든 폴더 (위 폴더 권한을 받으면 아래 폴더도 보인다)
  api.get('/folders', asyncRoute(async (req, res) => {
    const who = await whoOf(req);
    const docs = await store.list();
    const out: object[] = [];
    for (const f of await folders.all()) {
      const role = await access.folderRole(f.id, who);
      if (role) out.push(await folderView(f, role, docs.filter((d) => d.folderId === f.id).length));
    }
    res.json(out);
  }));

  api.post('/folders', express.json(), asyncRoute(async (req, res) => {
    const body = req.body as { name?: unknown; parentId?: unknown } | undefined;
    let parentId: string | null = null;
    if (body?.parentId) {
      const p = await folders.get(String(body.parentId));
      const role = p ? await access.folderRole(p.id, await whoOf(req)) : null;
      if (!p || !role) return notFound(res, '상위 폴더를');
      if (!atLeast(role, 'edit')) {
        res.status(403).json({ error: '이 폴더 안에 폴더를 만들 권한이 없습니다(보기 권한).' });
        return;
      }
      parentId = p.id;
    }
    const f = await folders.create(String(body?.name ?? ''), me(req).id, parentId);
    res.status(201).json(await folderView(f, 'owner', 0));
  }));

  const docCount = async (fid: string): Promise<number> => (await store.list()).filter((d) => d.folderId === fid).length;

  api.get('/folders/:fid', asyncRoute(async (req, res) => {
    const f = await folderFor(req, res);
    if (!f) return;
    res.json(await folderView(f.folder, f.role, await docCount(f.folder.id)));
  }));

  api.patch('/folders/:fid', express.json(), asyncRoute(async (req, res) => {
    const f = await folderFor(req, res, 'owner');
    if (!f) return;
    const body = req.body as { name?: unknown } | undefined;
    const updated = await folders.update(f.folder.id, { name: String(body?.name ?? '') });
    res.json(await folderView(updated, f.role, await docCount(f.folder.id)));
  }));

  // 폴더 권한: 사람·부서별 편집/보기 권한 목록을 통째로 정한다. 아래 폴더와 문서에도 그대로 간다.
  api.put('/folders/:fid/grants', express.json(), asyncRoute(async (req, res) => {
    const f = await folderFor(req, res, 'owner');
    if (!f) return;
    const grants = await access.cleanGrants((req.body as { grants?: unknown } | undefined)?.grants, [f.folder.owner]);
    const updated = await folders.update(f.folder.id, { grants });
    await recheck();
    res.json(await folderView(updated, f.role, await docCount(f.folder.id)));
  }));

  // 폴더 지우기: 하위 폴더도 함께 지우고, 안의 문서는 지운 폴더의 상위 폴더(맨 위면 폴더 밖)로 옮긴다.
  api.delete('/folders/:fid', asyncRoute(async (req, res) => {
    const f = await folderFor(req, res, 'owner');
    if (!f) return;
    const gone = await folders.removeTree(f.folder.id);
    for (const m of await store.list()) {
      if (m.folderId && gone.has(m.folderId)) await store.updateMeta(m.id, { folderId: f.folder.parentId });
    }
    await recheck();
    res.status(204).end();
  }));

  // ── 조직도 (누구나 볼 수 있음, 고치기는 관리자) ──
  api.get('/org', asyncRoute(async (req, res) => {
    res.json(await org.list());
  }));

  api.use('/admin', adminRouter({ users, org, folders, store, settings, signup, purgeExpired, recheck }));

  app.use('/api', api);
  app.use('/api', (req, res) => {
    res.status(404).json({ error: '없는 API 입니다.' });
  });

  if (existsSync(webDir)) {
    app.use(express.static(webDir, { index: 'index.html' }));
    app.use((req, res, next) => {
      if (req.method !== 'GET') return next();
      res.sendFile(path.join(webDir, 'index.html'));
    });
  }

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    if (err instanceof UserError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    log.error(err);
    const e = err as { status?: number; type?: string };
    res.status(e.status || 500).json({ error: e.type === 'entity.too.large' ? '파일이 너무 큽니다.' : '서버 오류' });
  });

  const server = new Server({
    quiet: true,
    stopOnSignals: false,
    debounce,
    maxDebounce,

    // 로그인 쿠키로 사람을 확인하고 그 문서의 권한을 본다. 보기 권한이면 읽기 전용으로 연다.
    async onAuthenticate({ documentName, requestHeaders, connectionConfig }): Promise<ConnContext> {
      if (!sameOrigin(requestHeaders.get('origin'), requestHeaders.get('host'))) throw new Error('Forbidden');
      const user = await users.userForToken(parseCookies(requestHeaders.get('cookie'))[COOKIE]);
      const meta = user && Store.isId(documentName) ? await store.meta(documentName) : null;
      const role = user && meta ? await access.docRole(meta, await access.who(user)) : null;
      if (!user || !role) throw new Error('Forbidden');
      const readOnly = readOnlyFor(meta!, role, user.id);
      connectionConfig.readOnly = readOnly;
      return { userId: user.id, readOnly };
    },

    async onLoadDocument({ documentName, document }) {
      const update = Store.isId(documentName) ? await store.ydoc(documentName) : null;
      if (!update) throw new Error('문서를 찾을 수 없습니다.');
      Y.applyUpdate(document, update);
      // 예전 판(표 칸을 칸 번호로 가리키던 때)에 만든 한글 문서는 행·열 id 방식으로 바꾼다.
      if (needsUpgrade(document)) {
        const base = await store.base(documentName);
        if (base) {
          const hwp = openDocument(base);
          try {
            if (upgradeTables(document, hwp)) log.log(`[변환] ${documentName}: 표 칸 열쇠를 새 방식으로 바꿨습니다.`);
          } finally {
            hwp.free();
          }
        }
      }
      return document;
    },

    // 누가 언제 고쳤는지 적는다 (현황의 「최종 수정 시간」).
    async onChange({ documentName, context }) {
      const ctx = context as ConnContext | undefined;
      if (ctx?.userId && !ctx.readOnly) noteEdit(documentName, ctx.userId);
    },

    async onStoreDocument({ documentName, document }) {
      await persist(documentName, document);
    },

    // 일반 HTTP 요청은 Express 가 처리한다. (거절해야 Hocuspocus 기본 응답이 나가지 않는다.)
    onRequest({ request, response }) {
      return new Promise<void>((resolve, reject) => {
        app(request, response);
        reject();
      });
    },
  });
  const hocuspocus = server.hocuspocus;

  // HTTPS: Hocuspocus 가 만든 HTTP 서버 대신 같은 처리기를 단 HTTPS 서버를 쓴다 (WebSocket 도 wss 가 된다).
  if (tls) {
    const secure = https.createServer({ cert: tls.cert, key: tls.key }, server.requestHandler);
    for (const listener of server.httpServer.listeners('upgrade')) secure.on('upgrade', listener as (...args: unknown[]) => void);
    server.httpServer = secure as unknown as http.Server;
  }
  let redirect: http.Server | null = null;

  // 한 시간마다(그리고 시작할 때) 보관 기간이 지난 임시 문서를 지운다.
  const purge = (): void => void purgeExpired().catch((e: unknown) => log.error('[자동 삭제]', e));
  const purgeTimer = setInterval(purge, 60 * 60_000);
  purgeTimer.unref();
  setTimeout(purge, 5_000).unref();

  return {
    app,
    server,
    store,
    users,
    folders,
    org,
    settings,
    access,
    async listen(port = Number(process.env.PORT) || 8787, host = process.env.HOST || '0.0.0.0') {
      server.configuration.address = host;
      // listen(0) 은 0 을 무시하므로 설정에 직접 넣는다 (0 = 빈 포트 자동 선택).
      server.configuration.port = port;
      await server.listen();
      const actual = (server.httpServer.address() as AddressInfo).port;
      // HTTP 로 들어오면 같은 주소의 HTTPS 로 넘긴다.
      if (tls && httpRedirectPort !== null && httpRedirectPort !== undefined) {
        redirect = http.createServer((req, res) => {
          const hostname = (req.headers.host ?? 'localhost').replace(/:\d+$/, '');
          const target = `https://${hostname}${actual === 443 ? '' : `:${actual}`}${req.url ?? '/'}`;
          res.writeHead(301, { Location: target }).end();
        });
        await new Promise<void>((resolve) => redirect!.listen(httpRedirectPort, host, resolve));
      }
      return actual;
    },
    /** HTTP→HTTPS 넘김 서버의 포트 (없으면 null) */
    get redirectPort(): number | null {
      return redirect ? (redirect.address() as AddressInfo).port : null;
    },
    purgeExpired,
    async close() {
      clearInterval(purgeTimer);
      hocuspocus.flushPendingStores();
      redirect?.close();
      await server.destroy();
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const srv = await createServer();
  const port = await srv.listen();
  const secure = !!process.env.TLS_CERT_FILE;
  console.log(`동시편집 서버: ${secure ? 'https' : 'http'}://localhost:${port}`);
  if (!secure) console.log('HTTPS 로 서비스하려면 TLS_CERT_FILE·TLS_KEY_FILE 을 지정하세요 (README 참고).');
  if ((await srv.users.count()) === 0) {
    console.log('아직 계정이 없습니다. 화면에서 가입하면 첫 계정이 관리자가 됩니다. 또는 `node scripts/users.ts add <사번> <이름> <암호> --admin`');
  }
  const stop = async (): Promise<void> => {
    await srv.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

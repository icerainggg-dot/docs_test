// 관리자가 화면에서 바꾸는 서버 설정.
//   <DATA_DIR>/settings.json

import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

export interface Settings {
  /** 켜면 스스로 가입한 계정은 관리자가 승인해야 로그인할 수 있다 */
  signupApproval: boolean;
  /**
   * 「계속 저장」을 고르지 않은 문서를 마지막 수정 뒤 며칠 지나면 지우는지. 0 이면 자동 삭제하지 않는다.
   */
  retentionDays: number;
}

export const MAX_RETENTION_DAYS = 3650;
const DEFAULTS: Settings = { signupApproval: false, retentionDays: 0 };

const cleanDays = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_RETENTION_DAYS ? v : null;

export class SettingsStore {
  private readonly file: string;
  private data: Settings = { ...DEFAULTS };
  private loaded: Promise<void> | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'settings.json');
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      await mkdir(path.dirname(this.file), { recursive: true });
      try {
        const raw = JSON.parse(await readFile(this.file, 'utf8')) as Partial<Settings>;
        this.data = { signupApproval: raw.signupApproval === true, retentionDays: cleanDays(raw.retentionDays) ?? DEFAULTS.retentionDays };
      } catch {
        this.data = { ...DEFAULTS };
      }
    })();
    return this.loaded;
  }

  async get(): Promise<Settings> {
    await this.load();
    return { ...this.data };
  }

  async update(patch: Partial<Settings>): Promise<Settings> {
    await this.load();
    if (typeof patch.signupApproval === 'boolean') this.data.signupApproval = patch.signupApproval;
    const days = cleanDays(patch.retentionDays);
    if (days !== null) this.data.retentionDays = days;
    const text = JSON.stringify(this.data, null, 2);
    this.writing = this.writing.then(async () => {
      const tmp = `${this.file}.${randomBytes(4).toString('hex')}.tmp`;
      await writeFile(tmp, text);
      await rename(tmp, this.file);
    });
    await this.writing;
    return { ...this.data };
  }
}

// 오픈소스 고지 파일 만들기: dist/web/third-party-licenses.txt
//
// 운영에 쓰는(devDependencies 가 아닌) 모든 패키지의 이름·판·라이선스와 라이선스 원문을 모읍니다.
// MIT·BSD·Apache-2.0 은 "저작권 표시와 라이선스 원문을 함께 둘 것"을 조건으로 하므로,
// 이 파일을 프로그램과 함께 배포·설치하면 그 조건을 채웁니다. `npm run build` 가 함께 만듭니다.

import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] ?? path.join(root, 'dist', 'web', 'third-party-licenses.txt');

interface LockEntry {
  version?: string;
  license?: string;
  dev?: boolean;
  link?: boolean;
}
const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')) as { packages: Record<string, LockEntry> };

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.(md|txt|markdown))?$|^licen[cs]e[-.]/i;
const rule = '='.repeat(78);

function licenseTexts(dir: string): string[] {
  return readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f) && statSync(path.join(dir, f)).isFile())
    .sort()
    .map((f) => readFileSync(path.join(dir, f), 'utf8').trim());
}

/** 디렉터리 아래의 글자 파일(.txt/.md/라이선스 이름)을 모두 — rHWP 의 notices/ 처럼 */
function walkTexts(dir: string, base = dir): Array<[string, string]> {
  const found: Array<[string, string]> = [];
  for (const f of readdirSync(dir).sort()) {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) found.push(...walkTexts(p, base));
    else if (/\.(txt|md)$/i.test(f) || /^(licen[cs]e|copying|notice)/i.test(f)) found.push([path.relative(base, p), readFileSync(p, 'utf8').trim()]);
  }
  return found;
}

/** 패키지 안에 함께 든 다른 프로젝트 코드 (패키지 자체 라이선스와 다른 것) */
const EMBEDDED: Record<string, string> = {
  'fast-formula-parser': `함께 든 ssf/ssf.js 는 SheetJS SSF 입니다 — Copyright (C) 2013-present SheetJS, Apache License 2.0.
Apache License 2.0 원문: https://www.apache.org/licenses/LICENSE-2.0 (chevrotain 항목에도 원문이 있습니다)`,
};

const sections: string[] = [];
const rows: string[] = [];
const entries = Object.entries(lock.packages)
  .filter(([p, e]) => p.startsWith('node_modules/') && !e.dev && !e.link)
  .map(([p, e]) => ({ dir: path.join(root, p), name: p.slice(p.lastIndexOf('node_modules/') + 'node_modules/'.length), e }))
  .sort((a, b) => a.name.localeCompare(b.name));

for (const { dir, name, e } of entries) {
  let license = e.license ?? '?';
  let texts: string[];
  try {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { license?: unknown; licenses?: Array<{ type: string }> };
    if (license === '?') license = typeof pkg.license === 'string' ? pkg.license : (pkg.licenses?.map((l) => l.type).join(' OR ') ?? '?');
    texts = licenseTexts(dir);
  } catch {
    continue; // 이 운영체제에서 설치되지 않는 선택 패키지
  }
  rows.push(`${name}@${e.version ?? '?'}  ${license}`);
  const parts = [`${rule}\n${name} ${e.version ?? ''} — ${license}\n${rule}`];
  parts.push(texts.length ? texts.join('\n\n---\n\n') : `(패키지에 라이선스 원문 파일이 없습니다. 라이선스: ${license})`);
  if (EMBEDDED[name]) parts.push(EMBEDDED[name]);
  if (name === '@rhwp/core') {
    for (const [rel, text] of walkTexts(path.join(dir, 'notices'))) parts.push(`--- notices/${rel} ---\n\n${text}`);
    parts.push('(notices/ 의 PDF 라이선스 문서 — 카페24 글꼴·해피니스 산스 — 는 node_modules/@rhwp/core/notices/assets/fonts/licenses/ 에 있습니다)');
  }
  sections.push(parts.join('\n\n'));
}

const head = `문서 동시편집 — 오픈소스 고지 (Third-Party Licenses)

본 제품은 한글과컴퓨터의 한/글 문서 파일(.hwp) 공개 문서를 참고하여 개발하였습니다.
"한글", "한컴", "HWP", "HWPX" 는 주식회사 한글과컴퓨터의 등록 상표입니다. 이 프로그램은 한글과컴퓨터와 관계가 없습니다.

이 프로그램은 아래 오픈소스를 씁니다. 각 라이선스 원문은 그 아래에 있습니다.

${rows.join('\n')}
`;

mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, `${head}\n${sections.join('\n\n\n')}\n`);
console.log(`오픈소스 고지: ${entries.length}개 패키지 → ${path.relative(root, out)}`);

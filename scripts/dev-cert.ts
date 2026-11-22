// 시험·내부망용 자체 서명 인증서를 만든다 (openssl 필요).
//   node scripts/dev-cert.ts [호스트 이름 또는 IP ...]
// certs/cert.pem, certs/key.pem 을 만든다. 실제 운영에는 기관 인증서를 쓰세요.
// 브라우저는 자체 서명 인증서에 경고를 띄우므로, 쓰는 PC 에 certs/cert.pem 을 신뢰하는 인증서로 등록해야 한다.

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const names = ['localhost', '127.0.0.1', ...process.argv.slice(2)];
const out = path.join(process.cwd(), 'certs');
mkdirSync(out, { recursive: true });

const isIp = (s: string): boolean => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) || s.includes(':');
const san = names.map((n) => (isIp(n) ? `IP:${n}` : `DNS:${n}`)).join(',');
const conf = path.join(tmpdir(), `coedit-cert-${process.pid}.cnf`);
writeFileSync(
  conf,
  `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=${names[names.length > 2 ? 2 : 0]}\n[ext]\nsubjectAltName=${san}\nbasicConstraints=critical,CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n`,
);
try {
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '825', '-keyout', path.join(out, 'key.pem'), '-out', path.join(out, 'cert.pem'), '-config', conf],
    { stdio: 'pipe' },
  );
} finally {
  rmSync(conf, { force: true });
}
console.log(`만들었습니다: certs/cert.pem, certs/key.pem (이름: ${names.join(', ')})`);
console.log('실행: TLS_CERT_FILE=certs/cert.pem TLS_KEY_FILE=certs/key.pem npm start');

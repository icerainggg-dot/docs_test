# 문서 동시편집 (HWPX·XLSX)

한글 문서(HWPX/HWP)와 엑셀 문서(XLSX)를 여러 사람이 브라우저에서 동시에 고치는 프로그램입니다.
문서를 올린 사람이 사람·부서에 편집/보기 권한을 주고, 업무(프로젝트)별 폴더(최대 3단계)에 준 권한은 그 안의 문서에 모두 적용됩니다.
관리자는 조직도와 구성원을 관리하며, 나중에 내부 SSO·인사 시스템과 맞출 수 있도록 동기화 API를 갖추고 있습니다.

```
브라우저 (편집기 + Yjs)  ⇄  동기화 서버 (Hocuspocus, 권한 확인)  →  저장 워커 (HWPX·XLSX 생성)  →  파일 저장소 / WebDAV(Nextcloud)
```

## 실행

Node.js 22.18 이상이 필요합니다. 소스는 TypeScript이며, 서버는 Node가 타입만 지우고 그대로 실행하므로 서버 쪽 빌드 단계가 없습니다.

```bash
npm install
npm run build     # 웹 화면 빌드 (dist/web)
npm start         # http://localhost:8787
```

처음 접속하면 로그인 화면이 나옵니다. 「계정이 없으면 가입하기」로 계정을 만드세요. **처음 만든 계정이 관리자**가 됩니다.
시험용 견본은 `samples/`에 있습니다: `시험서식.hwpx`(본문 문단과 2×2 표), `부서예산.xlsx`(서식·병합·수식·시트 두 개).

개발할 때는 `npm run dev` (서버 8787 + Vite 5173).
Docker: `docker build -t hwpx-coedit . && docker run -p 8787:8787 -v hwpx-data:/data hwpx-coedit`

| 환경변수 | 기본값 | 설명 |
|---|---|---|
| `PORT`, `HOST` | `8787`, `0.0.0.0` | 서버 주소 |
| `DATA_DIR` | `./data` | 계정·원본·편집 상태·저장본 위치 |
| `SIGNUP` | `open` | `closed`로 두면 스스로 가입할 수 없고, 관리자가 계정을 만듭니다 |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | 없음 | 인증서·개인 키(PEM) 파일. 지정하면 HTTPS(실시간 연결은 wss)로만 서비스합니다 |
| `HTTP_REDIRECT_PORT` | 없음 | HTTPS일 때 이 포트로 들어온 HTTP 요청을 HTTPS로 넘깁니다 (예: `80`) |
| `COOKIE_SECURE` | HTTPS면 켜짐 | `1`이면 로그인 쿠키를 HTTPS로만 보냅니다. 앞단 프록시가 HTTPS를 맡을 때 켜세요 |
| `TRUST_PROXY` | 없음 | 역방향 프록시 뒤에서 쓸 때 (예: `1`) — 로그인 시도 제한이 실제 접속 주소로 동작합니다 |
| `WEBDAV_URL`, `WEBDAV_USER`, `WEBDAV_PASSWORD` | 없음 | 지정하면 저장본을 WebDAV 폴더(Nextcloud 등)에도 올림 |

### HTTPS로 운영하기

접속은 HTTPS로 하세요. 로그인 쿠키와 문서 내용이 암호화되어 오갑니다. 두 가지 방법이 있습니다.

**1) 이 서버가 직접 HTTPS를 맡기** — 기관 인증서 파일(PEM)을 지정합니다.
```bash
TLS_CERT_FILE=/etc/coedit/cert.pem TLS_KEY_FILE=/etc/coedit/key.pem PORT=443 HTTP_REDIRECT_PORT=80 npm start
```
- 인증서 파일에는 중간 인증서까지 이어 붙여 두세요(체인).
- 443·80 같은 1024 아래 포트는 관리자 권한이 필요합니다. 어렵다면 `PORT=8443`처럼 높은 포트를 쓰세요.
- Docker: `docker run -p 443:8787 -v /etc/coedit:/certs:ro -e TLS_CERT_FILE=/certs/cert.pem -e TLS_KEY_FILE=/certs/key.pem ...`

**2) 앞단 프록시(nginx 등)가 HTTPS를 맡기** — 이 서버는 내부에서 HTTP로 둡니다.
```nginx
server {
  listen 443 ssl;
  server_name docs.example.go.kr;
  ssl_certificate     /etc/nginx/cert.pem;
  ssl_certificate_key /etc/nginx/key.pem;
  client_max_body_size 100m;
  location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;      # 실시간 연결(WebSocket)
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 1h;
  }
}
```
이때 서버는 `TRUST_PROXY=1 COOKIE_SECURE=1 npm start`로 실행합니다.

**시험·내부망용 인증서**: `npm run cert:dev -- docs.local 192.168.0.10` 으로 자체 서명 인증서를 `certs/`에 만들 수 있습니다(openssl 필요). 자체 서명 인증서는 브라우저가 경고를 띄우므로, 쓰는 PC에 `certs/cert.pem`을 신뢰하는 인증서로 등록하거나 기관 인증서를 쓰세요.

**보안 머리글**: 모든 응답에 `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options: DENY`, `Content-Security-Policy`를 붙이고, HTTPS 요청에는 `Strict-Transport-Security`(HSTS, 1년)를 붙입니다. HSTS는 그 주소를 한 번 HTTPS로 연 브라우저가 1년 동안 HTTP로 접속하지 않게 합니다.

### 계정 관리 (서버 컴퓨터에서)

```bash
node scripts/users.ts add <아이디> <이름> <암호>   # 계정 만들기
node scripts/users.ts passwd <아이디> <새 암호>    # 암호 바꾸기 (그 계정의 로그인은 모두 끊김)
node scripts/users.ts list                          # 계정 목록
```

## 권한

권한은 **사람** 또는 **부서**에 **편집**이나 **보기**로 줍니다. 부서에 주면 그 부서와 하위 부서 사람 모두에게 가고, 조직도가 바뀌면(부서 이동·조직 개편) 권한도 따라 바뀝니다.

| 권한 | 할 수 있는 것 |
|---|---|
| 올린 사람 | 열기·고치기·내려받기, 권한 주기, 제목 바꾸기, 다른 폴더로 옮기기, 지우기 |
| 편집 | 열기·고치기·내려받기 (폴더라면 그 안에 문서·하위 폴더 만들기) |
| 보기 | 열기·내려받기만. 편집기는 "보기 전용"으로 열리고, 서버도 그 연결의 편집을 받지 않습니다 |
| 권한 없음 | 문서·폴더가 없는 것처럼 보임 |

- 문서에서는 「공유」, 폴더에서는 「권한 관리」를 누릅니다. 이름·아이디·부서 이름으로 찾아 편집/보기를 골라 추가합니다.
- 한 사람이 여러 경로로 권한을 받으면(문서 공유, 폴더, 상위 폴더, 부서) 가장 높은 권한이 적용됩니다.
- 권한이 바뀌면 열어 둔 화면에 바로 반영됩니다. 권한이 없어지면 화면이 막히고, 편집↔보기가 바뀌면 새 권한으로 다시 열립니다.
- 실시간 연결(WebSocket)도 로그인 쿠키로 사람을 확인하고 문서마다 권한을 검사합니다.
- 암호는 scrypt로 감춰 저장하고, 같은 아이디로 15분에 10번 넘게 틀리면 잠시 막습니다. 다른 사이트에서 보낸 요청은 거절합니다.
- 사람·부서 찾기는 로그인한 모든 사람이 쓸 수 있습니다(같은 서버 안에서 이름·아이디·부서가 서로 보입니다).

### 업무(프로젝트) 폴더 — 최대 3단계

- 첫 화면 왼쪽 「+ 새 폴더」로 만들고, 폴더 안에서 「+ 하위 폴더」로 3단계까지 만듭니다(예: 2027 예산 › 본예산 › 정보화).
- **위 폴더에 준 권한은 아래 폴더와 그 안의 모든 문서에 그대로 갑니다.** 아래 폴더에 따로 더 높은 권한을 줄 수도 있습니다.
- 폴더를 만든 사람(또는 상위 폴더를 만든 사람)이 권한을 정하고, 이름을 바꾸고, 지울 수 있습니다.
- 폴더를 연 채로 올리거나 만든 문서는 그 폴더에 들어갑니다. 이미 있는 문서는 목록의 폴더 선택으로 옮깁니다(올린 사람이, 편집 권한이 있는 폴더로만).
- 폴더를 지우면 하위 폴더도 지워지고, 안의 문서는 지워지지 않고 지운 폴더의 상위 폴더(맨 위면 폴더 밖)로 옮겨집니다.

### 관리자

- **첫 계정이 관리자**가 됩니다. 관리자는 첫 화면의 「관리」에서 다음을 할 수 있습니다.
  - **조직도:** 부서 만들기(하위 부서 포함), 이름 바꾸기, 다른 부서 아래로 옮기기, 지우기(구성원·하위 부서가 없을 때)
  - **구성원:** 계정 만들기(임시 암호), 부서·직위 지정, 관리자 지정, 사용 중지/다시 사용, 암호 초기화
  - **조직 동기화:** 아래 SSO·인사 연동 참고
- 자기 자신의 관리자 권한을 빼거나 사용 중지할 수 없고, 관리자가 한 명도 없게 되는 변경은 막습니다.
- 사용 중지하거나 암호를 초기화하면 그 사람의 로그인이 바로 끊깁니다. 사용 중지된 사람은 찾기에도 나오지 않습니다.
- 관리자라고 해서 남의 문서를 볼 수 있는 것은 아닙니다(문서 권한은 따로).
- 서버에서 직접: `node scripts/users.ts add <아이디> <이름> <암호> --admin`, `node scripts/users.ts admin <아이디>`

### SSO·인사 시스템 연동 준비

내부 SSO를 붙일 때 쓰도록 다음을 마련해 두었습니다.

- 사람과 부서에 **외부 시스템 ID(externalId)** 가 있습니다(사번, 부서 코드).
- **조직 동기화 API** `POST /api/admin/sync` (관리자 화면에서도 실행 가능):
  ```json
  {
    "departments": [
      { "externalId": "D100", "name": "기획조정실" },
      { "externalId": "D110", "name": "정보화담당관", "parentExternalId": "D100" }
    ],
    "users": [
      { "externalId": "E1001", "username": "hong", "name": "홍길동", "deptExternalId": "D110", "title": "주무관", "active": true }
    ],
    "deactivateMissing": false
  }
  ```
  externalId로 찾아 없으면 만들고 있으면 고칩니다(이름, 상위 부서, 소속, 직위). `deactivateMissing: true`면 목록에 없는 SSO 계정을 사용 중지합니다. 이 서버에서 직접 만든 계정은 건드리지 않습니다.
- 이렇게 들어온 계정은 `source: "sso"`이고 이 서버의 암호가 없어 로컬 로그인이 되지 않습니다.
- SSO 로그인 처리기를 붙이는 자리: SSO에서 사람을 확인한 뒤 `users.upsertExternal({ externalId, username, name, deptId })`로 계정을 맞추고 `users.startSession(user.id)`로 세션을 만들어 `hwpx_sid` 쿠키를 주면, 나머지 권한 검사는 그대로 동작합니다(`server/auth.ts`, `server/users.ts`).
- 지금은 동기화 API를 관리자 로그인으로 호출합니다. 인사 시스템이 정기적으로 부르게 하려면 별도 API 토큰을 추가해야 합니다.

## 할 수 있는 것

**한글(HWPX)**
- 본문과 **표 셀** 안의 글자 동시편집 (입력·삭제·문단 나누기/합치기·여러 줄 붙여넣기)
- **표 행·열 넣기/지우기** — 표 칸에 커서를 두고 도구 모음의 「표 ▾」 메뉴에서. 여러 사람이 동시에 행·열을 바꾸면서 입력해도 같은 표로 모입니다(실행 취소 가능)
- 굵게·기울임·밑줄·취소선·글자색
- 한글 입력기(IME) 조합 처리 — 조합 중에는 다른 사람의 변경을 미뤘다가 조합이 끝나면 반영

**엑셀(XLSX)**
- 셀 값 동시편집: 숫자·글자·참/거짓·수식 입력, 지우기, 여러 칸 복사·붙여넣기(엑셀과 주고받기 가능)
- 수식 계산 — 고친 값이 다른 셀·다른 시트의 수식에 바로 반영 (함수 280여 개, 시트 간 참조, 정의된 이름)
- 원본의 숫자 서식(#,##0 / % / 날짜 등), 글꼴·색·채우기·테두리·정렬, 병합, 열 너비·행 높이 표시
- 여러 시트(탭), 수식 입력줄, 키보드 이동(방향키·Enter·Tab·Ctrl+방향키·PageUp/Down), F2·두 번 눌러 고치기
- 한글 입력기 조합으로 바로 셀 입력
- 같은 셀을 두 사람이 동시에 고치면 나중 입력이 남습니다 (엑셀 공동편집과 같은 방식)

**공통**
- 다른 참여자의 커서·선택 영역·이름 표시, 실행 취소/다시 실행(내 편집만)
- 자동 저장(편집이 멈추면 파일 생성), 시점별 저장본, 내려받기
- 저장 검사 — 만든 파일을 다시 읽어 편집 내용이 그대로 들어갔는지 매번 확인

## 아직 없는 것

- **엑셀:** 행·열 넣기/지우기, 시트 추가/삭제, 셀 서식 바꾸기(굵게·색·숫자 서식), 열 너비 조절, 틀 고정, 차트·그림 표시
  (차트·피벗·조건부 서식 등은 화면에 안 보일 뿐 원본 그대로 저장됩니다)
- **엑셀:** 지원하지 않는 함수가 든 수식은 원본에 저장되어 있던 값을 보여 주고, 파일을 엑셀로 열 때 다시 계산됩니다
- **한글 표:** 칸 합치기·나누기, 표 새로 넣기·지우기, 칸 크기 조절. 병합된 칸이 시작하는 행·열은 지울 수 없습니다(병합 칸의 위치 기준이 바뀌기 때문)
- **한글:** 그림·개체 편집, 표 안의 표, 머리말·꼬리말·각주 편집, 문단 서식, 글꼴·크기 변경
- SSO 로그인 처리기 자체(연동 지점과 조직 동기화 API만 준비), 동기화용 API 토큰, 부하 시험
- 폴더를 다른 폴더 아래로 옮기기(이름 바꾸기·지우기만 가능)
- 한컴오피스·엑셀에서 저장본이 제대로 열리는지에 대한 검증 (다른 해석기로 다시 여는 검사만 자동화되어 있음)

표·그림을 품은 한글 문단은 지워지지 않도록 보호됩니다(그 문단 앞에서 Backspace로 합치기 불가).
글꼴은 보는 사람의 컴퓨터에 설치된 것을 쓰므로, 한컴 글꼴이 없으면 줄 나눔이 한글 프로그램과 다를 수 있습니다.

## 동작 원리

- **원본은 그대로 두고 변경만 공유합니다.** 모든 참여자와 저장 워커가 같은 원본 파일에서 출발하고, Yjs 문서에 담긴 변경을 그 위에 맞춥니다.
- **한글:** Yjs 문서(문단 리스트 + 문단별 `Y.Text`)를 `Reconciler`가 rHWP 문서에 맞춥니다. 실시간 편집, 늦게 들어온 참여자, 실행 취소, 저장 워커가 모두 같은 코드를 씁니다.
  표는 행·열마다 바뀌지 않는 id를 두고(`tables` 맵), 칸은 "행 id + 열 id"로 가리킵니다. 그래서 누가 행·열을 넣거나 지워도 다른 칸의 내용이 엉뚱한 칸으로 가지 않습니다.
  예전 판(칸 번호로 가리키던 때)에 만든 문서는 서버가 처음 열 때 새 방식으로 바꿉니다.
  글자마다 원본의 글자모양 번호를 들고 다녀, 문단을 나누거나 합쳐도 글꼴·크기가 유지됩니다.
- **엑셀:** 고친 셀만 `Y.Map`("시트번호:주소" → 입력값)에 담습니다. 저장할 때는 원본 XLSX의 시트 XML에서 그 셀만 바꾸고,
  다른 셀이 바뀌어 달라진 수식 결과(캐시 값)를 고친 뒤, 엑셀이 열 때 다시 계산하도록 표시합니다.
  수식 계산은 브라우저와 서버가 같은 코드(`src/shared/xlsx/calc.ts`)를 씁니다.

| 경로 | 내용 |
|---|---|
| `src/shared/model.ts`, `ops.ts`, `reconciler.ts`, `hwp-adapter.ts` | 한글: 데이터 모델, 편집 연산, rHWP 맞추기 |
| `src/shared/xlsx/` | 엑셀: 해석(`parse`), 저장(`write`), 수식 계산(`calc`), 숫자 서식(`format`) |
| `server/index.ts` | REST API, Hocuspocus 동기화·권한 확인, 자동 저장 |
| `server/users.ts`, `server/auth.ts` | 계정·세션, 로그인 API |
| `server/access.ts` | 권한 판정 (사람·부서, 편집·보기, 폴더 상속) |
| `server/folders.ts`, `server/org.ts` | 업무 폴더(3단계), 조직도 |
| `server/admin.ts` | 관리자 API, 조직 동기화 |
| `server/store.ts`, `saver.ts`, `webdav.ts` | 파일 저장소, 저장 워커, WebDAV |
| `web/src/editor/` | 한글 편집기 화면 |
| `web/src/sheet/` | 엑셀 편집기 화면 (보이는 칸만 그리는 격자) |
| `web/src/login.ts`, `home.ts`, `share.ts`, `admin.ts` | 로그인, 폴더 트리·문서 목록, 권한 창, 관리자 화면 |

## 개발

| 명령 | 하는 일 |
|---|---|
| `npm run dev` | 서버(8787)와 Vite 개발 서버(5173)를 함께 실행 |
| `npm run typecheck` | 전체 타입 검사 (서버·공통 코드·시험, 브라우저 코드를 각각 검사) |
| `npm test` | 단위·통합 시험 (무작위 3인 동시편집 수렴, 권한·보기 전용, 3단계 폴더, 부서 권한, 관리자, 조직 동기화, XLSX 저장) |
| `npm run build && npm run test:e2e` | 브라우저 세 개로 로그인·공유·폴더·관리자·부서 권한·보기 전용·한글 표 편집·한글/엑셀 동시편집 (Playwright 필요) |
| `npm run test:e2e:tls` | 같은 시험을 HTTPS·wss로 (openssl 필요) |

TypeScript 설정은 두 갈래입니다.
- `tsconfig.node.json`: 서버·공통 코드·시험. Node가 직접 실행하므로 `import`에 `.ts` 확장자를 쓰고, 실행 시 지울 수 없는 문법(`enum`, 생성자 매개변수 속성 등)은 쓰지 않습니다(`erasableSyntaxOnly`).
- `tsconfig.web.json`: 브라우저 편집기. Vite가 묶습니다.

XLSX 저장 시험은 ExcelJS(다른 해석기)로 저장본을 다시 읽어 확인합니다.
시험 문서는 직접 만든 견본입니다. 실제 업무 서식으로의 검증(계획의 0단계)은 아직 하지 않았습니다.

## 사용한 오픈소스

rHWP `@rhwp/core` (MIT), Yjs (MIT), Hocuspocus (MIT), Express (MIT), fflate (MIT), @xmldom/xmldom (MIT),
fast-formula-parser (MIT, 숫자 서식은 함께 든 SheetJS SSF — Apache-2.0), Vite (MIT), TypeScript (Apache-2.0), ExcelJS (MIT, 시험용)

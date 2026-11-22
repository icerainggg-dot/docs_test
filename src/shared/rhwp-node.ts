// Node 에서 rHWP(WASM) 를 쓰기 위한 초기화. 서버와 시험 코드가 함께 쓴다.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import init, { HwpDocument } from '@rhwp/core';

declare global {
  // rHWP 가 조판할 때 부르는 글자 폭 측정 함수
  var measureTextWidth: ((font: string, text: string) => number) | undefined;
}

let ready: Promise<unknown> | null = null;

// 서버에는 화면이 없으므로 글자 폭을 어림한다. (쪽 나눔 계산에만 쓰이고 저장 내용에는
// 영향을 주지 않는다. 화면 조판은 각 브라우저가 실제 글꼴로 다시 한다.)
function approxTextWidth(font: string, text: string): number {
  const m = /(\d+(?:\.\d+)?)px/.exec(font);
  const size = m ? Number(m[1]) : 13.3;
  let w = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    w += c >= 0x1100 ? size : c === 0x20 ? size * 0.3 : size * 0.55;
  }
  return w;
}

export function initRhwp(): Promise<unknown> {
  if (!ready) {
    globalThis.measureTextWidth ??= approxTextWidth;
    const require = createRequire(import.meta.url);
    const wasm = readFileSync(require.resolve('@rhwp/core/rhwp_bg.wasm'));
    ready = init({ module_or_path: wasm });
  }
  return ready;
}

export function openDocument(bytes: Uint8Array | ArrayBuffer): HwpDocument {
  return new HwpDocument(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
}

/** 빈 문서의 HWPX 바이트 */
/** 새 한글 문서의 기본 글꼴. 바탕: 본문(바탕글·본문·개요 등), 돋움: 쪽 번호·머리말 등 */
export interface HwpFonts {
  batang: string;
  dotum: string;
}
export const DEFAULT_HWP_FONTS: HwpFonts = { batang: 'KoPubWorld바탕체 Medium', dotum: '맑은 고딕' };

const xmlAttr = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const isSerif = (name: string): boolean => /바탕|명조|batang|myeong|myungjo|serif/i.test(name) && !/sans/i.test(name);

/**
 * 빈 한글 문서. rHWP 의 빈 문서는 한/글처럼 함초롬바탕·함초롬돋움을 쓰므로
 * 글꼴 목록(header.xml)의 두 이름을 기관 기본 글꼴로 바꿉니다.
 */
export function blankHwpx(fonts: HwpFonts = DEFAULT_HWP_FONTS): Uint8Array {
  const doc = HwpDocument.createEmpty();
  let bytes: Uint8Array;
  try {
    doc.createBlankDocument();
    bytes = doc.exportHwpx();
  } finally {
    doc.free();
  }
  const files = unzipSync(bytes);
  const header = files['Contents/header.xml'];
  if (!header) return bytes;
  const swap: Record<string, string> = { 함초롬바탕: fonts.batang.trim(), 함초롬돋움: fonts.dotum.trim() };
  const xml = strFromU8(header).replace(
    /(<hh:font\b[^>]*\bface=")(함초롬바탕|함초롬돋움)("[^>]*>)(?:(\s*<hh:typeInfo\b[^>]*\bfamilyType=")(\w+)("))?/g,
    (_m, pre: string, old: string, mid: string, ti?: string, _fam?: string, q?: string) => {
      const face = swap[old] || old;
      const kind = isSerif(face) ? 'FCAT_MYUNGJO' : 'FCAT_GOTHIC';
      return `${pre}${xmlAttr(face)}${mid}${ti ? `${ti}${kind}${q}` : ''}`;
    },
  );
  // mimetype 은 맨 앞에 압축하지 않고 둔다 (한/글·OCF 규칙)
  const out: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  for (const [name, data] of Object.entries(files)) {
    out[name] = name === 'mimetype' ? [data, { level: 0 }] : name === 'Contents/header.xml' ? strToU8(xml) : data;
  }
  return zipSync(out, { level: 6 });
}

export { HwpDocument };

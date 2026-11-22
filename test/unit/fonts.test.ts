import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { initRhwp, openDocument, blankHwpx } from '../../src/shared/rhwp-node.ts';

const faces = (bytes: Uint8Array): string[] => {
  const header = strFromU8(unzipSync(bytes)['Contents/header.xml']!);
  return [...new Set([...header.matchAll(/<hh:font\b[^>]*\bface="([^"]*)"/g)].map((m) => m[1]!))];
};

test('새 한글 문서의 기본 글꼴은 KoPub바탕(본문)·맑은 고딕(쪽 번호 등)', async () => {
  await initRhwp();
  const bytes = blankHwpx();
  assert.deepEqual(faces(bytes).sort(), ['KoPubWorld바탕체 Medium', '맑은 고딕'].sort());
  // mimetype 이 맨 앞, 압축 없이 (zip 지역 머리글: 이름 길이 8, 압축 방식 0)
  assert.equal(strFromU8(bytes.subarray(30, 38)), 'mimetype');
  assert.equal(bytes[8], 0);
  assert.match(strFromU8(unzipSync(bytes)['Contents/header.xml']!), /face="KoPubWorld바탕체 Medium"[^>]*>\s*<hh:typeInfo [^>]*familyType="FCAT_MYUNGJO"/, '바탕 글꼴은 명조 분류로');

  const doc = openDocument(bytes);
  try {
    const body = JSON.parse(doc.getStyleDetail(0)) as { charProps: { fontFamily: string; fontFamilies: string[] } };
    assert.equal(body.charProps.fontFamily, 'KoPubWorld바탕체 Medium');
    assert.ok(body.charProps.fontFamilies.every((f) => f === 'KoPubWorld바탕체 Medium'), '한글·영문·한자 등 모든 언어');
    doc.insertText(0, 0, 0, '가나다 abc');
    const svg = doc.renderPageSvg(0);
    assert.match(svg, /KoPubWorld바탕체 Medium/);
    // 저장(내보내기)해도 그대로
    assert.deepEqual(faces(doc.exportHwpx()).sort(), ['KoPubWorld바탕체 Medium', '맑은 고딕'].sort());
  } finally {
    doc.free();
  }
});

test('기본 글꼴은 설정으로 바꿀 수 있고, 이름은 XML 로 안전하게 들어간다', async () => {
  await initRhwp();
  const bytes = blankHwpx({ batang: '맑은 고딕', dotum: 'A&B "글꼴"' });
  assert.deepEqual(faces(bytes).sort(), ['A&amp;B &quot;글꼴&quot;', '맑은 고딕'].sort());
  const header = strFromU8(unzipSync(bytes)['Contents/header.xml']!);
  assert.doesNotMatch(header, /FCAT_MYUNGJO/, '고딕 글꼴은 고딕 분류로');
  const doc = openDocument(bytes);
  try {
    assert.equal((JSON.parse(doc.getStyleDetail(0)) as { charProps: { fontFamily: string } }).charProps.fontFamily, '맑은 고딕');
  } finally {
    doc.free();
  }
});

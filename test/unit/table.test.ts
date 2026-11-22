import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { sampleHwpx, seedUpdate, makePeer, connect, yTexts, cellKeyOf, list, textAt } from './helpers.ts';
import type { Peer } from './helpers.ts';
import * as ops from '../../src/shared/ops.ts';
import * as tops from '../../src/shared/table-ops.ts';
import { getTables, getLists, tableRows, tableCols, cellKey, parseTableKey, upgradeTables, paraText } from '../../src/shared/model.ts';
import { openDocument } from '../../src/shared/rhwp-node.ts';
import { renderHwpx } from '../../server/saver.ts';
import { HwpAdapter } from '../../src/shared/hwp-adapter.ts';

const base = sampleHwpx();
const seed = seedUpdate(base);

const tkeyOf = (p: Pick<Peer, 'ydoc'>): string => [...getTables(p.ydoc).keys()][0]!;

/** rHWP 표를 칸 번호 순서의 글자 격자로 읽는다. */
function grid(hwp: ReturnType<typeof openDocument>): string {
  const a = new HwpAdapter(hwp);
  for (let i = 0; i < a.paraCount({ sec: 0, parent: -1, ctrl: 0, cell: 0 }); i++) {
    const dims = a.tableDims(0, i, 0);
    if (!dims) continue;
    const rows: string[][] = Array.from({ length: dims.rowCount }, () => Array(dims.colCount).fill('·'));
    for (let c = 0; c < dims.cellCount; c++) {
      const info = a.cellInfo(0, i, 0, c);
      const ref = { sec: 0, parent: i, ctrl: 0, cell: c };
      const text = Array.from({ length: a.paraCount(ref) }, (_, k) => a.text(ref, k)).join('/');
      rows[info.row]![info.col] = text || '_';
    }
    return rows.map((r) => r.join(' | ')).join('\n');
  }
  return '';
}

/** Y 상태의 표를 행·열 순서의 글자 격자로 */
function yGrid(p: Pick<Peer, 'ydoc'>): string {
  const tkey = tkeyOf(p);
  const t = getTables(p.ydoc).get(tkey)!;
  const { ownerId, ctrl } = parseTableKey(tkey);
  const lists = getLists(p.ydoc);
  return tableRows(t)
    .map((r) =>
      tableCols(t)
        .map((c) => {
          const l = lists.get(cellKey(ownerId, ctrl, r, c));
          return l ? l.map((x) => paraText(x).toString()).join('/') || '_' : '?';
        })
        .join(' | '),
    )
    .join('\n');
}

test('행·열 넣기와 지우기가 rHWP 표에 반영되고 저장된다', () => {
  const p = makePeer(base, seed);
  const tkey = tkeyOf(p);
  assert.equal(grid(p.hwp), '이름 | 홍길동\n부서 | _');

  const row = tops.insertRow(p.ydoc, tkey, 1); // 1행 아래
  const col = tops.insertCol(p.ydoc, tkey, 2); // 맨 오른쪽
  const { ownerId, ctrl } = parseTableKey(tkey);
  ops.insertText(list(p.lists, cellKey(ownerId, ctrl, row, 'k0')), 0, 0, '직급');
  ops.insertText(list(p.lists, cellKey(ownerId, ctrl, 'r0', col)), 0, 0, '비고');
  assert.equal(grid(p.hwp), '이름 | 홍길동 | 비고\n직급 | _ | _\n부서 | _ | _');
  assert.deepEqual(p.rec.verify(), []);

  assert.equal(tops.deleteRow(p.ydoc, tkey, 'r1'), true);
  assert.equal(tops.deleteCol(p.ydoc, tkey, 'k0'), true);
  assert.equal(grid(p.hwp), '홍길동 | 비고\n_ | _');
  assert.equal(grid(p.hwp), yGrid(p));

  // 저장 → 다시 열기
  const { bytes, diffs } = renderHwpx(base, p.ydoc);
  assert.deepEqual(diffs, []);
  const re = openDocument(bytes);
  assert.equal(grid(re), '홍길동 | 비고\n_ | _');
  re.free();

  // 마지막 행·열은 지우지 않는다.
  tops.deleteRow(p.ydoc, tkey, row);
  assert.equal(tops.deleteRow(p.ydoc, tkey, tableRows(getTables(p.ydoc).get(tkey)!)[0]!), false);
});

test('여러 사람이 동시에 행·열을 바꾸고 칸에 입력해도 같은 표로 모인다', () => {
  const a = makePeer(base, seed);
  const b = makePeer(base, seed);
  const c = makePeer(base, seed);
  const tkey = tkeyOf(a);
  const { ownerId, ctrl } = parseTableKey(tkey);

  // 가: 1행 아래에 행 넣고 입력 / 나: 홍길동 칸 고치기 / 다: 첫 열 지우기
  const row = tops.insertRow(a.ydoc, tkey, 1);
  ops.insertText(list(a.lists, cellKey(ownerId, ctrl, row, 'k1')), 0, 0, '과장');
  ops.insertText(list(b.lists, cellKeyOf(b, 1)), 0, 3, ' 님');
  tops.deleteCol(c.ydoc, tkey, 'k0');
  // 나: 그사이 맨 오른쪽에 열 넣기
  const col = tops.insertCol(b.ydoc, tkey, 2);
  ops.insertText(list(b.lists, cellKey(ownerId, ctrl, 'r1', col)), 0, 0, '총무');

  for (let i = 0; i < 2; i++) for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) connect(x, y)();

  // 새 행과 새 열이 만나는 칸(가의 행 × 나의 열)은 아무도 만들지 않아 비어 있다(처음 누를 때 만든다).
  const want = '홍길동 님 | _\n과장 | _\n_ | 총무';
  for (const p of [a, b, c]) {
    assert.equal(grid(p.hwp), want);
    assert.equal(yGrid(p), '홍길동 님 | _\n과장 | ?\n_ | 총무');
    assert.deepEqual(p.rec.verify(), []);
    assert.deepEqual(p.rec.warnings, []);
  }
  // 늦게 들어온 사람, 저장본도 같다.
  const late = makePeer(base, Y.encodeStateAsUpdate(a.ydoc));
  assert.equal(grid(late.hwp), want);
  const re = openDocument(renderHwpx(base, a.ydoc).bytes);
  assert.equal(grid(re), want);
  re.free();
});

test('행 지우기를 실행 취소하면 칸과 내용이 돌아온다', () => {
  const p = makePeer(base, seed);
  const tkey = tkeyOf(p);
  const undo = new Y.UndoManager([p.lists, getTables(p.ydoc)], { trackedOrigins: new Set([ops.LOCAL]) });
  p.ydoc.transact(() => tops.deleteRow(p.ydoc, tkey, 'r0'), ops.LOCAL);
  assert.equal(grid(p.hwp), '부서 | _');
  undo.undo();
  assert.equal(grid(p.hwp), '이름 | 홍길동\n부서 | _');
  assert.deepEqual(p.rec.verify(), []);
  assert.equal(textAt(list(p.lists, cellKeyOf(p, 1)), 0), '홍길동');
});

test('예전 판 문서(칸 번호 열쇠)를 새 열쇠로 바꾼다', () => {
  // 예전 판처럼 만든다: 표 정보 없이 c|<문단>|<컨트롤>|<칸 번호>
  const cur = new Y.Doc();
  Y.applyUpdate(cur, seed);
  const old = new Y.Doc();
  const lists = getLists(old);
  old.transact(() => {
    for (const [key, arr] of getLists(cur)) {
      const m = /^c\|(.+)\|(\d+)\|r(\d+)\|k(\d+)$/.exec(key);
      const nk = m ? `c|${m[1]}|${m[2]}|${Number(m[3]) * 2 + Number(m[4])}` : key;
      const copy = new Y.Array<Y.Map<unknown>>();
      copy.push(
        arr.map((p) => {
          const n = new Y.Map<unknown>();
          n.set('id', String(p.get('id')).replace(key, nk));
          const t = new Y.Text();
          t.insert(0, paraText(p).toString());
          n.set('t', t);
          return n;
        }),
      );
      lists.set(nk, copy as never);
    }
  });
  paraText(getLists(old).get([...getLists(old).keys()].find((k) => k.endsWith('|1'))!)!.get(0)!).insert(0, '[예전]');

  const hwp = openDocument(base);
  assert.equal(upgradeTables(old, hwp), true);
  assert.equal(upgradeTables(old, hwp), false, '한 번만 바꾼다');
  hwp.free();
  const p = makePeer(base, Y.encodeStateAsUpdate(old));
  assert.equal(grid(p.hwp), '이름 | [예전]홍길동\n부서 | _');
  assert.deepEqual(p.rec.verify(), []);
  tops.insertRow(p.ydoc, tkeyOf(p), 2);
  assert.equal(grid(p.hwp), '이름 | [예전]홍길동\n부서 | _\n_ | _');
});

test('무작위 동시 표 편집 — 세 참여자가 늘 같은 표로 모인다', () => {
  let seedNum = 4242;
  const rnd = (n: number): number => {
    seedNum = (seedNum * 1103515245 + 12345) & 0x7fffffff;
    return seedNum % n;
  };
  const peers = [makePeer(base, seed), makePeer(base, seed), makePeer(base, seed)];
  const tkey = tkeyOf(peers[0]!);
  const { ownerId, ctrl } = parseTableKey(tkey);
  const syncAll = (): void => {
    for (let r = 0; r < 2; r++) for (const x of peers) for (const y of peers) if (x !== y) connect(x, y)();
  };
  for (let round = 0; round < 40; round++) {
    for (const p of peers) {
      const t = getTables(p.ydoc).get(tkey)!;
      const rows = tableRows(t);
      const cols = tableCols(t);
      p.ydoc.transact(() => {
        switch (rnd(6)) {
          case 0:
            if (rows.length < 6) tops.insertRow(p.ydoc, tkey, rnd(rows.length + 1));
            break;
          case 1:
            if (cols.length < 5) tops.insertCol(p.ydoc, tkey, rnd(cols.length + 1));
            break;
          // 세 사람이 한 번에 하나씩 지우므로 셋 넘게 있을 때만 지운다 (모두가 동시에 다 지우는 경우는 따로 다룬다).
          case 2:
            if (rows.length > 3) tops.deleteRow(p.ydoc, tkey, rows[rnd(rows.length)]!);
            break;
          case 3:
            if (cols.length > 3) tops.deleteCol(p.ydoc, tkey, cols[rnd(cols.length)]!);
            break;
          default: {
            const l = p.lists.get(cellKey(ownerId, ctrl, rows[rnd(rows.length)]!, cols[rnd(cols.length)]!));
            if (l) ops.insertText(l, 0, 0, ['가', '나', 'x'][rnd(3)]!);
          }
        }
      }, ops.LOCAL);
    }
    syncAll();
  }
  const want = yGrid(peers[0]!);
  for (const p of peers) {
    assert.equal(yGrid(p), want);
    assert.equal(grid(p.hwp), want.replace(/\?/g, '_'), 'rHWP 표 = Y 표');
    assert.deepEqual(p.rec.verify(), []);
    assert.deepEqual(p.rec.warnings, []);
  }
  assert.deepEqual(yTexts(peers[0]!), yTexts(peers[1]!));
  const late = makePeer(base, Y.encodeStateAsUpdate(peers[0]!.ydoc));
  assert.equal(grid(late.hwp), grid(peers[0]!.hwp));
});

test('칸 합치기·나누기: 내용은 왼쪽 위 칸으로 모이고, 나누면 빈 칸이 다시 생긴다', () => {
  const p = makePeer(base, seed);
  const tkey = tkeyOf(p);
  const undo = new Y.UndoManager([p.lists, getTables(p.ydoc)], { trackedOrigins: new Set([ops.LOCAL]) });
  p.ydoc.transact(() => tops.mergeCells(p.ydoc, tkey, 0, 0, 0, 1), ops.LOCAL);
  assert.equal(grid(p.hwp), '이름/홍길동 | ·\n부서 | _');
  assert.deepEqual(p.rec.verify(), []);
  // 합친 칸이 저장본에도 남는다.
  const re = openDocument(renderHwpx(base, p.ydoc).bytes);
  assert.equal(grid(re), '이름/홍길동 | ·\n부서 | _');
  re.free();
  // 늦게 들어온 사람도
  assert.equal(grid(makePeer(base, Y.encodeStateAsUpdate(p.ydoc)).hwp), '이름/홍길동 | ·\n부서 | _');

  undo.stopCapturing();
  p.ydoc.transact(() => tops.splitCell(p.ydoc, tkey, 'r0', 'k0'), ops.LOCAL);
  assert.equal(grid(p.hwp), '이름/홍길동 | _\n부서 | _');
  undo.undo();
  assert.equal(grid(p.hwp), '이름/홍길동 | ·\n부서 | _');
  undo.undo();
  assert.equal(grid(p.hwp), '이름 | 홍길동\n부서 | _', '합치기 실행 취소');
  assert.deepEqual(p.rec.verify(), []);
});

test('합친 칸이 있는 표에 동시에 행을 넣고, 다른 칸에 입력하고, 겹치게 합쳐도 같은 표로 모인다', () => {
  const a = makePeer(base, seed);
  const b = makePeer(base, seed);
  const c = makePeer(base, seed);
  const tkey = tkeyOf(a);
  const { ownerId, ctrl } = parseTableKey(tkey);
  tops.mergeCells(a.ydoc, tkey, 0, 0, 1, 0); // 가: 첫 열 세로 합치기
  const row = tops.insertRow(b.ydoc, tkey, 1); // 나: 합칠 범위 가운데 행 넣기
  ops.insertText(list(b.lists, cellKey(ownerId, ctrl, row, 'k1')), 0, 0, '새 행');
  tops.mergeCells(c.ydoc, tkey, 0, 0, 0, 1); // 다: 첫 행 가로 합치기 (가와 겹침 → 한쪽만)
  ops.insertText(list(c.lists, cellKey(ownerId, ctrl, 'r1', 'k1')), 0, 0, '부서명');
  for (let i = 0; i < 2; i++) for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) connect(x, y)();
  const want = grid(a.hwp);
  for (const p of [a, b, c]) {
    assert.equal(grid(p.hwp), want);
    assert.deepEqual(p.rec.verify(), []);
    assert.deepEqual(p.rec.warnings, []);
  }
  assert.equal(grid(makePeer(base, Y.encodeStateAsUpdate(b.ydoc)).hwp), want);
  const re = openDocument(renderHwpx(base, c.ydoc).bytes);
  assert.equal(grid(re), want);
  re.free();
});

test('표 넣기·지우기와 실행 취소', () => {
  const p = makePeer(base, seed);
  const undo = new Y.UndoManager([p.lists, getTables(p.ydoc)], { trackedOrigins: new Set([ops.LOCAL]) });
  const tkey = p.ydoc.transact(() => tops.insertTable(p.ydoc, p.body, 0, 2, 3), ops.LOCAL) as unknown as string;
  const created = [...getTables(p.ydoc).keys()].find((k) => k !== tkeyOf({ ydoc: makePeer(base, seed).ydoc }))!;
  void tkey;
  const { ownerId } = parseTableKey(created);
  ops.insertText(list(p.lists, cellKey(ownerId, 0, tableRows(getTables(p.ydoc).get(created)!)[1]!, tableCols(getTables(p.ydoc).get(created)!)[2]!)), 0, 0, '끝칸');
  assert.deepEqual(p.rec.verify(), []);
  const a = new HwpAdapter(p.hwp);
  const tables = (d: HwpAdapter): string[] => {
    const out: string[] = [];
    for (let i = 0; i < d.paraCount({ sec: 0, parent: -1, ctrl: 0, cell: 0 }); i++) {
      const t = d.tableDims(0, i, 0);
      if (t) out.push(`${i}:${t.rowCount}x${t.colCount}`);
    }
    return out;
  };
  assert.deepEqual(tables(a), ['1:2x3', '3:2x2'], '첫 문단 뒤에 새 표, 원래 표는 한 칸 아래로');
  assert.equal(yTexts(p).s0!.length, a.paraCount({ sec: 0, parent: -1, ctrl: 0, cell: 0 }), '문단 수가 그대로 맞다');

  // 저장 → 다시 열기, 늦게 들어온 사람
  const re = openDocument(renderHwpx(base, p.ydoc).bytes);
  assert.deepEqual(tables(new HwpAdapter(re)), ['1:2x3', '3:2x2']);
  re.free();
  assert.deepEqual(tables(new HwpAdapter(makePeer(base, Y.encodeStateAsUpdate(p.ydoc)).hwp)), ['1:2x3', '3:2x2']);

  // 원래 표 지우기 → 실행 취소
  undo.stopCapturing();
  p.ydoc.transact(() => tops.deleteTable(p.ydoc, tkeyOf({ ydoc: makePeer(base, seed).ydoc })), ops.LOCAL);
  assert.deepEqual(tables(a), ['1:2x3']);
  assert.deepEqual(p.rec.verify(), []);
  undo.undo();
  assert.deepEqual(tables(a), ['1:2x3', '3:2x2']);
  assert.match(grid(p.hwp), /홍길동|끝칸/);
  undo.undo(); // 새 표 넣기 취소
  undo.undo();
  assert.deepEqual(tables(a), ['2:2x2']);
  assert.deepEqual(p.rec.verify(), []);
});

test('열 너비·행 높이를 바꾸면 그 열·행에 걸친 칸이 모두 맞춰진다', () => {
  const p = makePeer(base, seed);
  const tkey = tkeyOf(p);
  tops.mergeCells(p.ydoc, tkey, 0, 0, 0, 1);
  tops.setColWidth(p.ydoc, tkey, 'k0', 8000);
  tops.setRowHeight(p.ydoc, tkey, 'r1', 2000);
  const a = new HwpAdapter(p.hwp);
  const ref = p.rec.ref(cellKeyOf(p, 2))!; // 부서 칸 (1행 0열)
  const size = a.cellSize(ref.sec, ref.parent, ref.ctrl, ref.cell);
  assert.equal(size.width, 8000);
  assert.equal(size.height, 2000);
  const merged = p.rec.ref(cellKeyOf(p, 0))!;
  const right = p.rec.ref(cellKeyOf(p, 3))!;
  const mw = a.cellSize(merged.sec, merged.parent, merged.ctrl, merged.cell).width;
  const rw = a.cellSize(right.sec, right.parent, right.ctrl, right.cell).width;
  assert.equal(mw, 8000 + rw, '합친 칸 너비 = 두 열의 합');
  const re = openDocument(renderHwpx(base, p.ydoc).bytes);
  const ra = new HwpAdapter(re);
  let found = false;
  for (let i = 0; i < 6 && !found; i++) {
    const d = ra.tableDims(0, i, 0);
    if (!d) continue;
    for (let c = 0; c < d.cellCount; c++) {
      const info = ra.cellInfo(0, i, 0, c);
      if (info.row === 1 && info.col === 0) {
        assert.equal(ra.cellSize(0, i, 0, c).width, 8000, '저장본에도 남는다');
        found = true;
      }
    }
  }
  assert.ok(found);
  re.free();
});

test('무작위 동시 표 편집(합치기·나누기 포함) — 세 참여자가 늘 같은 표로 모인다', () => {
  let seedNum = 777;
  const rnd = (n: number): number => {
    seedNum = (seedNum * 1103515245 + 12345) & 0x7fffffff;
    return seedNum % n;
  };
  const peers = [makePeer(base, seed), makePeer(base, seed), makePeer(base, seed)];
  const tkey = tkeyOf(peers[0]!);
  const { ownerId, ctrl } = parseTableKey(tkey);
  const syncAll = (): void => {
    for (let r = 0; r < 2; r++) for (const x of peers) for (const y of peers) if (x !== y) connect(x, y)();
  };
  for (let round = 0; round < 40; round++) {
    for (const p of peers) {
      const t = getTables(p.ydoc).get(tkey)!;
      const rows = tableRows(t);
      const cols = tableCols(t);
      p.ydoc.transact(() => {
        switch (rnd(8)) {
          case 0:
            if (rows.length < 6) tops.insertRow(p.ydoc, tkey, rnd(rows.length + 1));
            break;
          case 1:
            if (cols.length < 5) tops.insertCol(p.ydoc, tkey, rnd(cols.length + 1));
            break;
          case 2:
            if (rows.length > 3) tops.deleteRow(p.ydoc, tkey, rows[rnd(rows.length)]!);
            break;
          case 3:
            if (cols.length > 3) tops.deleteCol(p.ydoc, tkey, cols[rnd(cols.length)]!);
            break;
          case 4: {
            const r = rnd(rows.length);
            const c = rnd(cols.length);
            tops.mergeCells(p.ydoc, tkey, r, c, Math.min(rows.length - 1, r + rnd(2)), Math.min(cols.length - 1, c + rnd(2)));
            break;
          }
          case 5: {
            const ms = tops.mergeRects(t);
            if (ms.length) {
              const m = ms[rnd(ms.length)]!;
              tops.splitCell(p.ydoc, tkey, m.spec.r, m.spec.c);
            }
            break;
          }
          default: {
            const l = p.lists.get(cellKey(ownerId, ctrl, rows[rnd(rows.length)]!, cols[rnd(cols.length)]!));
            if (l) ops.insertText(l, 0, 0, ['가', '나', 'x'][rnd(3)]!);
          }
        }
      }, ops.LOCAL);
    }
    syncAll();
  }
  const want = grid(peers[0]!.hwp);
  for (const p of peers) {
    assert.equal(grid(p.hwp), want);
    assert.deepEqual(p.rec.verify(), []);
    assert.deepEqual(p.rec.warnings, []);
  }
  assert.equal(grid(makePeer(base, Y.encodeStateAsUpdate(peers[1]!.ydoc)).hwp), want);
  const re = openDocument(renderHwpx(base, peers[2]!.ydoc).bytes);
  assert.equal(grid(re), want);
  re.free();
});

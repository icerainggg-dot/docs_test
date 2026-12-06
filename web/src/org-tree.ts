// 조직도(부서 트리) 도우미: 관리 화면과 가입 화면이 함께 쓴다.

export interface DeptNode {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
}

/** 부서를 트리 순서(위 부서 다음에 그 하위 부서)로 펼친다. */
export function deptTree<T extends DeptNode>(depts: T[]): { d: T; level: number }[] {
  const kids = new Map<string | null, T[]>();
  const ids = new Set(depts.map((d) => d.id));
  for (const d of depts) {
    const p = d.parentId && ids.has(d.parentId) ? d.parentId : null;
    kids.set(p, [...(kids.get(p) ?? []), d]);
  }
  for (const list of kids.values()) list.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'ko'));
  const out: { d: T; level: number }[] = [];
  const walk = (p: string | null, level: number): void => {
    for (const d of kids.get(p) ?? []) {
      out.push({ d, level });
      walk(d.id, level + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** "본부 > 과 > 팀" 형태의 경로 이름 */
export function deptPath(depts: DeptNode[], id: string | null): string {
  const names: string[] = [];
  let cur = depts.find((d) => d.id === id);
  while (cur && names.length < 50) {
    names.unshift(cur.name);
    cur = cur.parentId ? depts.find((d) => d.id === cur!.parentId) : undefined;
  }
  return names.join(' > ');
}

/** Project tree helpers, shared by server and client. */

export type ProjectNode = { id: string; number: number; name: string; parentId: string | null; position: number; status: "ACTIVE" | "CLOSED" };
export type ProjectOption = { id: string; label: string; depth: number; closed: boolean };

export const projectSelect = { id: true, number: true, name: true, parentId: true, position: true, status: true } as const;

/** Children per parent id ("" for roots), ordered by position and number. Orphans and cycles become roots. */
function childrenOf<T extends ProjectNode>(projects: T[]) {
  const ids = new Set(projects.map((project) => project.id));
  const map = new Map<string, T[]>();
  for (const project of projects) {
    const parent = project.parentId && ids.has(project.parentId) && !isProjectDescendant(project.parentId, project.id, projects) ? project.parentId : "";
    map.set(parent, [...(map.get(parent) ?? []), project]);
  }
  for (const list of map.values()) list.sort((a, b) => a.position - b.position || a.number - b.number);
  return map;
}

/** Depth-first order with depth, e.g. for a tree table. */
export function projectTree<T extends ProjectNode>(projects: T[]): { project: T; depth: number; path: T[] }[] {
  const children = childrenOf(projects);
  const result: { project: T; depth: number; path: T[] }[] = [];
  const visit = (parent: string, path: T[]) => {
    for (const project of children.get(parent) ?? []) {
      const own = [...path, project];
      result.push({ project, depth: path.length, path: own });
      visit(project.id, own);
    }
  };
  visit("", []);
  return result;
}

/** Select options in tree order; labels carry the path, e.g. "Immobilien › Wohnung Musterstraße". */
export function projectOptions(projects: ProjectNode[]): ProjectOption[] {
  return projectTree(projects).map(({ project, depth, path }) => ({
    id: project.id, depth, closed: path.some((item) => item.status === "CLOSED"),
    label: path.map((item) => item.name).join(" › "),
  }));
}

/** The project and all its sub-projects. */
export function projectWithDescendants(projectId: string, projects: ProjectNode[]) {
  const children = childrenOf(projects);
  const result: string[] = [];
  const stack = [projectId];
  while (stack.length) {
    const id = stack.pop()!;
    if (result.includes(id)) continue;
    result.push(id);
    stack.push(...(children.get(id) ?? []).map((child) => child.id));
  }
  return result;
}

/** True when candidate is ancestor itself or lies below it (missing links and cycles count as true). */
export function isProjectDescendant(candidateId: string, ancestorId: string, projects: { id: string; parentId: string | null }[]) {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const seen = new Set<string>();
  let current = byId.get(candidateId);
  while (current) {
    if (current.id === ancestorId || seen.has(current.id)) return true;
    seen.add(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return false;
}

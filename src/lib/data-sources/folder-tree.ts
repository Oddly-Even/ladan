import type { PushDocumentRow } from "./documents";

/**
 * A folder in the reconstructed tree: its child folders plus the documents that
 * live directly in it. `docCount` is recursive (this folder and all descendants)
 * so a collapsed folder can still show a count. The returned root has `path: []`.
 *
 * Lives in its own db-free module so the operator UI (a client component) can
 * import the builder without pulling the `db` client into the browser bundle —
 * `documents.ts` imports `db`, this file only imports its row TYPE (erased).
 */
export type FolderNode = {
  name: string;
  path: string[];
  childFolders: FolderNode[];
  documents: PushDocumentRow[];
  docCount: number;
};

/**
 * Reconstruct a folder tree from a flat document list using each row's `path`.
 * Pure (no DB). Folders are sorted by name; documents keep the input order
 * (newest-changed first, as `listPushDocuments` returns them).
 */
export function buildFolderTree(rows: PushDocumentRow[]): FolderNode {
  const root: FolderNode = { name: "", path: [], childFolders: [], documents: [], docCount: 0 };

  for (const row of rows) {
    const segments = row.path ?? [];
    let node = root;
    node.docCount++;
    for (let i = 0; i < segments.length; i++) {
      const name = segments[i]!;
      let child = node.childFolders.find((f) => f.name === name);
      if (!child) {
        child = {
          name,
          path: segments.slice(0, i + 1),
          childFolders: [],
          documents: [],
          docCount: 0,
        };
        node.childFolders.push(child);
      }
      child.docCount++;
      node = child;
    }
    node.documents.push(row);
  }

  const sortFolders = (n: FolderNode): void => {
    n.childFolders.sort((a, b) => a.name.localeCompare(b.name));
    for (const c of n.childFolders) sortFolders(c);
  };
  sortFolders(root);
  return root;
}

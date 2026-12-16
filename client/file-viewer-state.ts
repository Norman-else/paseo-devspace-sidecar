export type CodeViewExtraDataInput = {
  startLine?: number;
  endLine?: number;
  surface2: string;
  accent: string;
  fontSize: number;
  fontFamily: string;
};

export function codeViewExtraData(input: CodeViewExtraDataInput): string {
  return `${input.startLine ?? ""}:${input.endLine ?? ""}:${input.surface2}:${input.accent}:${input.fontSize}:${input.fontFamily}`;
}

export function resolveCodeScrollIndex(input: {
  path: string;
  lineCount: number;
  startLine?: number;
  revision?: number;
  lastScrolledKey: string | null;
}): { index: number; nextKey: string } | null {
  if (!input.startLine || input.lineCount <= 0) return null;
  const nextKey = `${input.path}:${input.startLine}:${input.revision ?? ""}`;
  if (nextKey === input.lastScrolledKey) return null;
  const index = Math.min(input.lineCount - 1, Math.max(0, input.startLine - 4));
  return { index, nextKey };
}

function baseName(path: string): string {
  const clean = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return clean.slice(clean.lastIndexOf("/") + 1);
}

export function dirPanelRootName(workspaceName: string | undefined, workspaceId: string): string {
  const trimmed = workspaceName?.trim();
  return trimmed || workspaceId;
}

export function dirPanelTitle(input: {
  isDir: boolean;
  path: string;
  dir: string;
  file?: string;
  workspaceName?: string;
  workspaceId: string;
}): string {
  const fallback = dirPanelRootName(input.workspaceName, input.workspaceId);
  if (input.isDir) return baseName(input.file || input.dir || input.path) || fallback;
  return baseName(input.path) || fallback;
}

export function nextDirNavOnParams(
  current: { dir: string; file?: string },
  nextPath: string,
  dirty: boolean,
): { nav: { dir: string; file?: string }; blocked: boolean } {
  if (dirty) return { nav: current, blocked: true };
  return { nav: { dir: nextPath, file: undefined }, blocked: false };
}

// Ignored content that tools regenerate: dependencies, build output and caches. Anything else ignored (.env,
// local config, data) blocks cleanup, because `git worktree remove` deletes ignored files with the worktree.
export const disposableDirs = new Set([
  "node_modules", "dist", "build", "target", "coverage", ".next", ".turbo", ".cache", ".gradle", ".parcel-cache",
  ".svelte-kit", ".nuxt", ".vite", ".angular", ".expo", "storybook-static",
  "__pycache__", ".pytest_cache", ".ruff_cache", ".mypy_cache", ".pytype", ".pyre", ".hypothesis", ".tox", ".nox",
  ".venv", "venv", "htmlcov", ".ipynb_checkpoints", ".eggs",
  ".terraform", ".dart_tool",
]);

const disposableFile = /(^|\/)(\.DS_Store|Thumbs\.db|\.eslintcache|\.coverage(\.[\w.-]+)?|[^/]+\.py[cod]|[^/]+\.tsbuildinfo)$/;

export const disposableExcludes = [...disposableDirs, "*.egg-info"].map((dir) => `:(exclude,glob)**/${dir}/**`);

export function isDisposablePath(path: string): boolean {
  return path.replace(/\/$/, "").split("/").some((segment) => disposableDirs.has(segment) || segment.endsWith(".egg-info")) ||
    disposableFile.test(path);
}

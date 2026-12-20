import { Platform, type ViewStyle } from "react-native";
import { codeAppearance, type CodeAppearance } from "../shared/appearance";
import { findInterceptableLink, type HostLinkScope, type InterceptedFileLink } from "./link-match";

export { findInterceptableLink, type HostLinkScope, type InterceptedFileLink };

// Paseo 0.15.x exposes only colors through PluginTheme. Keep its read-only web
// appearance-storage adapter isolated here until the public SDK exposes typography.
declare const window: {
  localStorage: { getItem(key: string): string | null };
  addEventListener(type: string, listener: (event: DismissEvent) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: DismissEvent) => void, capture?: boolean): void;
  getSelection(): { isCollapsed: boolean; toString(): string; anchorNode: SelectionNode | null; focusNode: SelectionNode | null; removeAllRanges(): void } | null;
};
type SelectionNode = { nodeType: number; parentElement: SelectionElement | null };
type SelectionElement = SelectionNode & { closest(selector: string): SelectionElement | null; dataset: Record<string, string | undefined> };
type CursorStyle = { textContent: string; remove(): void };
declare const document: { documentElement: object; head: { appendChild(style: CursorStyle): void }; createElement(tag: "style"): CursorStyle };
declare const MutationObserver: new (callback: () => void) => { observe(target: object, options: { attributes: boolean; attributeFilter: string[] }): void; disconnect(): void };

// Reserve classic desktop scrollbars before content is measured; native indicators stay host-owned.
// "thin" overrides the host's app-wide scrollbar width for the long diff list only.
export const stableScrollbarStyle = Platform.OS === "web" ? ({ scrollbarGutter: "stable", scrollbarWidth: "thin" } as unknown as ViewStyle) : undefined;
export const codeScopeProps = Platform.OS === "web" ? { dataSet: { pmono: "true" } } : {};
export const selectionHandleProps = Platform.OS === "web" ? { dataSet: { devspaceSelectHandle: "true" } } : {};
export function readCodeAppearance(fallback: string): CodeAppearance {
  if (Platform.OS !== "web" || typeof window === "undefined") return codeAppearance(null, fallback);
  try {
    const raw = window.localStorage.getItem("@paseo:app-settings") ?? window.localStorage.getItem("@paseo:settings");
    return codeAppearance(raw ? JSON.parse(raw) : null, fallback);
  } catch { return codeAppearance(null, fallback); }
}
export function watchCodeAppearance(fallback: string, changed: (value: CodeAppearance) => void): () => void {
  if (Platform.OS !== "web" || typeof window === "undefined") return () => {};
  let previous = readCodeAppearance(fallback);
  const refresh = () => {
    const next = readCodeAppearance(fallback);
    if (next.fontFamily === previous.fontFamily && next.fontSize === previous.fontSize) return;
    previous = next; changed(next);
  };
  window.addEventListener("storage", refresh);
  window.addEventListener("focus", refresh);
  // Same-window AsyncStorage writes do not fire a storage event. Appearance updates
  // normally change the root style; a small read-only poll covers write timing too.
  const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(refresh);
  if (typeof document !== "undefined") observer?.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
  const poll = setInterval(refresh, 750);
  return () => { clearInterval(poll); observer?.disconnect(); window.removeEventListener("storage", refresh); window.removeEventListener("focus", refresh); };
}

/** Desktop/browser text selection maps to the same line range used by native gutter taps. */
export function codeSelectionProps(scope: string, path: string, old?: number, next?: number) {
  return Platform.OS === "web" ? { dataSet: { pmono: "", reviewScope: scope, reviewPath: path, reviewOld: old === undefined ? "" : String(old), reviewNew: next === undefined ? "" : String(next) } } : codeScopeProps;
}
export function watchCodeSelection(scope: string, selected: (selection: import("../shared/selection").LineSelection) => void) {
  if (Platform.OS !== "web" || typeof window === "undefined") return () => {};
  const read = () => {
    const range = window.getSelection();
    if (!range || range.isCollapsed || !range.toString().trim()) return;
    const row = (node: SelectionNode | null) => (node?.nodeType === 1 ? node as SelectionElement : node?.parentElement)?.closest("[data-review-scope]");
    const start = row(range.anchorNode), end = row(range.focusNode);
    if (!start || !end || start.dataset.reviewScope !== scope || end.dataset.reviewScope !== scope || start.dataset.reviewPath !== end.dataset.reviewPath) return;
    const side = start.dataset.reviewNew && end.dataset.reviewNew ? "new" : start.dataset.reviewOld && end.dataset.reviewOld ? "old" : null;
    if (!side) return;
    selected({ path: start.dataset.reviewPath!, side, start: Number(side === "new" ? start.dataset.reviewNew : start.dataset.reviewOld), end: Number(side === "new" ? end.dataset.reviewNew : end.dataset.reviewOld) });
  };
  window.addEventListener("mouseup", read);
  return () => window.removeEventListener("mouseup", read);
}

export function clearNativeCodeSelection() {
  if (Platform.OS === "web" && typeof window !== "undefined") window.getSelection()?.removeAllRanges();
}

export function watchSelectionCancellation(cancel: () => void) {
  if (Platform.OS !== "web" || typeof window === "undefined") return () => {};
  window.addEventListener("blur", cancel);
  return () => window.removeEventListener("blur", cancel);
}

/** Keep the selection cursor on icon descendants as well as the gutter handle. */
export function installSelectionCursor(foreground: string, surface: string) {
  if (Platform.OS !== "web" || typeof document === "undefined") return () => {};
  const safe = (color: string) => color.replace(/[^#a-zA-Z0-9().,% -]/g, "");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><path d="M10 3v14M3 10h14" stroke="${safe(surface)}" stroke-width="4" stroke-linecap="round"/><path d="M10 3v14M3 10h14" stroke="${safe(foreground)}" stroke-width="1.5" stroke-linecap="round"/></svg>`;
  const style = document.createElement("style");
  style.textContent = `[data-devspace-select-handle], [data-devspace-select-handle] * { cursor: url("data:image/svg+xml,${encodeURIComponent(svg)}") 10 10, crosshair !important; }`;
  document.head.appendChild(style);
  return () => style.remove();
}


type DismissEvent = { button?: number; key?: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; target?: SelectionElement | null; preventDefault?(): void; stopPropagation?(): void; stopImmediatePropagation?(): void };
export function popoverScopeProps(scope: string) {
  return Platform.OS === "web" ? { dataSet: { devspacePopoverScope: scope } } : {};
}
/** Observe outside actions without intercepting them or changing the diff's scroll position. */
export function watchPopoverDismiss(scope: string, close: () => void) {
  if (Platform.OS !== "web" || typeof window === "undefined") return () => {};
  const outside = (event: DismissEvent) => { if (event.target?.closest?.("[data-devspace-popover-scope]")?.dataset.devspacePopoverScope !== scope) close(); };
  const key = (event: DismissEvent) => { if (event.key === "Escape") { event.preventDefault?.(); event.stopPropagation?.(); close(); } };
  const listeners = [["pointerdown", outside, true], ["focusin", outside, true], ["keydown", key, true], ["resize", close, false], ["blur", close, false]] as const;
  for (const [name, listener, capture] of listeners) window.addEventListener(name, listener, capture);
  return () => { for (const [name, listener, capture] of listeners) window.removeEventListener(name, listener, capture); };
}
/** Cmd/Ctrl+S while editing a file in Desk. Native platforms have no keyboard shortcut. */
export function watchSaveShortcut(save: () => void) {
  if (Platform.OS !== "web" || typeof window === "undefined") return () => {};
  const key = (event: DismissEvent) => { if ((event.metaKey || event.ctrlKey) && event.key?.toLowerCase() === "s") { event.preventDefault?.(); event.stopPropagation?.(); save(); } };
  window.addEventListener("keydown", key, true);
  return () => window.removeEventListener("keydown", key, true);
}

/** Tag an open DevSpace file Markdown preview so relative links resolve inside that workspace. */
export function filePanelScopeProps(scope: {
  instId: string;
  agentId: string;
  paseoWorkspaceId: string;
  workspaceId: string;
  path: string;
}): Record<string, unknown> {
  return Platform.OS === "web"
    ? {
        dataSet: {
          devspaceFilePanel: scope.instId,
          devspaceFileAgent: scope.agentId,
          devspaceFileWorkspace: scope.paseoWorkspaceId,
          devspaceFileSourceWs: scope.workspaceId,
          devspaceFilePath: scope.path,
        },
      }
    : {};
}

/** Tag a DevSpace-bound chat transcript container so capture-phase click interception stays strictly scoped. */
export function chatLinkAnchorProps(info: {
  instId: string;
  agentId: string;
  paseoWorkspaceId: string;
  roots: readonly string[];
}): Record<string, unknown> {
  return Platform.OS === "web"
    ? {
        dataSet: {
          devspaceChatInst: info.instId,
          devspaceChatAgent: info.agentId,
          devspaceChatWorkspace: info.paseoWorkspaceId,
          devspaceChatRoots: JSON.stringify(info.roots),
        },
      }
    : {};
}

/** Tag a rendered TurnFiles chip strip so external panels (e.g. Sidechat) expose their host/agent/workspace scope on web. */
export function turnFilesScopeProps(info: {
  hostId: string;
  agentId: string;
  paseoWorkspaceId?: string | null;
}): Record<string, unknown> {
  return Platform.OS === "web"
    ? {
        dataSet: {
          devspaceTurnHost: info.hostId,
          devspaceTurnAgent: info.agentId,
          ...(info.paseoWorkspaceId ? { devspaceTurnWorkspace: info.paseoWorkspaceId } : {}),
        },
      }
    : {};
}

/**
 * Capture-phase click listener for desktop/web that intercepts file links strictly inside
 * this installation's DevSpace chat transcripts, DevSpace Sidechat panels, and open DevSpace file Markdown previews.
 */
export function watchChatFileLinks(
  instId: string,
  onOpen: (link: InterceptedFileLink) => void,
  getHostScope?: () => HostLinkScope,
): () => void {
  if (Platform.OS !== "web" || typeof window === "undefined") return () => {};
  const handleClick = (event: DismissEvent) => {
    if (event.button !== undefined && event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const selection = window.getSelection?.();
    if (selection && !selection.isCollapsed) return;
    const matched = findInterceptableLink(event.target, instId, getHostScope?.());
    if (!matched) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    event.stopImmediatePropagation?.();
    onOpen(matched);
  };
  window.addEventListener("click", handleClick, true);
  return () => window.removeEventListener("click", handleClick, true);
}

import { Platform, type ViewStyle } from "react-native";
import { codeAppearance, type CodeAppearance } from "../shared/appearance";
import { matchWorkspaceHoverEntry, type WorkspaceHoverEntry } from "./hover-tooltip-match";
import { findInterceptableLink, type HostLinkScope, type InterceptedFileLink } from "./link-match";

export { findInterceptableLink, type HostLinkScope, type InterceptedFileLink };
export { shortenHomePath, type WorkspaceHoverEntry } from "./hover-tooltip-match";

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
export const selectionHandleProps = Platform.OS === "web" ? { dataSet: { hostSelectHandle: "true" } } : {};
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
  style.textContent = `[data-host-select-handle], [data-host-select-handle] * { cursor: url("data:image/svg+xml,${encodeURIComponent(svg)}") 10 10, crosshair !important; }`;
  document.head.appendChild(style);
  return () => style.remove();
}


type DismissEvent = { button?: number; key?: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; target?: SelectionElement | null; preventDefault?(): void; stopPropagation?(): void; stopImmediatePropagation?(): void };
export function popoverScopeProps(scope: string) {
  return Platform.OS === "web" ? { dataSet: { hostPopoverScope: scope } } : {};
}
/** Observe outside actions without intercepting them or changing the diff's scroll position. */
export function watchPopoverDismiss(scope: string, close: () => void) {
  if (Platform.OS !== "web" || typeof window === "undefined") return () => {};
  const outside = (event: DismissEvent) => { if (event.target?.closest?.("[data-host-popover-scope]")?.dataset.hostPopoverScope !== scope) close(); };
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

/** Tag an open Host File Markdown preview so relative links resolve inside that workspace. */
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
          hostFilePanel: scope.instId,
          hostFileAgent: scope.agentId,
          hostFileWorkspace: scope.paseoWorkspaceId,
          hostFileSourceWs: scope.workspaceId,
          hostFilePath: scope.path,
        },
      }
    : {};
}

/** Tag a host-bound chat transcript container so capture-phase click interception stays strictly scoped. */
export function chatLinkAnchorProps(info: {
  instId: string;
  agentId: string;
  paseoWorkspaceId: string;
  roots: readonly string[];
}): Record<string, unknown> {
  return Platform.OS === "web"
    ? {
        dataSet: {
          hostChatInst: info.instId,
          hostChatAgent: info.agentId,
          hostChatWorkspace: info.paseoWorkspaceId,
          hostChatRoots: JSON.stringify(info.roots),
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
          hostTurnHost: info.hostId,
          hostTurnAgent: info.agentId,
          ...(info.paseoWorkspaceId ? { hostTurnWorkspace: info.paseoWorkspaceId } : {}),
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

type DomRectLike = { left: number; top: number; bottom: number; width: number; height: number };
type DomElementLike = {
  nodeType: number;
  isConnected?: boolean;
  parentElement?: DomElementLike | null;
  textContent: string | null;
  children?: ArrayLike<DomElementLike>;
  style: Record<string, string>;
  setAttribute(name: string, value: string): void;
  appendChild(child: unknown): void;
  replaceChildren(...nodes: unknown[]): void;
  remove(): void;
  addEventListener?(type: string, listener: (event?: unknown) => void): void;
  closest?(selector: string): DomElementLike | null;
  querySelector?(selector: string): DomElementLike | null;
  getAttribute?(name: string): string | null;
  getBoundingClientRect(): DomRectLike;
};
type DomMutationRecord = { target: DomElementLike | null; addedNodes: ArrayLike<DomElementLike>; removedNodes: ArrayLike<DomElementLike> };
type DomDocumentLike = {
  body: DomElementLike | null;
  createElement(tag: string): DomElementLike;
  createElementNS(ns: string, tag: string): DomElementLike;
  querySelectorAll?(selector: string): ArrayLike<DomElementLike>;
};
type DomWindowLike = {
  innerHeight?: number;
  getComputedStyle?(el: DomElementLike): {
    position?: string;
    visibility?: string;
    opacity?: string;
    display?: string;
    flexDirection?: string;
    fontFamily?: string;
    fontSize?: string;
    fontWeight?: string;
    letterSpacing?: string;
    lineHeight?: string;
    color?: string;
    gap?: string;
    rowGap?: string;
  };
  requestAnimationFrame?(cb: () => void): number;
  cancelAnimationFrame?(id: number): void;
  addEventListener(type: string, listener: () => void, capture?: boolean): void;
  removeEventListener(type: string, listener: () => void, capture?: boolean): void;
};
type DomObserverCtor = new (cb: (mutations: DomMutationRecord[]) => void) => {
  observe(target: DomElementLike, opts: { childList?: boolean; subtree?: boolean; attributes?: boolean; attributeFilter?: string[] }): void;
  disconnect(): void;
};

const SVG_NS = "http://www.w3.org/2000/svg";

function makeSvgIcon(
  doc: DomDocumentLike,
  kind: "branch" | "folder" | "copy" | "check",
  color: string,
  size = 12,
  strokeWidth = "1.75",
): DomElementLike {
  const svg = doc.createElementNS(SVG_NS, "svg");
  const px = String(Math.round(size));
  svg.setAttribute("width", px);
  svg.setAttribute("height", px);
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", color);
  svg.setAttribute("stroke-width", strokeWidth);
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.style.display = "block";
  svg.style.width = `${px}px`;
  svg.style.height = `${px}px`;
  svg.style.flexShrink = "0";
  if (kind === "branch") {
    const line = doc.createElementNS(SVG_NS, "line");
    line.setAttribute("x1", "6");
    line.setAttribute("x2", "6");
    line.setAttribute("y1", "3");
    line.setAttribute("y2", "15");
    svg.appendChild(line);
    for (const [cx, cy] of [
      ["18", "6"],
      ["6", "18"],
    ]) {
      const c = doc.createElementNS(SVG_NS, "circle");
      c.setAttribute("cx", cx);
      c.setAttribute("cy", cy);
      c.setAttribute("r", "3");
      svg.appendChild(c);
    }
    const p = doc.createElementNS(SVG_NS, "path");
    p.setAttribute("d", "M18 9a9 9 0 0 1-9 9");
    svg.appendChild(p);
    return svg;
  }
  if (kind === "copy") {
    const rect = doc.createElementNS(SVG_NS, "rect");
    rect.setAttribute("width", "14");
    rect.setAttribute("height", "14");
    rect.setAttribute("x", "8");
    rect.setAttribute("y", "8");
    rect.setAttribute("rx", "2");
    rect.setAttribute("ry", "2");
    svg.appendChild(rect);
    const p = doc.createElementNS(SVG_NS, "path");
    p.setAttribute("d", "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2");
    svg.appendChild(p);
    return svg;
  }
  const paths =
    kind === "check"
      ? ["M20 6 9 17l-5-5"]
      : [
          "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
        ];
  for (const d of paths) {
    const p = doc.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.appendChild(p);
  }
  return svg;
}

function copyHoverText(value: string): void {
  const nav = (globalThis as unknown as { navigator?: { clipboard?: { writeText?(text: string): Promise<void> } } }).navigator;
  if (nav?.clipboard?.writeText) {
    void nav.clipboard.writeText(value).catch(() => {});
  }
}

function isFloatingTooltipRect(win: DomWindowLike, el: DomElementLike): DomRectLike | null {
  if (!el.isConnected) return null;
  const style = win.getComputedStyle?.(el);
  if (style && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width < 140 || rect.width > 460 || rect.height < 40 || rect.height > 520 || rect.left < 100) return null;
  return rect;
}

function tooltipTextWithoutExt(el: DomElementLike): string {
  const full = el.textContent ?? "";
  const findExtText = (node: DomElementLike, depth: number): string => {
    const children = node.children;
    if (!children || depth > 4) return "";
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child) continue;
      if (child.closest?.("[data-host-desk-hover-card]")) return child.textContent ?? "";
      const nested = findExtText(child, depth + 1);
      if (nested) return nested;
    }
    return "";
  };
  const extText = findExtText(el, 0);
  if (extText && full.includes(extText)) {
    return full.replace(extText, "");
  }
  return full;
}

function findTightestTooltipCandidate(
  win: DomWindowLike,
  root: DomElementLike,
  entries: Iterable<WorkspaceHoverEntry>,
): { el: DomElementLike; entry: WorkspaceHoverEntry; rect: DomRectLike } | null {
  if (root.nodeType !== 1) return null;
  if (root.closest?.("[data-host-desk-hover-card], [data-testid='agent-chat-scroll']")) return null;
  const rootEntry = matchWorkspaceHoverEntry(tooltipTextWithoutExt(root), entries);
  if (!rootEntry) return null;

  let current = root;
  let currentEntry = rootEntry;
  for (let depth = 0; depth < 8; depth++) {
    const children = current.children;
    if (!children || !children.length) break;
    let narrower: { el: DomElementLike; entry: WorkspaceHoverEntry } | null = null;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (!child || child.nodeType !== 1 || child.closest?.("[data-host-desk-hover-card]")) continue;
      const m = matchWorkspaceHoverEntry(tooltipTextWithoutExt(child), entries);
      if (m) {
        narrower = { el: child, entry: m };
        break;
      }
    }
    if (!narrower) break;
    current = narrower.el;
    currentEntry = narrower.entry;
  }

  // Ensure this element (or a close wrapper) is actually a floating popover/tooltip overlay, not the sidebar row itself.
  let positioned = false;
  let probe: DomElementLike | null = current;
  for (let up = 0; up < 5 && probe; up++) {
    const pos = win.getComputedStyle?.(probe)?.position;
    if (pos === "fixed" || pos === "absolute") {
      positioned = true;
      break;
    }
    probe = (probe as unknown as { parentElement?: DomElementLike | null }).parentElement ?? null;
  }
  if (!positioned) return null;
  const rect = isFloatingTooltipRect(win, current);
  if (!rect) return null;
  return { el: current, entry: currentEntry, rect };
}

export type WorkspaceHoverController = {
  set(entry: WorkspaceHoverEntry): void;
  delete(workspaceId: string): void;
  dispose(): void;
};

/**
 * Appends a selectable host-branch section directly inside Paseo's sidebar hover tooltip on desktop/web
 * so it stays unified in one popup and remains open while selecting/copying text.
 */
export function createWorkspaceHoverTooltipController(instId: string): WorkspaceHoverController {
  const entries = new Map<string, WorkspaceHoverEntry>();
  if (Platform.OS !== "web" || typeof window === "undefined" || typeof document === "undefined") {
    return { set() {}, delete() {}, dispose() {} };
  }
  const win = window as unknown as DomWindowLike;
  const doc = document as unknown as DomDocumentLike;
  const Observer = (globalThis as unknown as { MutationObserver?: DomObserverCtor }).MutationObserver;
  if (!doc.body || !Observer) {
    return { set() {}, delete() {}, dispose() {} };
  }

  let extEl: DomElementLike | null = null;
  let activeTooltip: DomElementLike | null = null;
  let activeWorkspaceId: string | null = null;
  let lastRenderKey = "";
  let hiddenRows: Array<{ el: DomElementLike; prevDisplay: string }> = [];
  const hiddenSidebarBranchChips = new Map<DomElementLike, string>();
  const reorderedSidebarBadges = new Map<DomElementLike, string>();
  let rafId: number | null = null;
  const pendingCandidates = new Set<DomElementLike>();

  const restoreSidebarRowOverrides = () => {
    for (const [el, prev] of hiddenSidebarBranchChips) {
      if (el.isConnected) el.style.display = prev;
    }
    hiddenSidebarBranchChips.clear();
    for (const [el, prev] of reorderedSidebarBadges) {
      if (el.isConnected) el.style.order = prev;
    }
    reorderedSidebarBadges.clear();
  };

  /**
   * For every sidebar row where Host Desk renders a Mac/PC branch badge:
   * - Hides the duplicate native VPS branch chip (via `display: none`, React-safe) so users can
   *   keep Paseo's global Branch toggle enabled for local-only workspaces.
   * - Moves the Host Desk branch badge into the native branch slot (left of `US VPS Claude`) via CSS `order: -1`.
   */
  const syncSidebarBranchRows = () => {
    if (!doc.querySelectorAll) return;
    const keepHidden = new Set<DomElementLike>();
    const keepReordered = new Set<DomElementLike>();
    const byBadgeLabel = new Map<string, WorkspaceHoverEntry[]>();
    const byVisibleLabel = new Map<string, WorkspaceHoverEntry[]>();
    for (const entry of entries.values()) {
      if (entry.badgeAccessibilityLabel) {
        const list = byBadgeLabel.get(entry.badgeAccessibilityLabel) ?? [];
        list.push(entry);
        byBadgeLabel.set(entry.badgeAccessibilityLabel, list);
      }
      if (entry.badgeLabel) {
        const list = byVisibleLabel.get(entry.badgeLabel) ?? [];
        list.push(entry);
        byVisibleLabel.set(entry.badgeLabel, list);
      }
    }

    const candidates: Array<{ el: DomElementLike; entries: WorkspaceHoverEntry[] }> = [];
    const seenEl = new Set<DomElementLike>();

    // 1. Primary lookup via aria-label / title if Paseo forwards accessibilityLabel to DOM.
    const ariaNodes = doc.querySelectorAll(
      '[aria-label^="本机分支："], [aria-label^="Host branch: "], [title^="本机分支："], [title^="Host branch: "]',
    );
    for (let i = 0; i < ariaNodes.length; i++) {
      const el = ariaNodes[i];
      if (!el || !el.isConnected || seenEl.has(el)) continue;
      const key = el.getAttribute?.("aria-label") || el.getAttribute?.("title") || "";
      const matched = byBadgeLabel.get(key);
      if (matched?.length) {
        seenEl.add(el);
        candidates.push({ el, entries: matched });
      }
    }

    // 2. Fallback lookup by exact badge text inside the left sidebar when WorkspaceRowBadge does not emit aria-label.
    if (candidates.length === 0 && byVisibleLabel.size > 0) {
      const allLeaves = doc.querySelectorAll("div, span");
      for (let i = 0; i < allLeaves.length; i++) {
        const el = allLeaves[i];
        if (!el || !el.isConnected || seenEl.has(el)) continue;
        if (el.children && el.children.length > 0) continue;
        if (el.closest?.("[data-host-desk-hover-card], [data-testid='agent-chat-scroll']")) continue;
        const text = (el.textContent ?? "").trim();
        if (!text) continue;
        const matched = byVisibleLabel.get(text);
        if (!matched?.length) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || rect.left > 420) continue;
        seenEl.add(el);
        candidates.push({ el, entries: matched });
      }
    }

    for (const { el: badgeEl, entries: matchingEntries } of candidates) {
      // Walk up to the tightest horizontal flex row (`flex-direction: row`) containing both this badge and the host chip.
      let childInMetaRow: DomElementLike = badgeEl;
      let metaRow: DomElementLike | null = null;
      let probe: DomElementLike | null = badgeEl.parentElement ?? null;
      for (let up = 0; up < 8 && probe; up++) {
        const text = (probe.textContent ?? "").replace(/\s+/g, " ").trim();
        const hasHost = matchingEntries.some((e) => e.hostLabel && text.includes(e.hostLabel));
        if (hasHost && (probe.children?.length ?? 0) >= 2) {
          const cs = win.getComputedStyle?.(probe);
          if (!cs || cs.flexDirection === "row" || cs.flexDirection === "row-reverse") {
            metaRow = probe;
            break;
          }
        }
        childInMetaRow = probe;
        probe = probe.parentElement ?? null;
      }
      if (!metaRow || !metaRow.children) continue;

      // Place our host branch badge first in the meta line (where Paseo's native branch sits).
      keepReordered.add(childInMetaRow);
      if (!reorderedSidebarBadges.has(childInMetaRow)) {
        reorderedSidebarBadges.set(childInMetaRow, childInMetaRow.style.order ?? "");
      }
      if (childInMetaRow.style.order !== "-1") {
        childInMetaRow.style.order = "-1";
      }

      // Hide any sibling native VPS branch chip on that exact row so there is never a duplicate branch.
      const vpsBranches = new Set(
        matchingEntries
          .map((e) => e.vpsBranch?.trim())
          .filter((b): b is string => Boolean(b)),
      );
      if (!vpsBranches.size) continue;
      const hostLabels = new Set(matchingEntries.map((e) => e.hostLabel.trim()).filter(Boolean));
      for (let j = 0; j < metaRow.children.length; j++) {
        const sib = metaRow.children[j];
        if (!sib || sib === childInMetaRow || sib.nodeType !== 1) continue;
        const sibText = (sib.textContent ?? "").replace(/\s+/g, " ").trim();
        if (!sibText || hostLabels.has(sibText)) continue;
        if (vpsBranches.has(sibText)) {
          keepHidden.add(sib);
          if (!hiddenSidebarBranchChips.has(sib)) {
            hiddenSidebarBranchChips.set(sib, sib.style.display ?? "");
          }
          if (sib.style.display !== "none") {
            sib.style.display = "none";
          }
        }
      }
    }

    for (const [el, prev] of [...hiddenSidebarBranchChips.entries()]) {
      if (!keepHidden.has(el)) {
        if (el.isConnected) el.style.display = prev;
        hiddenSidebarBranchChips.delete(el);
      }
    }
    for (const [el, prev] of [...reorderedSidebarBadges.entries()]) {
      if (!keepReordered.has(el)) {
        if (el.isConnected) el.style.order = prev;
        reorderedSidebarBadges.delete(el);
      }
    }
  };

  const restoreHiddenRows = () => {
    for (const item of hiddenRows) {
      item.el.style.display = item.prevDisplay;
    }
    hiddenRows = [];
  };

  const hideVpsRows = (tooltip: DomElementLike, entry: WorkspaceHoverEntry) => {
    restoreHiddenRows();
    const targets = new Set<string>();
    if (entry.shortDir.trim()) targets.add(entry.shortDir.trim());
    const vpsBranch = entry.vpsBranch?.trim();
    if (vpsBranch && vpsBranch !== entry.hostLabel.trim() && vpsBranch !== entry.title.trim()) {
      targets.add(vpsBranch);
    }
    if (!targets.size) return;

    const visit = (parent: DomElementLike, depth: number) => {
      const children = parent.children;
      if (!children || depth > 3) return;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (!child || child.nodeType !== 1 || child.closest?.("[data-host-desk-hover-card]")) continue;
        const text = (child.textContent ?? "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        // Hide the row container whose sole text is the VPS directory or VPS branch (never title/host).
        if (targets.has(text)) {
          hiddenRows.push({ el: child, prevDisplay: child.style.display ?? "" });
          child.style.display = "none";
          continue;
        }
        visit(child, depth + 1);
      }
    };
    visit(tooltip, 0);
  };

  const clearExt = () => {
    restoreHiddenRows();
    extEl?.remove();
    extEl = null;
    activeTooltip = null;
    activeWorkspaceId = null;
    lastRenderKey = "";
  };

  const renderIntoTooltip = (tooltip: DomElementLike, entry: WorkspaceHoverEntry) => {
    const renderKey = `${entry.workspaceId}\0${entry.shortDir}\0${entry.vpsBranch ?? ""}\0${entry.items.map((i) => `${i.branchLabel}|${i.macPath}|${i.worktree}|${i.tone}`).join(";")}`;
    if (activeTooltip === tooltip && extEl && extEl.isConnected && lastRenderKey === renderKey) {
      return;
    }

    if (activeTooltip !== tooltip) {
      restoreHiddenRows();
      extEl?.remove();
      extEl = null;
    }

    hideVpsRows(tooltip, entry);

    const refRow = hiddenRows[0]?.el ?? null;
    const mountParent = refRow?.parentElement && refRow.parentElement !== doc.body ? refRow.parentElement : tooltip;
    // Sample typography/color from the native host metadata row (`US VPS Claude`) — never the larger white title row!
    let hostRow: DomElementLike | null = null;
    const expectedHost = entry.hostLabel.trim();
    if (mountParent.children) {
      for (let i = 0; i < mountParent.children.length; i++) {
        const child = mountParent.children[i];
        if (!child || child.nodeType !== 1 || child.closest?.("[data-host-desk-hover-card]")) continue;
        if (child.style.display === "none") continue;
        const text = (child.textContent ?? "").replace(/\s+/g, " ").trim();
        if (expectedHost && text === expectedHost) {
          hostRow = child;
          break;
        }
      }
    }
    const findTextLeaf = (root: DomElementLike | null, depth = 0): DomElementLike | null => {
      if (!root || depth > 6) return root;
      const children = root.children;
      if (!children || children.length === 0) return root;
      for (let i = 0; i < children.length; i++) {
        const child = children[i];
        if (!child || child.nodeType !== 1) continue;
        if ((child.textContent ?? "").trim()) {
          return findTextLeaf(child, depth + 1);
        }
      }
      return root;
    };
    const sampleRow = hostRow ?? refRow ?? mountParent;
    const sampleText = findTextLeaf(sampleRow) ?? sampleRow;
    const rowStyle = win.getComputedStyle?.(sampleRow);
    const textStyle = win.getComputedStyle?.(sampleText);
    const parentStyle = win.getComputedStyle?.(mountParent);
    const inheritedFontFamily = textStyle?.fontFamily || rowStyle?.fontFamily || parentStyle?.fontFamily || "inherit";
    const inheritedFontSize = textStyle?.fontSize && textStyle.fontSize !== "0px" ? textStyle.fontSize : "11px";
    const inheritedFontWeight = textStyle?.fontWeight || "400";
    const inheritedLetterSpacing = textStyle?.letterSpacing || "normal";
    const inheritedLineHeight = textStyle?.lineHeight && textStyle.lineHeight !== "normal" ? textStyle.lineHeight : "15px";
    const inheritedTextColor = textStyle?.color || entry.colors.foregroundMuted;
    const inheritedGap = rowStyle?.gap && rowStyle.gap !== "normal" ? rowStyle.gap : "6px";
    const rowSpacing = parentStyle?.rowGap && parentStyle.rowGap !== "normal" ? parentStyle.rowGap : "4px";
    const nativeSvg = sampleRow.querySelector?.("svg") ?? null;
    const measuredSvg = nativeSvg?.getBoundingClientRect().width ?? 0;
    const nativeIconSize = measuredSvg >= 9 && measuredSvg <= 18 ? Math.round(measuredSvg) : 12;
    const nativeStrokeWidth = nativeSvg?.getAttribute?.("stroke-width") || "1.75";
    const lineHeightPx = Number.parseFloat(inheritedLineHeight) || Number.parseFloat(inheritedFontSize) * 1.35 || 15;
    const iconMarginTop = `${Math.max(1, Math.round((lineHeightPx - nativeIconSize) / 2))}px`;

    if (extEl && extEl.parentElement !== mountParent) {
      extEl.remove();
      extEl = null;
    }

    if (!extEl || !extEl.isConnected) {
      const el = doc.createElement("div");
      el.setAttribute("data-host-desk-hover-card", instId);
      Object.assign(el.style, {
        display: "flex",
        flexDirection: "column",
        gap: rowSpacing,
        pointerEvents: "auto",
        userSelect: "text",
        webkitUserSelect: "text",
        cursor: "text",
        fontFamily: inheritedFontFamily,
        fontSize: inheritedFontSize,
        lineHeight: inheritedLineHeight,
        ...(mountParent === tooltip ? { padding: "0 12px 10px 12px" } : {}),
      });
      mountParent.appendChild(el);
      extEl = el;
    }

    const maxVisible = 6;
    const visibleItems = entry.items.slice(0, maxVisible);
    const hiddenCount = Math.max(0, entry.items.length - visibleItems.length);
    const sections: DomElementLike[] = [];

    visibleItems.forEach((item, index) => {
      const section = doc.createElement("div");
      Object.assign(section.style, {
        display: "flex",
        flexDirection: "column",
        gap: rowSpacing,
        ...(index > 0
          ? {
              marginTop: "4px",
              paddingTop: "6px",
              borderTop: `1px solid ${entry.colors.border}`,
            }
          : {}),
      });

      const mutedColor = inheritedTextColor;
      const makeCopyableRow = (
        baseIcon: "branch" | "folder",
        textValue: string,
        copyValue: string,
        options: { wordBreak: "break-word" | "break-all"; pill?: string },
      ): DomElementLike => {
        const row = doc.createElement("div");
        Object.assign(row.style, {
          display: "flex",
          alignItems: "flex-start",
          gap: inheritedGap,
          minWidth: "0",
          cursor: "pointer",
        });

        const iconSlot = doc.createElement("span");
        Object.assign(iconSlot.style, {
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: `${nativeIconSize}px`,
          height: `${nativeIconSize}px`,
          marginTop: iconMarginTop,
          flexShrink: "0",
          cursor: "pointer",
        });

        let hovered = false;
        let copied = false;
        let resetTimer: ReturnType<typeof setTimeout> | null = null;

        const updateIcon = () => {
          const kind = copied ? "check" : hovered ? "copy" : baseIcon;
          const color = copied ? entry.colors.statusSuccess : hovered ? entry.colors.foreground : mutedColor;
          const iconPx = kind === "copy" ? Math.max(10, nativeIconSize - 1) : nativeIconSize;
          iconSlot.replaceChildren(makeSvgIcon(doc, kind, color, iconPx, nativeStrokeWidth));
        };
        updateIcon();

        row.addEventListener?.("mouseenter", () => {
          hovered = true;
          updateIcon();
        });
        row.addEventListener?.("mouseleave", () => {
          hovered = false;
          updateIcon();
        });
        row.addEventListener?.("click", (evt) => {
          const sel = window.getSelection?.();
          if (sel && !sel.isCollapsed && sel.toString().trim()) return;
          (evt as { stopPropagation?(): void } | undefined)?.stopPropagation?.();
          copyHoverText(copyValue);
          copied = true;
          updateIcon();
          if (resetTimer) clearTimeout(resetTimer);
          resetTimer = setTimeout(() => {
            copied = false;
            updateIcon();
          }, 1400);
        });

        const textEl = doc.createElement("span");
        Object.assign(textEl.style, {
          color: mutedColor,
          fontWeight: inheritedFontWeight,
          fontFamily: inheritedFontFamily,
          fontSize: inheritedFontSize,
          letterSpacing: inheritedLetterSpacing,
          lineHeight: inheritedLineHeight,
          wordBreak: options.wordBreak,
          whiteSpace: "normal",
          userSelect: "text",
          webkitUserSelect: "text",
          flex: "1",
        });
        textEl.textContent = textValue;

        row.appendChild(iconSlot);
        row.appendChild(textEl);
        if (options.pill) {
          const tag = doc.createElement("span");
          Object.assign(tag.style, {
            fontSize: "10px",
            lineHeight: "14px",
            padding: "0px 5px",
            marginTop: "1px",
            borderRadius: "4px",
            border: `1px solid ${entry.colors.border}`,
            color: mutedColor,
            userSelect: "none",
            flexShrink: "0",
          });
          tag.textContent = options.pill;
          row.appendChild(tag);
        }
        return row;
      };

      const branchToCopy = item.branchLabel.includes(" · ")
        ? item.branchLabel.split(" · ").slice(1).join(" · ")
        : item.branchLabel;
      const row1 = makeCopyableRow("branch", item.branchLabel, branchToCopy, {
        wordBreak: "break-word",
        ...(item.worktree ? { pill: "worktree" } : {}),
      });
      const row2 = makeCopyableRow("folder", item.macPath, item.macPath, {
        wordBreak: "break-all",
      });

      section.appendChild(row1);
      section.appendChild(row2);
      sections.push(section);
    });

    if (hiddenCount > 0) {
      const more = doc.createElement("div");
      Object.assign(more.style, {
        marginTop: "6px",
        paddingTop: "6px",
        borderTop: `1px solid ${entry.colors.border}`,
        color: entry.colors.foregroundMuted,
        fontSize: "11px",
      });
      more.textContent = `+${hiddenCount} more`;
      sections.push(more);
    }

    extEl.replaceChildren(...sections);
    activeTooltip = tooltip;
    activeWorkspaceId = entry.workspaceId;
    lastRenderKey = renderKey;
  };

  const evaluate = () => {
    rafId = null;
    if (!entries.size) {
      pendingCandidates.clear();
      restoreSidebarRowOverrides();
      clearExt();
      return;
    }

    syncSidebarBranchRows();

    if (activeTooltip) {
      const rect = isFloatingTooltipRect(win, activeTooltip);
      const matched = rect ? matchWorkspaceHoverEntry(tooltipTextWithoutExt(activeTooltip), entries.values()) : null;
      if (!rect || !matched) {
        clearExt();
      } else {
        renderIntoTooltip(activeTooltip, matched);
      }
    }

    const toCheck = [...pendingCandidates];
    pendingCandidates.clear();
    for (const node of toCheck) {
      const hit = findTightestTooltipCandidate(win, node, entries.values());
      if (hit) {
        renderIntoTooltip(hit.el, hit.entry);
        return;
      }
    }
  };

  const schedule = () => {
    if (rafId !== null) return;
    if (win.requestAnimationFrame) {
      rafId = win.requestAnimationFrame(evaluate);
    } else {
      evaluate();
    }
  };

  const observer = new Observer((mutations) => {
    if (!entries.size) return;
    let relevant = false;
    for (const m of mutations) {
      if (m.target && m.target.closest?.("[data-host-desk-hover-card]")) continue;
      if (activeTooltip && (!activeTooltip.isConnected || m.removedNodes.length > 0)) relevant = true;
      for (let i = 0; i < m.addedNodes.length; i++) {
        const added = m.addedNodes[i];
        if (added && added.nodeType === 1 && !added.closest?.("[data-host-desk-hover-card], [data-testid='agent-chat-scroll']")) {
          pendingCandidates.add(added);
          relevant = true;
        }
      }
      if (m.target && m.target.nodeType === 1 && !m.target.closest?.("[data-host-desk-hover-card], [data-testid='agent-chat-scroll']")) {
        pendingCandidates.add(m.target);
        relevant = true;
      }
    }
    if (relevant) schedule();
  });

  observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class"] });

  return {
    set(entry) {
      entries.set(entry.workspaceId, entry);
      schedule();
    },
    delete(workspaceId) {
      entries.delete(workspaceId);
      if (activeWorkspaceId === workspaceId) clearExt();
      schedule();
    },
    dispose() {
      if (rafId !== null) win.cancelAnimationFrame?.(rafId);
      observer.disconnect();
      restoreSidebarRowOverrides();
      clearExt();
      entries.clear();
      pendingCandidates.clear();
    },
  };
}

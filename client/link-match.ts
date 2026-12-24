import { isLikelyRemoteSystemPath, parseFileTarget } from "../shared/file-links";

export type InterceptedFileLink = {
  agentId: string;
  paseoWorkspaceId: string;
  rawHref: string;
  recognizedLink: boolean;
  baseWorkspaceId?: string;
  basePath?: string;
};

export type HostLinkScope = {
  hostId?: string | null;
  workspaceIds?: ReadonlySet<string>;
  rootsForWorkspace?(workspaceId: string): readonly string[];
};

type DomElement = {
  nodeType?: number;
  parentElement?: DomElement | null;
  closest?(selector: string): DomElement | null;
  querySelector?(selector: string): DomElement | null;
  getAttribute?(name: string): string | null;
  dataset?: Record<string, string | undefined>;
};

function asElement(target: unknown): DomElement | null {
  if (!target || typeof target !== "object") return null;
  const node = target as DomElement;
  if (typeof node.closest === "function") return node;
  if (node.parentElement && typeof node.parentElement.closest === "function") return node.parentElement;
  return null;
}

function readData(el: DomElement, attrName: string, datasetKey: string): string | null {
  if (typeof el.getAttribute === "function") {
    const attr = el.getAttribute(attrName);
    if (attr !== null && attr !== undefined) return attr;
  }
  const value = el.dataset?.[datasetKey];
  return value === undefined ? null : value;
}

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function parseRoots(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Pure DOM-tree matcher for desktop/web file link interception.
 * Strictly scopes matches to:
 * 1. `[data-host-file-panel]` belonging to `instId`
 * 2. `[data-testid="agent-chat-scroll"]` containing a matching `[data-host-chat-inst]`
 * 3. `[data-sidechat-panel-scope]` containing a Host Desk turn-files marker owned by `hostScope`
 */
export function findInterceptableLink(
  target: unknown,
  instId: string,
  hostScope?: HostLinkScope,
): InterceptedFileLink | null {
  if (!instId) return null;
  const el = asElement(target);
  if (!el) return null;

  const anchor =
    el.closest?.("a[href]") ??
    el.closest?.('[role="link"][data-bcpath]') ??
    null;
  if (!anchor) return null;

  const hrefAttr = anchor.getAttribute?.("href")?.trim() ?? "";
  const bcPathAttr = hrefAttr ? "" : (readData(anchor, "data-bcpath", "bcpath")?.trim() ?? "");
  const rawHref = hrefAttr || bcPathAttr;
  if (!rawHref) return null;

  const recognizedLink =
    Boolean(bcPathAttr) ||
    readData(anchor, "data-paseo-markdown-recognized-link", "paseoMarkdownRecognizedLink") === "true";

  const parsed = parseFileTarget(rawHref, { decodeHref: !recognizedLink });
  if (!parsed) return null;

  const filePanel = anchor.closest?.("[data-host-file-panel]") ?? null;
  if (filePanel) {
    const panelInst = readData(filePanel, "data-host-file-panel", "hostFilePanel");
    if (panelInst !== instId) return null;
    const agentId = readData(filePanel, "data-host-file-agent", "hostFileAgent") ?? "";
    const paseoWorkspaceId = readData(filePanel, "data-host-file-workspace", "hostFileWorkspace");
    const baseWorkspaceId = readData(filePanel, "data-host-file-source-ws", "hostFileSourceWs");
    const basePath = readData(filePanel, "data-host-file-path", "hostFilePath");
    if (!paseoWorkspaceId || !baseWorkspaceId || basePath === null) return null;
    return {
      agentId,
      paseoWorkspaceId,
      rawHref,
      recognizedLink,
      baseWorkspaceId,
      basePath,
    };
  }

  const chatScroll = anchor.closest?.('[data-testid="agent-chat-scroll"]') ?? null;
  if (chatScroll) {
    const marker = chatScroll.querySelector?.(`[data-host-chat-inst="${escapeAttrValue(instId)}"]`) ?? null;
    if (!marker) return null;
    if (readData(marker, "data-host-chat-inst", "hostChatInst") !== instId) return null;

    const agentId = readData(marker, "data-host-chat-agent", "hostChatAgent");
    const paseoWorkspaceId = readData(marker, "data-host-chat-workspace", "hostChatWorkspace");
    if (!agentId || !paseoWorkspaceId) return null;

    const roots = parseRoots(readData(marker, "data-host-chat-roots", "hostChatRoots"));
    if (isLikelyRemoteSystemPath(parsed.path, roots)) return null;

    return {
      agentId,
      paseoWorkspaceId,
      rawHref,
      recognizedLink,
    };
  }

  const sidechatPanel = anchor.closest?.("[data-sidechat-panel-scope]") ?? null;
  if (sidechatPanel && hostScope) {
    const turnMarker = sidechatPanel.querySelector?.("[data-host-turn-workspace]") ?? null;
    if (!turnMarker) return null;
    const turnHostId = readData(turnMarker, "data-host-turn-host", "hostTurnHost");
    const agentId = readData(turnMarker, "data-host-turn-agent", "hostTurnAgent");
    const paseoWorkspaceId = readData(turnMarker, "data-host-turn-workspace", "hostTurnWorkspace");
    if (!agentId || !paseoWorkspaceId) return null;
    if (hostScope.hostId && turnHostId && hostScope.hostId !== turnHostId) return null;
    const ownsHost = Boolean(hostScope.hostId && turnHostId && hostScope.hostId === turnHostId);
    const ownsWorkspace = Boolean(hostScope.workspaceIds?.has(paseoWorkspaceId));
    if (!ownsHost && !ownsWorkspace) return null;

    const roots = hostScope.rootsForWorkspace?.(paseoWorkspaceId) ?? [];
    if (isLikelyRemoteSystemPath(parsed.path, roots)) return null;

    return {
      agentId,
      paseoWorkspaceId,
      rawHref,
      recognizedLink,
    };
  }

  return null;
}

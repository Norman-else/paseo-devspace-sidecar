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
 * 1. `[data-devspace-file-panel]` belonging to `instId`
 * 2. `[data-testid="agent-chat-scroll"]` containing a matching `[data-devspace-chat-inst]`
 * 3. `[data-sidechat-panel-scope]` containing a DevSpace turn-files marker owned by `hostScope`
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

  const filePanel = anchor.closest?.("[data-devspace-file-panel]") ?? null;
  if (filePanel) {
    const panelInst = readData(filePanel, "data-devspace-file-panel", "devspaceFilePanel");
    if (panelInst !== instId) return null;
    const agentId = readData(filePanel, "data-devspace-file-agent", "devspaceFileAgent") ?? "";
    const paseoWorkspaceId = readData(filePanel, "data-devspace-file-workspace", "devspaceFileWorkspace");
    const baseWorkspaceId = readData(filePanel, "data-devspace-file-source-ws", "devspaceFileSourceWs");
    const basePath = readData(filePanel, "data-devspace-file-path", "devspaceFilePath");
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
    const marker = chatScroll.querySelector?.(`[data-devspace-chat-inst="${escapeAttrValue(instId)}"]`) ?? null;
    if (!marker) return null;
    if (readData(marker, "data-devspace-chat-inst", "devspaceChatInst") !== instId) return null;

    const agentId = readData(marker, "data-devspace-chat-agent", "devspaceChatAgent");
    const paseoWorkspaceId = readData(marker, "data-devspace-chat-workspace", "devspaceChatWorkspace");
    if (!agentId || !paseoWorkspaceId) return null;

    const roots = parseRoots(readData(marker, "data-devspace-chat-roots", "devspaceChatRoots"));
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
    const turnMarker = sidechatPanel.querySelector?.("[data-devspace-turn-workspace]") ?? null;
    if (!turnMarker) return null;
    const turnHostId = readData(turnMarker, "data-devspace-turn-host", "devspaceTurnHost");
    const agentId = readData(turnMarker, "data-devspace-turn-agent", "devspaceTurnAgent");
    const paseoWorkspaceId = readData(turnMarker, "data-devspace-turn-workspace", "devspaceTurnWorkspace");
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

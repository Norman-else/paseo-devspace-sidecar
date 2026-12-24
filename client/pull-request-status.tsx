import { Pressable, Text, View } from "react-native";
import { Spinner } from "./spinner";
import { ExternalLink, Icon, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState, type ReactNode } from "react";
import type { PullRequest, PullRequestResult } from "../shared/pull-request";
import { codeReviewPalette, diffBackground } from "../shared/appearance";
import { MergePrAction } from "./merge-pr-action";
import { ChecksPopover } from "./checks-popover";
import type { CheckDetail } from "../shared/review-details";
import type { Colors } from "./review-ui";
import { useCodeAppearance } from "./use-code-appearance";
import { useMessages } from "./messages";

type Available = Extract<PullRequestResult, { status: "available" }>;
export function PullRequestStatus({ result, loading, error, colors, compact = false, selectedNumber, onSelect, workspaceId, maxChecksHeight, maxChecksWidth, onCheckFeedback, hostId, onPrUpdated, mergeReady, onCleanup, gitAction }: {
  result?: PullRequestResult; loading: boolean; error: Error | null; colors: Colors; compact?: boolean; selectedNumber?: number; onSelect?(number: number): void; workspaceId?: string; maxChecksHeight?: number; maxChecksWidth?: number; onCheckFeedback?(check: CheckDetail): void; hostId?: string; onPrUpdated?(): void; mergeReady?: boolean; onCleanup?(): void; gitAction?: ReactNode;
}) {
  const { t } = useMessages();
  const note = { paddingHorizontal: 12, paddingVertical: 10, gap: 8, flexDirection: "row" as const, alignItems: "center" as const, borderBottomWidth: 1, borderColor: colors.border };
  const muted = { color: colors.foregroundMuted, fontSize: 11, lineHeight: 16, flex: 1 };
  if (!result && loading) return <View style={note}><Spinner size={14} color={colors.foregroundMuted} /><Text style={muted}>{t("prLoading")}</Text></View>;
  if (error || result?.status === "unavailable") {
    const labels = { gh_missing: "prGhMissing", auth_required: "prAuthRequired", unsupported_remote: "prUnsupported", no_remote: "prNoRemote", detached_head: "prDetached", request_failed: "prUnavailable" } as const;
    return <View style={note}><Icon name="CircleAlert" size={15} color={colors.statusWarning} /><Text style={muted}>{t(result?.status === "unavailable" ? labels[result.reason] : "prUnavailable")}</Text></View>;
  }
  if (!result) return null;
  if (result.status === "none") return null;
  const active = result.pullRequests.find((pr) => pr.number === selectedNumber) ?? result.pullRequests[0];
  if (!active) return null;
  return <View style={{ paddingHorizontal: 12, paddingVertical: 10, gap: 6, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0, zIndex: 10 }} testID="host-desk-pull-request-status">
    {result.pullRequests.length > 1 ? <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingBottom: 2 }}>
      {result.pullRequests.map((pr) => <Pressable key={pr.number} accessibilityRole="button" accessibilityLabel={t("prSelect", { number: pr.number })} accessibilityState={{ selected: active.number === pr.number }}
        onPress={() => onSelect?.(pr.number)} style={{ paddingHorizontal: 8, paddingVertical: 5, borderRadius: 4, backgroundColor: active.number === pr.number ? colors.surface2 : colors.surface1 }}>
        <Text style={{ fontSize: 11, color: active.number === pr.number ? colors.foreground : colors.foregroundMuted }}>#{pr.number} → {pr.baseBranch}</Text>
      </Pressable>)}
    </ScrollView> : null}
    <PullRequestSummary key={active.number} pr={active} result={result} colors={colors} compact={compact} workspaceId={workspaceId} maxChecksHeight={maxChecksHeight} maxChecksWidth={maxChecksWidth} onCheckFeedback={onCheckFeedback} hostId={hostId} onPrUpdated={onPrUpdated} mergeReady={mergeReady} onCleanup={onCleanup} gitAction={gitAction} />
  </View>;
}

function PullRequestSummary({ pr, result, colors, compact, workspaceId, maxChecksHeight, maxChecksWidth, onCheckFeedback, hostId, onPrUpdated, mergeReady, onCleanup, gitAction }: { pr: PullRequest; result: Available; colors: Colors; compact: boolean; workspaceId?: string; maxChecksHeight?: number; maxChecksWidth?: number; onCheckFeedback?(check: CheckDetail): void; hostId?: string; onPrUpdated?(): void; mergeReady?: boolean; onCleanup?(): void; gitAction?: ReactNode }) {
  const { t } = useMessages();
  const stateKey = { OPEN: "prOpen", DRAFT: "prDraft", MERGED: "prMerged", CLOSED: "prClosed" } as const;
  const tone = pr.state === "OPEN" ? colors.statusSuccess : pr.state === "CLOSED" ? colors.statusDanger : pr.state === "MERGED" ? (codeReviewPalette(colors.surface0).dark ? "#8957e5" : "#8250df") : colors.foregroundMuted;
  const checks = pr.checks;
  const checkTone = checks.status === "failed" ? colors.statusDanger : checks.status === "passed" ? colors.statusSuccess : checks.status === "pending" ? colors.statusWarning : colors.foregroundMuted;
  const checksLabel = checks.status === "passed" ? t("prChecksPassed", { count: checks.passed }) : checks.status === "failed" ? t("prChecksFailed", { count: checks.failed }) : checks.status === "pending" ? t("prChecksPending", { count: checks.pending }) : t(checks.status === "none" ? "prNoChecks" : checks.status === "skipped" ? "prChecksSkipped" : "prChecksUnknown");
  return <>
    <View style={{ position: "relative", zIndex: 20, flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
      <View style={{ flex: 1, minWidth: 0, minHeight: 24, flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 16, rowGap: 4 }}>
        <View style={{ flexGrow: compact ? 1 : 0, flexBasis: compact ? 0 : "auto", flexShrink: 1, minWidth: 0, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flexShrink: 0 }}><ExternalLink href={pr.url} accessibilityLabel={t("prOpenLink", { number: pr.number })}>
            <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 20, fontWeight: "600" }}>PR #{pr.number}</Text>
          </ExternalLink></View>
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>·</Text>
          <Text numberOfLines={1} ellipsizeMode="middle" style={{ flexShrink: 1, minWidth: 0, color: colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{result.repository}</Text>
        </View>
        {!compact ? <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 170, minWidth: 0, alignItems: "flex-end" }}><BranchComparison source={result.branch} target={pr.baseBranch} colors={colors} /></View> : null}
      </View>
      <StatusBadge label={t(stateKey[pr.state])} tone={tone} colors={colors} filled solid={pr.state === "MERGED"} />
    </View>
    {compact ? <View style={{ position: "relative", zIndex: 20, alignItems: "flex-start" }}><BranchComparison source={result.branch} target={pr.baseBranch} colors={colors} /></View> : null}
    <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 13, fontWeight: "500", lineHeight: 19 }}>{pr.title}</Text>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 12, rowGap: 6 }}>
      {workspaceId && checks.total ? <ChecksPopover key={`${pr.number}:${pr.headSha}`} label={checksLabel} icon={checks.status === "passed" ? "CircleCheck" : checks.status === "failed" ? "CircleX" : "CircleDot"} tone={checkTone} workspaceId={workspaceId} number={pr.number} headSha={pr.headSha} checks={checks} colors={colors} maxWidth={maxChecksWidth} maxHeight={maxChecksHeight} onFeedback={onCheckFeedback} />
        : <StatusBadge label={checksLabel} icon={checks.status === "passed" ? "CircleCheck" : checks.status === "failed" ? "CircleX" : "CircleDot"} tone={checkTone} colors={colors} />}
      {checks.skipped > 0 && checks.status !== "skipped" ? <StatusBadge label={t("prSkippedCount", { count: checks.skipped })} tone={colors.foregroundMuted} colors={colors} /> : null}
      {pr.review !== "NONE" ? <StatusBadge
        label={t(({ APPROVED: "prApproved", CHANGES_REQUESTED: "prChangesRequested", REVIEW_REQUIRED: "prReviewRequired" } as const)[pr.review])}
        icon={pr.review === "APPROVED" ? "CheckCheck" : "MessageSquare"}
        tone={pr.review === "APPROVED" ? colors.statusSuccess : pr.review === "CHANGES_REQUESTED" ? colors.statusDanger : colors.statusWarning} colors={colors} /> : null}
      {pr.conflicts && pr.state === "OPEN" ? <StatusBadge label={t("prConflicts")} icon="CircleAlert" tone={colors.statusDanger} colors={colors} /> : null}
      </View>
      {gitAction || pr.state === "MERGED" && onCleanup || pr.state === "OPEN" && workspaceId && hostId ? <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 0 }}>
      {gitAction}
      {pr.state === "MERGED" && onCleanup ? <Pressable accessibilityRole="button" accessibilityLabel={t("cleanupMergedHint")} onPress={onCleanup} style={{ minHeight: compact ? 44 : 32, justifyContent: "center" }}><View style={{ minHeight: 28, paddingHorizontal: 8, borderRadius: 4, backgroundColor: colors.surface1, flexDirection: "row", alignItems: "center", gap: 6 }}><Icon name="FolderMinus" size={14} color={colors.foregroundMuted} /><Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 18 }}>{t("cleanupTitle")}</Text></View></Pressable> : null}
      {pr.state === "OPEN" && workspaceId && hostId ? <MergePrAction key={`${pr.number}:${pr.headSha}:${pr.baseBranch}`} workspaceId={workspaceId} repository={result.repository} number={pr.number} headSha={pr.headSha} baseBranch={pr.baseBranch} colors={colors} compact={compact} hostId={hostId} ready={mergeReady ?? true} onUpdated={onPrUpdated} /> : null}
      </View> : null}
    </View>

  </>;
}

function BranchComparison({ source, target, colors }: { source: string; target: string; colors: Colors }) {
  const { t } = useMessages(), { fontFamily } = useCodeAppearance(), toast = useToast();
  const [copied, setCopied] = useState(false), [hover, setHover] = useState(false), [pinned, setPinned] = useState(false), [copyHover, setCopyHover] = useState(false);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(timer); }, [copied]);
  const copy = () => { void copyText(source).then(() => { setCopied(true); toast.show(t("branchCopied")); }).catch(() => toast.error(t("branchCopyFailed"))); };
  const showFull = (hover || pinned) && source.length > 24;
  return <View testID="host-desk-branch-comparison" accessible accessibilityLabel={t("prBranchDirection", { source, target })} style={{ position: "relative", flexDirection: "row", alignItems: "center", maxWidth: "100%", minHeight: 24, paddingLeft: 2, paddingRight: 8, gap: 4, borderRadius: 4, backgroundColor: colors.surface1 }}>
    <Pressable testID="host-desk-copy-branch" accessibilityRole="button" accessibilityLabel={t("copyBranch")} onPress={copy} onHoverIn={() => setCopyHover(true)} onHoverOut={() => setCopyHover(false)}
      style={{ width: 22, height: 22, alignItems: "center", justifyContent: "center", borderRadius: 3, backgroundColor: copyHover ? colors.surface2 : "transparent" }}>
      <Icon name={copied ? "Check" : "Copy"} size={12} color={copied ? colors.statusSuccess : colors.foregroundMuted} />
    </Pressable>
    <Pressable onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)} onLongPress={() => setPinned(true)} onPressOut={() => setPinned(false)} style={{ flexShrink: 1, minWidth: 0 }}>
      <Text testID="host-desk-source-branch" selectable numberOfLines={1} ellipsizeMode="middle" style={{ flexShrink: 1, minWidth: 0, maxWidth: 200, color: colors.foreground, fontFamily, fontSize: 12, lineHeight: 18, fontWeight: "500" }}>{source}</Text>
    </Pressable>
    <Text style={{ flexShrink: 0, color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>→</Text>
    <Text testID="host-desk-base-branch" selectable numberOfLines={1} ellipsizeMode="middle" style={{ flexShrink: 0, maxWidth: 112, color: colors.foregroundMuted, fontFamily, fontSize: 12, lineHeight: 18 }}>{target}</Text>
    {showFull ? <View testID="host-desk-branch-popover" pointerEvents="none" style={{ position: "absolute", top: "100%", right: 0, marginTop: 4, zIndex: 40, maxWidth: 420, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 4, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0, boxShadow: "0 4px 14px rgba(0,0,0,0.25)" }}>
      <Text style={{ color: colors.foreground, fontFamily, fontSize: 12, lineHeight: 18 }}>{source}</Text>
    </View> : null}
  </View>;
}

function StatusBadge({ label, icon, tone, colors, filled = false, solid = false }: { label: string; icon?: string; tone: string; colors: Colors; filled?: boolean; solid?: boolean }) {
  return <View style={{ minHeight: filled ? 24 : 20, flexDirection: "row", alignItems: "center", gap: 4,
    paddingHorizontal: filled ? 8 : 0, paddingVertical: filled ? 4 : 2, borderRadius: filled ? 4 : 0,
    backgroundColor: solid ? tone : filled ? diffBackground(tone, colors.surface0) : "transparent" }}>
    {icon ? <Icon name={icon} size={12} color={solid ? "#ffffff" : tone} /> : null}
    <Text style={{ fontSize: 11, lineHeight: 16, fontWeight: "500", color: solid ? "#ffffff" : tone }}>{label}</Text>
  </View>;
}

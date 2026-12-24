import { useEffect, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useRpc } from '@getpaseo/plugin/client';
import { Icon, Modal, ScrollView } from '@getpaseo/plugin/client/ui';
import { useQuery } from '@tanstack/react-query';
import {
  cleanupPreviewRpc,
  cleanupExecuteRpc,
  cleanupStatusRpc,
  groupIgnoredPaths,
  type CleanupResult,
} from '../shared/cleanup';
import type { Colors } from './review-ui';
import { codeReviewPalette } from '../shared/appearance';
import { useMessages } from './messages';
import { Spinner } from './spinner';

function shortPath(path: string): string {
  return path.replace(/^\/(?:Users|home)\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~');
}

export function CleanupDialog({
  open,
  onClose,
  agentId,
  workspaceId,
  prNumber,
  receipt,
  colors,
  onUpdated,
}: {
  open: boolean;
  onClose(): void;
  agentId: string;
  workspaceId?: string;
  prNumber?: number;
  receipt?: CleanupResult;
  colors: Colors;
  onUpdated(): void;
}) {
  const { t, translateBackend } = useMessages();
  const previewCall = useRpc(cleanupPreviewRpc);
  const execute = useRpc(cleanupExecuteRpc);
  const status = useRpc(cleanupStatusRpc);

  const [archive, setArchive] = useState(true);
  const [acknowledge, setAcknowledge] = useState(false);
  const [allowIgnored, setAllowIgnored] = useState(false);
  const [showAllIgnored, setShowAllIgnored] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CleanupResult | undefined>(receipt);
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState(false);

  useEffect(() => {
    if (receipt) setResult(receipt);
  }, [receipt]);

  const preview = useQuery({
    queryKey: ['host-cleanup-preview', agentId, workspaceId, prNumber],
    queryFn: () => previewCall({ agentId, workspaceId: workspaceId!, prNumber }),
    enabled: open && !!workspaceId && !result,
    retry: false,
    staleTime: 0,
  });

  const plan = preview.data;

  useEffect(() => {
    if (!plan) return;
    setArchive(plan.archiveAllowed);
    setAcknowledge(false);
    // For already-merged PRs, pre-select deleting ignored worktree copies so cleanup is one click;
    // the grouped files stay prominently listed right above the checkbox and button.
    setAllowIgnored(plan.prState === 'MERGED' && plan.blockers.includes('ignored'));
    setShowAllIgnored(false);
    setError('');
  }, [plan?.planId]);

  useEffect(() => {
    if (!result || !['cleaning', 'unknown'].includes(result.phase)) return;
    let stopped = false;
    const poll = async () => {
      try {
        const value = await status({ requestId: result.requestId, retryArchive: false });
        if (!stopped) {
          setResult(value);
          if (value.phase !== result.phase) onUpdated();
        }
      } catch (err) {
        if (!stopped) setError(err instanceof Error ? err.message : t('cleanupStatusFailed'));
      }
    };
    const timer = setInterval(() => void poll(), 1500);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [result?.requestId, result?.phase, status]);

  const hasIgnored = Boolean(plan?.blockers.includes('ignored') || (plan?.precious.length ?? 0) > 0);
  const hardBlockers = useMemo(
    () => (plan?.blockers ?? []).filter((code) => code !== 'ignored'),
    [plan?.blockers],
  );
  const ignoredGroups = useMemo(() => groupIgnoredPaths(plan?.precious ?? []), [plan?.precious]);
  const ignoredTotal = plan?.preciousTotal ?? plan?.precious.length ?? 0;
  const remainingCount = Math.max(0, ignoredTotal - (plan?.precious.length ?? 0));

  const confirm = async () => {
    if (!plan || busy) return;
    setBusy(true);
    setError('');
    try {
      setResult(
        await execute({
          planId: plan.planId,
          archive: archive && plan.archiveAllowed,
          acknowledgeUnmerged: acknowledge,
          allowIgnored: hasIgnored && allowIgnored,
        }),
      );
      setUncertain(false);
      onUpdated();
    } catch (err) {
      setUncertain(true);
      setError(translateBackend(err instanceof Error ? err.message : t('cleanupStatusFailed')));
      onUpdated();
    } finally {
      setBusy(false);
    }
  };

  const retryArchive = async () => {
    if (!result || busy) return;
    setBusy(true);
    setError('');
    try {
      setResult(await status({ requestId: result.requestId, retryArchive: true }));
      onUpdated();
    } catch (err) {
      setError(translateBackend(err instanceof Error ? err.message : t('cleanupStatusFailed')));
    } finally {
      setBusy(false);
    }
  };

  const isDark = codeReviewPalette(colors.surface0).dark;
  const mergedColor = isDark ? '#a371f7' : '#8250df';
  const mergedBg = isDark ? 'rgba(163, 113, 247, 0.14)' : 'rgba(130, 80, 223, 0.1)';
  const warnBg = isDark ? 'rgba(210, 153, 34, 0.1)' : 'rgba(154, 103, 0, 0.08)';
  const dangerBg = isDark ? 'rgba(248, 81, 73, 0.1)' : 'rgba(207, 34, 46, 0.08)';

  const text = { color: colors.foreground, fontSize: 13, lineHeight: 19 };
  const muted = { color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 };
  const ignoredResolved = !hasIgnored || allowIgnored;
  const ready = Boolean(plan && hardBlockers.length === 0 && ignoredResolved && (plan.prState === 'MERGED' || acknowledge));

  const phaseKey = {
    cleaning: 'cleanupCleaning',
    archive_pending: 'cleanupArchivePending',
    done: 'cleanupDone',
    failed: 'cleanupFailed',
    unknown: 'cleanupUnknown',
  } as const;
  const blockerLabels = {
    changes: 'cleanupChanges',
    ignored: 'cleanupIgnored',
    locked: 'cleanupLocked',
    busy: 'cleanupBusy',
    agents_busy: 'cleanupAgentsBusy',
    shared: 'cleanupShared',
    head_changed: 'cleanupHeadChanged',
  } as const;

  const confirmLabel = uncertain
    ? t('cleanupCheckResult')
    : busy
      ? t('cleanupStarting')
      : hasIgnored && allowIgnored
        ? t('cleanupConfirmWithIgnored')
        : t('cleanupConfirm');

  return (
    <Modal open={open} onOpenChange={(value) => { if (!value && !busy) onClose(); }} title={t('cleanupTitle')}>
      <Modal.Content contentContainerStyle={{ padding: 0, gap: 0 }}>
        <ScrollView
          style={{ maxHeight: 480 }}
          contentContainerStyle={{ paddingHorizontal: 18, paddingVertical: 14, gap: 12 }}
        >
          {result ? (
            <View style={{ gap: 12 }}>
              <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                {result.phase === 'cleaning' ? (
                  <Spinner size={18} color={colors.accent} />
                ) : (
                  <Icon
                    name={result.phase === 'done' ? 'CircleCheck' : 'CircleAlert'}
                    size={18}
                    color={result.phase === 'done' ? colors.statusSuccess : colors.statusWarning}
                  />
                )}
                <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: '600', flex: 1 }}>
                  {t(phaseKey[result.phase])}
                </Text>
              </View>
              <View style={{ padding: 10, borderRadius: 8, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, gap: 4 }}>
                <Text selectable style={{ color: colors.foreground, fontSize: 12, fontWeight: '500' }}>
                  {shortPath(result.root)}
                </Text>
                <Text style={muted}>
                  {t(
                    result.phase === 'archive_pending'
                      ? 'cleanupArchivePendingHelp'
                      : result.phase === 'done'
                        ? result.archive
                          ? 'cleanupDoneArchiveHelp'
                          : 'cleanupDoneHelp'
                        : result.phase === 'unknown'
                          ? 'cleanupUnknownHelp'
                          : 'cleanupProgressHelp',
                  )}
                </Text>
                {result.recoveryRef ? (
                  <Text selectable style={{ ...muted, fontSize: 11, marginTop: 2 }}>
                    {t('cleanupRecovery')} {result.recoveryRef}
                  </Text>
                ) : null}
              </View>
              {result.error ? (
                <View style={{ padding: 10, borderRadius: 8, backgroundColor: dangerBg, borderWidth: 1, borderColor: colors.statusDanger }}>
                  <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 18 }}>{translateBackend(result.error)}</Text>
                </View>
              ) : null}
              {result.workspaceCleanup
                ?.filter((w) => w.state === 'retained')
                .map((w) => (
                  <View
                    key={w.id}
                    style={{ padding: 10, gap: 4, borderRadius: 8, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border }}
                  >
                    <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: '600' }}>
                      {t('cleanupWorkspaceRetained')} · {w.name}
                    </Text>
                    <Text style={muted}>
                      {t(
                        ({
                          agents: 'cleanupWorkspaceAgents',
                          terminals: 'cleanupWorkspaceTerminals',
                          scripts: 'cleanupWorkspaceScripts',
                          owned_worktree: 'cleanupWorkspaceOwned',
                          changed: 'cleanupWorkspaceChanged',
                        } as const)[w.reason ?? 'changed'],
                      )}
                    </Text>
                    <Text selectable style={{ ...muted, fontSize: 11 }}>
                      {shortPath(w.directory)}
                    </Text>
                  </View>
                ))}
            </View>
          ) : preview.isPending && workspaceId ? (
            <View style={{ paddingVertical: 28, alignItems: 'center', gap: 10 }}>
              <Spinner size={18} color={colors.accent} />
              <Text style={muted}>{t('cleanupChecking')}</Text>
            </View>
          ) : preview.error ? (
            <View style={{ padding: 12, borderRadius: 8, backgroundColor: dangerBg, borderWidth: 1, borderColor: colors.statusDanger }}>
              <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 18 }}>
                {translateBackend(preview.error.message)}
              </Text>
            </View>
          ) : plan ? (
            <>
              {/* 1. Worktree summary card */}
              <View style={{ padding: 12, borderRadius: 8, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Icon name="GitBranch" size={14} color={colors.foregroundMuted} />
                  <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 14, fontWeight: '600', flex: 1 }}>
                    {plan.branch ?? t('cleanupDetached')}
                  </Text>
                  <View
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 2,
                      borderRadius: 999,
                      backgroundColor: plan.prState === 'MERGED' ? mergedBg : colors.surface2,
                    }}
                  >
                    <Text
                      style={{
                        fontSize: 11,
                        fontWeight: '600',
                        color: plan.prState === 'MERGED' ? mergedColor : colors.foregroundMuted,
                      }}
                    >
                      {plan.prNumber ? `PR #${plan.prNumber} · ` : ''}
                      {plan.prState === 'MERGED' ? t('prMerged') : t('cleanupPrUnmerged')}
                    </Text>
                  </View>
                </View>

                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Text selectable numberOfLines={1} style={{ ...muted, fontSize: 11, flexShrink: 1 }}>
                    {shortPath(plan.root)}
                  </Text>
                  <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4, backgroundColor: colors.surface0, borderWidth: 1, borderColor: colors.border }}>
                    <Text style={{ color: colors.foregroundMuted, fontSize: 10 }}>{plan.head.slice(0, 8)}</Text>
                  </View>
                </View>

                <Text style={{ ...muted, fontSize: 11, lineHeight: 16 }}>
                  {t('cleanupEffect')} {t('cleanupPreserve')}
                </Text>
              </View>

              {/* 2. Hard blockers (cannot be auto-deleted: dirty changes, locked, busy, shared, etc.) */}
              {hardBlockers.length > 0 ? (
                <View style={{ padding: 12, borderRadius: 8, backgroundColor: dangerBg, borderWidth: 1, borderColor: colors.statusDanger, gap: 6 }}>
                  {hardBlockers.map((code) => (
                    <View key={code} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
                      <Icon name="CircleAlert" size={14} color={colors.statusDanger} />
                      <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 18, flex: 1 }}>
                        {t(blockerLabels[code as keyof typeof blockerLabels] ?? 'cleanupBlocked')}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}

              {/* 3. Ignored files card — grouped cleanly + one-click opt-in to delete automatically */}
              {hasIgnored ? (
                <View
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    backgroundColor: allowIgnored ? colors.surface1 : warnBg,
                    borderWidth: 1,
                    borderColor: allowIgnored ? colors.border : colors.statusWarning,
                    gap: 10,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Icon
                      name={allowIgnored ? 'Trash2' : 'FileWarning'}
                      size={15}
                      color={allowIgnored ? colors.foregroundMuted : colors.statusWarning}
                    />
                    <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: '600', flex: 1 }}>
                      {t('cleanupIgnoredTitle', { count: ignoredTotal })}
                    </Text>
                    {plan.precious.length > 0 ? (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => setShowAllIgnored((v) => !v)}
                        style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 }}
                      >
                        <Text style={{ color: colors.accent, fontSize: 11, fontWeight: '500' }}>
                          {showAllIgnored ? t('cleanupIgnoredHideAll') : t('cleanupIgnoredShowAll', { count: ignoredTotal })}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>

                  {/* Compact grouped pills (or scrollable full list when expanded) */}
                  {!showAllIgnored ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                      {ignoredGroups.map((group) => (
                        <View
                          key={group.label}
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            borderRadius: 6,
                            backgroundColor: colors.surface0,
                            borderWidth: 1,
                            borderColor: colors.border,
                            maxWidth: '100%',
                          }}
                        >
                          <Icon
                            name={group.kind === 'folder' ? 'Folder' : 'File'}
                            size={12}
                            color={colors.foregroundMuted}
                          />
                          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 11, flexShrink: 1 }}>
                            {group.label}
                          </Text>
                          {group.kind === 'folder' ? (
                            <Text style={{ color: colors.foregroundMuted, fontSize: 10 }}>
                              {t('cleanupIgnoredFolderCount', { count: group.count })}
                            </Text>
                          ) : null}
                        </View>
                      ))}
                      {remainingCount > 0 ? (
                        <View style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
                          <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                            {t('cleanupIgnoredMore', { count: remainingCount })}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                  ) : (
                    <ScrollView
                      style={{
                        maxHeight: 140,
                        borderRadius: 6,
                        backgroundColor: colors.surface0,
                        borderWidth: 1,
                        borderColor: colors.border,
                      }}
                      contentContainerStyle={{ padding: 8, gap: 3 }}
                    >
                      {plan.precious.map((filePath) => (
                        <Text key={filePath} selectable style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>
                          {filePath}
                        </Text>
                      ))}
                      {remainingCount > 0 ? (
                        <Text style={{ color: colors.foregroundMuted, fontSize: 11, marginTop: 2 }}>
                          {t('cleanupIgnoredMore', { count: remainingCount })}
                        </Text>
                      ) : null}
                    </ScrollView>
                  )}

                  <View style={{ borderTopWidth: 1, borderColor: colors.border, paddingTop: 8 }}>
                    <Toggle
                      checked={allowIgnored}
                      disabled={uncertain || busy}
                      onPress={() => setAllowIgnored((v) => !v)}
                      label={t('cleanupAllowIgnored')}
                      description={t('cleanupAllowIgnoredHelp')}
                      colors={colors}
                    />
                  </View>
                </View>
              ) : null}

              {/* 4. Associated sessions */}
              <View style={{ gap: 6 }}>
                <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: '600' }}>
                  {t('cleanupSessions')}
                </Text>
                <View style={{ borderRadius: 8, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 10, paddingVertical: 8, gap: 6 }}>
                  {plan.agents.map((a) => {
                    const isRunning = a.status === 'running' || a.status === 'initializing';
                    return (
                      <View key={a.id} style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                        <Icon name="MessageSquare" size={13} color={colors.foregroundMuted} />
                        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 12, flex: 1 }}>
                          {a.title}
                        </Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                          <View
                            style={{
                              width: 6,
                              height: 6,
                              borderRadius: 3,
                              backgroundColor: isRunning ? colors.statusWarning : colors.statusSuccess,
                            }}
                          />
                          <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
                            {isRunning ? t('cleanupAgentRunning') : t('cleanupAgentIdle')}
                          </Text>
                        </View>
                      </View>
                    );
                  })}
                </View>
              </View>

              {/* 5. Options */}
              <View style={{ gap: 8 }}>
                <Toggle
                  checked={archive && plan.archiveAllowed}
                  disabled={!plan.archiveAllowed || uncertain || busy}
                  onPress={() => setArchive((v) => !v)}
                  label={t('cleanupArchive')}
                  colors={colors}
                />
                {!plan.archiveAllowed ? (
                  <View style={{ gap: 5, paddingLeft: 26 }}>
                    <Text style={muted}>{t('cleanupOtherWorktrees')}</Text>
                    {plan.otherWorktrees.map((w) => (
                      <View key={w.id} style={{ padding: 8, borderRadius: 6, backgroundColor: colors.surface1, borderWidth: 1, borderColor: colors.border, gap: 2 }}>
                        <Text style={{ color: colors.foreground, fontSize: 12, fontWeight: '500' }}>
                          {w.branch ?? t('cleanupDetached')}
                        </Text>
                        <Text selectable style={{ ...muted, fontSize: 11 }}>
                          {shortPath(w.root)}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
                {plan.prState !== 'MERGED' ? (
                  <Toggle
                    checked={acknowledge}
                    disabled={uncertain || busy}
                    onPress={() => setAcknowledge((v) => !v)}
                    label={t('cleanupUnmergedAck')}
                    colors={colors}
                  />
                ) : null}
              </View>
            </>
          ) : (
            <Text style={muted}>{t('cleanupNoWorkspace')}</Text>
          )}

          {error ? (
            <View style={{ padding: 10, borderRadius: 8, backgroundColor: dangerBg, borderWidth: 1, borderColor: colors.statusDanger }}>
              <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 18 }}>{error}</Text>
            </View>
          ) : null}
        </ScrollView>

        {/* Pinned clean footer */}
        <View
          style={{
            borderTopWidth: 1,
            borderColor: colors.border,
            paddingHorizontal: 18,
            paddingVertical: 12,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
          }}
        >
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {result?.phase === 'failed' ? (
              <Action
                label={t('cleanupRecheck')}
                icon="RefreshCw"
                onPress={() => {
                  setResult(undefined);
                  setUncertain(false);
                  setError('');
                  void preview.refetch();
                }}
                colors={colors}
              />
            ) : !result && !uncertain ? (
              <Action
                label={t('cleanupRecheck')}
                icon="RefreshCw"
                onPress={() => void preview.refetch()}
                disabled={busy || !workspaceId || preview.isFetching}
                colors={colors}
              />
            ) : null}
          </View>

          <View style={{ flexDirection: 'row', gap: 8 }}>
            {result?.phase === 'done' && result.archive && result.workspaceCleanup?.some((w) => w.state === 'retained') ? (
              <Action label={t('cleanupRecheckWorkspace')} onPress={() => void retryArchive()} disabled={busy} colors={colors} />
            ) : null}
            {result?.phase === 'archive_pending' ? (
              <Action label={t('cleanupRetryArchive')} onPress={() => void retryArchive()} disabled={busy} colors={colors} primary />
            ) : !result && plan ? (
              <>
                <Action label={t('cleanupCancel')} onPress={onClose} disabled={busy} colors={colors} />
                <Action label={confirmLabel} onPress={() => void confirm()} disabled={busy || !ready} colors={colors} primary />
              </>
            ) : (
              <Action label={t('cleanupClose')} onPress={onClose} disabled={busy} colors={colors} />
            )}
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}

function Toggle({
  checked,
  disabled,
  label,
  description,
  onPress,
  colors,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  description?: string;
  onPress(): void;
  colors: Colors;
}) {
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        gap: 9,
        alignItems: 'flex-start',
        paddingVertical: 2,
        opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
      })}
    >
      <View
        style={{
          width: 16,
          height: 16,
          marginTop: 2,
          borderRadius: 4,
          borderWidth: 1,
          borderColor: checked ? colors.accent : colors.border,
          backgroundColor: checked ? colors.accent : 'transparent',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {checked ? <Icon name="Check" size={11} color={colors.accentForeground} /> : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 18, fontWeight: '500' }}>{label}</Text>
        {description ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 11, lineHeight: 16 }}>{description}</Text>
        ) : null}
      </View>
    </Pressable>
  );
}

function Action({
  label,
  icon,
  onPress,
  disabled,
  primary,
  colors,
}: {
  label: string;
  icon?: string;
  onPress(): void;
  disabled?: boolean;
  primary?: boolean;
  colors: Colors;
}) {
  const [hover, setHover] = useState(false);
  const bg = primary ? colors.accent : hover ? colors.surface2 : colors.surface1;
  const fg = primary ? colors.accentForeground : colors.foreground;
  const border = primary ? colors.accent : colors.border;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={({ pressed }) => ({
        minHeight: 32,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: border,
        backgroundColor: bg,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        opacity: disabled ? 0.45 : pressed ? 0.8 : 1,
      })}
    >
      {icon ? <Icon name={icon} size={13} color={fg} /> : null}
      <Text style={{ color: fg, fontSize: 12, fontWeight: '500' }}>{label}</Text>
    </Pressable>
  );
}

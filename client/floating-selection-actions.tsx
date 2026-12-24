import { useState } from "react";
import { Animated, Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import type { Animated as NativeAnimated } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { codeReviewPalette } from "../shared/appearance";
import type { Colors } from "./review-ui";
import { useMessages } from "./messages";

/**
 * A small floating pill for the selected lines: icon + label actions, then icon-only Copy and Close.
 * It sizes to its content (the 320px width is only the maximum the positioning clamps against).
 */
export function FloatingSelectionActions({ colors, x, y, width, compact, onHeight, onExplain, onChange, onCopy, onClose }: { colors: Colors; x: NativeAnimated.Value; y: NativeAnimated.Value; width: number; compact: boolean; onHeight(height: number): void; onExplain(): void; onChange(): void; onCopy(): void; onClose(): void }) {
  const { t } = useMessages();
  const palette = codeReviewPalette(colors.surface0);
  return <Animated.View testID="host-desk-selection-actions" onLayout={(event) => { const height = event.nativeEvent.layout.height; if (height > 0) onHeight(height); }}
    style={[{ position: "absolute", top: 0, left: 0, maxWidth: width, zIndex: 2, transform: [{ translateX: x }, { translateY: y }], padding: 3, backgroundColor: palette.raised, borderWidth: 1, borderColor: palette.raisedBorder, borderRadius: 8, elevation: 6 },
      Platform.OS === "web" ? ({ boxShadow: palette.shadow } as unknown as ViewStyle) : { shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: { width: 0, height: 6 } }]}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", alignContent: "center", gap: 2 }}>
      <Action compact={compact} hover={palette.raisedHover} colors={colors} icon="Lightbulb" label={t("explainCode")} onPress={onExplain} />
      <Action compact={compact} hover={palette.raisedHover} colors={colors} icon="Pencil" label={t("requestChange")} onPress={onChange} />
      <View style={{ width: 1, height: compact ? 20 : 16, marginHorizontal: 3, backgroundColor: palette.raisedBorder }} />
      <Action compact={compact} hover={palette.raisedHover} colors={colors} icon="Copy" label={t("copyCode")} iconOnly onPress={onCopy} />
      <Action compact={compact} hover={palette.raisedHover} colors={colors} icon="X" label={t("clearSelection")} iconOnly onPress={onClose} />
    </View>
  </Animated.View>;
}

function Action({ compact, hover: hoverColor, colors, icon, label, iconOnly = false, onPress }: { compact: boolean; hover: string; colors: Colors; icon: string; label: string; iconOnly?: boolean; onPress(): void }) {
  const [hover, setHover] = useState(false);
  const color = iconOnly && !hover ? colors.foregroundMuted : colors.foreground;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} onHoverIn={() => setHover(true)} onHoverOut={() => setHover(false)}
    style={{ minHeight: compact ? 44 : 28, justifyContent: "center" }}>
    {({ pressed }) => <View style={{ height: compact ? 32 : 28, minWidth: compact ? 32 : 28, paddingHorizontal: iconOnly ? 0 : 8, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderRadius: 5, backgroundColor: hover || pressed ? hoverColor : "transparent", opacity: pressed ? 0.8 : 1 }}>
      <Icon name={icon} size={14} color={color} />
      {iconOnly ? null : <Text numberOfLines={1} style={{ color, fontSize: 12, lineHeight: 16, fontWeight: "500" }}>{label}</Text>}
    </View>}
  </Pressable>;
}

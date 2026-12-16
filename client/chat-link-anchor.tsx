import { useEffect, type ComponentType } from "react";
import { Platform, View } from "react-native";
import { useAgent, type PluginChatFooterItemProps } from "@getpaseo/plugin/client";
import { useToast, type ToastApi } from "@getpaseo/plugin/client/ui";
import { useAgentBinding, type DevSpaceBindingStore } from "./binding-store";
import { chatLinkAnchorProps } from "./web";

/**
 * Renders a zero-size DOM scope marker inside `[data-testid="agent-chat-scroll"]`
 * strictly for DevSpace-bound sessions on web/desktop, leaving non-DevSpace chats,
 * empty chats, and mobile platforms completely untouched.
 */
export function createChatLinkAnchor(
  instId: string,
  store: DevSpaceBindingStore,
  registerToast?: (toast: ToastApi) => () => void,
  registerHostId?: (hostId: string) => void,
): ComponentType<PluginChatFooterItemProps> {
  return function ChatLinkAnchor({ agentId, host }: PluginChatFooterItemProps) {
    const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
    const binding = useAgentBinding(store, agentId);
    const toast = useToast();

    useEffect(() => registerToast?.(toast), [toast]);
    useEffect(() => { registerHostId?.(host.id); }, [host.id]);

    if (Platform.OS !== "web" || !binding?.hasDevSpaceSession || !workspaceId) {
      return null;
    }

    return (
      <View
        pointerEvents="none"
        accessible={false}
        style={{ height: 0, width: 0, overflow: "hidden" }}
        {...chatLinkAnchorProps({
          instId,
          agentId,
          paseoWorkspaceId: workspaceId,
          roots: binding.roots,
        })}
      />
    );
  };
}

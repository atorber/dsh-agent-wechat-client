import type { NativeGroup, NativeGroupCreateRequest, NativeGroupMember, NativeGroupMemberLookup, NativeOperation, NativePage, TypingMode, TypingUpdate } from "./native.generated.js";
import { NativeDaemonMethods } from "./native-daemon.ts";
import type { NativeListOptions } from "./native-transport.ts";
/** Groups saved in the profile, live group lookups, and group and chat setting changes. */
export declare class NativeGroupMethods extends NativeDaemonMethods {
    groups(accountId: string, options?: string | NativeListOptions, signal?: AbortSignal): Promise<NativePage<NativeGroup>>;
    group(accountId: string, roomId: string, signal?: AbortSignal): Promise<NativeGroup>;
    groupMembers(accountId: string, roomId: string, options?: string | NativeListOptions, signal?: AbortSignal): Promise<NativePage<NativeGroupMember>>;
    groupMember(accountId: string, roomId: string, username: string, signal?: AbortSignal): Promise<NativeGroupMemberLookup>;
    private groupMutation;
    /** A repeated key returns the same operation. Uncertain mutations must be inspected, never repeated with a new key. */
    createGroup(accountId: string, input: NativeGroupCreateRequest, key: string, signal?: AbortSignal): Promise<NativeOperation>;
    renameGroup(accountId: string, groupId: string, name: string, key: string, signal?: AbortSignal): Promise<NativeOperation>;
    leaveGroup(accountId: string, groupId: string, key: string, signal?: AbortSignal): Promise<NativeOperation>;
    addGroupMembers(accountId: string, groupId: string, members: string[], key: string, signal?: AbortSignal): Promise<NativeOperation>;
    removeGroupMembers(accountId: string, groupId: string, members: string[], key: string, signal?: AbortSignal): Promise<NativeOperation>;
    setMyGroupName(accountId: string, groupId: string, displayName: string, key?: string, signal?: AbortSignal): Promise<NativeOperation>;
    clearGroupAnnouncement(accountId: string, groupId: string, key?: string, signal?: AbortSignal): Promise<NativeOperation>;
    /** Set your private remark for the group, which only this account sees. An empty string clears it. */
    setGroupRemark(accountId: string, groupId: string, remark: string, signal?: AbortSignal): Promise<NativeOperation>;
    /** Save the group to Contacts, or remove it from Contacts. You stay in the group either way. */
    setGroupSavedToContacts(accountId: string, groupId: string, saved: boolean, signal?: AbortSignal): Promise<NativeOperation>;
    /**
     * Publish a text-only announcement in the group. WeChat lets only the owner and administrators publish.
     * Members see it, so keep the same key after an uncertain result and inspect the operation instead of sending again.
     */
    publishGroupAnnouncement(accountId: string, groupId: string, text: string, key: string, signal?: AbortSignal): Promise<NativeOperation>;
    /**
     * Fetch a joined group's invite QR code live from WeChat. It is valid for about 7 days and is not saved.
     * `url` is the code's text when WeChat sent it, and null otherwise.
     */
    groupQrCode(accountId: string, groupId: string, signal?: AbortSignal): Promise<{
        bytes: Uint8Array;
        contentType: string;
        url: string | null;
    }>;
    setThreadMuted(accountId: string, threadId: string, muted: boolean, key?: string, signal?: AbortSignal): Promise<NativeOperation>;
    setThreadPinned(accountId: string, threadId: string, pinned: boolean, key?: string, signal?: AbortSignal): Promise<NativeOperation>;
    /** Fold a muted chat into "Minimized Groups" (a pinned one is also unpinned), or take it out. It sets a value, so after an uncertain result, send it again. */
    setThreadFolded(accountId: string, threadId: string, folded: boolean, signal?: AbortSignal): Promise<NativeOperation>;
    /**
     * Send or clear a typing or voice-recording indicator for a 1:1 personal chat.
     * Best-effort; repeating it sets the same transient state and needs no idempotency key.
     */
    setThreadTyping(accountId: string, threadId: string, active: boolean, options?: {
        mode?: TypingMode;
        signal?: AbortSignal;
    }): Promise<TypingUpdate>;
    refreshGroup(accountId: string, roomId: string): Promise<NativeOperation>;
    refreshGroupMembers(accountId: string, roomId: string): Promise<NativeOperation>;
    syncGroups(accountId: string): Promise<NativeOperation>;
    /** Fetch one group's member list live from WeChat without saving it, optionally from a member-list version you already know. */
    lookupGroup(accountId: string, roomId: string, version?: number, signal?: AbortSignal): Promise<Record<string, unknown>>;
}
//# sourceMappingURL=native-groups.d.ts.map
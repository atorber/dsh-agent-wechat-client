import { NativeDaemonMethods } from "./native-daemon.js";
import { id, listQuery } from "./native-transport.js";
/** Groups saved in the profile, live group lookups, and group and chat setting changes. */
export class NativeGroupMethods extends NativeDaemonMethods {
    groups(accountId, options, signal) {
        return this.request(`v1/accounts/${id(accountId)}/groups${listQuery(options)}`, { signal });
    }
    group(accountId, roomId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/groups/${id(roomId)}`, { signal });
    }
    groupMembers(accountId, roomId, options, signal) {
        return this.request(`v1/accounts/${id(accountId)}/groups/${id(roomId)}/members${listQuery(options)}`, { signal });
    }
    groupMember(accountId, roomId, username, signal) {
        return this.request(`v1/accounts/${id(accountId)}/groups/${id(roomId)}/members/${id(username)}`, { signal });
    }
    async groupMutation(accountId, path, method, body, key, action, target, signal) {
        // Settings changes (own display name, the group's remark, saving it to
        // Contacts, mute, pin, fold, clearing the announcement) set a value, so
        // the daemon needs no key for them; every other group change does.
        const repeatable = ["my_name", "remark", "save_to_contacts", "mute", "pin", "fold", "clear_announcement"].includes(action);
        if (key === undefined ? !repeatable : typeof key !== "string" || !key || key.length > 200 || /[\u0000-\u001f\u007f]/.test(key))
            throw new Error("A stable group idempotency key is required");
        const operation = await this.request(`v1/accounts/${id(accountId)}/${path}`, {
            method,
            body: JSON.stringify(body),
            ...(key === undefined ? {} : { headers: { "Idempotency-Key": key } }),
            signal,
        });
        const result = operation?.result;
        // A WeCom chat's pin, mute or fold is a contact change, answered with a contact operation.
        const kinds = ["pin", "mute", "fold"].includes(action) ? ["group_mutation", "contact_mutation"] : ["group_mutation"];
        if (!operation ||
            operation.accountId !== accountId ||
            !kinds.includes(operation.kind) ||
            typeof operation.id !== "string" ||
            !operation.id ||
            !result ||
            result.action !== action ||
            result.targetId !== target)
            throw new Error("Native group operation identity is invalid");
        return operation;
    }
    /** A repeated key returns the same operation. Uncertain mutations must be inspected, never repeated with a new key. */
    createGroup(accountId, input, key, signal) {
        return this.groupMutation(accountId, "groups", "POST", input, key, "create", null, signal);
    }
    renameGroup(accountId, groupId, name, key, signal) {
        return this.groupMutation(accountId, `groups/${id(groupId)}`, "PATCH", { name }, key, "rename", groupId, signal);
    }
    leaveGroup(accountId, groupId, key, signal) {
        return this.groupMutation(accountId, `groups/${id(groupId)}/leave`, "POST", {}, key, "leave", groupId, signal);
    }
    addGroupMembers(accountId, groupId, members, key, signal) {
        return this.groupMutation(accountId, `groups/${id(groupId)}/members`, "POST", { members }, key, "add_members", groupId, signal);
    }
    removeGroupMembers(accountId, groupId, members, key, signal) {
        return this.groupMutation(accountId, `groups/${id(groupId)}/members`, "DELETE", { members }, key, "remove_members", groupId, signal);
    }
    setMyGroupName(accountId, groupId, displayName, key, signal) {
        return this.groupMutation(accountId, `groups/${id(groupId)}/my-name`, "PUT", { displayName }, key, "my_name", groupId, signal);
    }
    clearGroupAnnouncement(accountId, groupId, key, signal) {
        return this.groupMutation(accountId, `groups/${id(groupId)}/announcement`, "DELETE", {}, key, "clear_announcement", groupId, signal);
    }
    /** Set your private remark for the group, which only this account sees. An empty string clears it. */
    setGroupRemark(accountId, groupId, remark, signal) {
        return this.groupMutation(accountId, `groups/${id(groupId)}`, "PATCH", { remark }, undefined, "remark", groupId, signal);
    }
    /** Save the group to Contacts, or remove it from Contacts. You stay in the group either way. */
    setGroupSavedToContacts(accountId, groupId, saved, signal) {
        if (typeof saved !== "boolean")
            throw new Error("Saved to Contacts must be a boolean");
        return this.groupMutation(accountId, `groups/${id(groupId)}`, "PATCH", { savedToContacts: saved }, undefined, "save_to_contacts", groupId, signal);
    }
    /**
     * Publish a text-only announcement in the group. WeChat lets only the owner and administrators publish.
     * Members see it, so keep the same key after an uncertain result and inspect the operation instead of sending again.
     */
    publishGroupAnnouncement(accountId, groupId, text, key, signal) {
        return this.groupMutation(accountId, `groups/${id(groupId)}/announcement`, "PUT", { text }, key, "set_announcement", groupId, signal);
    }
    /**
     * Fetch a joined group's invite QR code live from WeChat. It is valid for about 7 days and is not saved.
     * `url` is the code's text when WeChat sent it, and null otherwise.
     */
    async groupQrCode(accountId, groupId, signal) {
        const response = await this.response(`v1/accounts/${id(accountId)}/groups/${id(groupId)}/qr-code`, { signal });
        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.startsWith("image/")) {
            await response.body?.cancel();
            throw new Error("Group QR code response is not an image");
        }
        return { bytes: await this.readBounded(response, 4 * 1024 * 1024), contentType, url: response.headers.get("x-qr-code-url") };
    }
    setThreadMuted(accountId, threadId, muted, key, signal) {
        return this.groupMutation(accountId, `threads/${id(threadId)}/notifications`, "PUT", { muted }, key, "mute", threadId, signal);
    }
    setThreadPinned(accountId, threadId, pinned, key, signal) {
        if (typeof pinned !== "boolean")
            throw new Error("Thread pinned state must be a boolean");
        return this.groupMutation(accountId, `threads/${id(threadId)}/pin`, "PUT", { pinned }, key, "pin", threadId, signal);
    }
    /** Fold a muted chat into "Minimized Groups" (a pinned one is also unpinned), or take it out. It sets a value, so after an uncertain result, send it again. */
    setThreadFolded(accountId, threadId, folded, signal) {
        if (typeof folded !== "boolean")
            throw new Error("Thread folded state must be a boolean");
        return this.groupMutation(accountId, `threads/${id(threadId)}/fold`, "PUT", { folded }, undefined, "fold", threadId, signal);
    }
    /**
     * Send or clear a typing or voice-recording indicator for a 1:1 personal chat.
     * Best-effort; repeating it sets the same transient state and needs no idempotency key.
     */
    setThreadTyping(accountId, threadId, active, options) {
        if (typeof active !== "boolean")
            throw new Error("Thread typing state must be a boolean");
        const body = options?.mode ? { active, mode: options.mode } : { active };
        return this.request(`v1/accounts/${id(accountId)}/threads/${id(threadId)}/typing`, {
            method: "PUT",
            body: JSON.stringify(body),
            signal: options?.signal,
        });
    }
    refreshGroup(accountId, roomId) {
        return this.request(`v1/accounts/${id(accountId)}/groups/${id(roomId)}/refresh`, { method: "POST", body: "{}" });
    }
    refreshGroupMembers(accountId, roomId) {
        return this.request(`v1/accounts/${id(accountId)}/groups/${id(roomId)}/members/refresh`, { method: "POST", body: "{}" });
    }
    syncGroups(accountId) {
        return this.request(`v1/accounts/${id(accountId)}/group-sync`, { method: "POST", body: "{}" });
    }
    /** Fetch one group's member list live from WeChat without saving it, optionally from a member-list version you already know. */
    lookupGroup(accountId, roomId, version, signal) {
        if (version !== undefined && (!Number.isInteger(version) || version < 0 || version > 0xffffffff))
            throw new Error("Invalid group member-list version");
        const query = version === undefined ? "" : `?version=${version}`;
        return this.request(`v1/accounts/${id(accountId)}/groups/${id(roomId)}/lookup${query}`, { signal });
    }
}
//# sourceMappingURL=native-groups.js.map
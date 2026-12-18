import { NativeCallsClient } from "./native-calls.js";
export * from "./native-calls.js";
function isValidQuoteSendReference(quote) {
    if (!quote || typeof quote !== "object" || Array.isArray(quote))
        return false;
    const ref = quote;
    if (Object.keys(ref).some((key) => key !== "messageId" && key !== "serverId"))
        return false;
    const hasMessageId = ref.messageId !== undefined;
    const hasServerId = ref.serverId !== undefined;
    if (!hasMessageId && !hasServerId)
        return false;
    if (hasMessageId && (typeof ref.messageId !== "string" || !ref.messageId || ref.messageId.length > 8192))
        return false;
    if (hasServerId && (typeof ref.serverId !== "string" || !/^[1-9]\d{0,19}$/.test(ref.serverId) || BigInt(ref.serverId) > 18446744073709551615n))
        return false;
    return true;
}
export { NATIVE_MAX_SOURCE_BYTES, NATIVE_MAX_ORDINARY_SOURCE_BYTES, NATIVE_MAX_VIDEO_SOURCE_BYTES } from "./native.generated.js";
import { NATIVE_MAX_SOURCE_BYTES } from "./native.generated.js";
import { decimal, id, listQuery, NativeApiError } from "./native-transport.js";
import { NativeProfileMethods } from "./native-profile.js";
export { NativeApiError, validateNativeBaseUrl } from "./native-transport.js";
export function isNativeTombstone(value) {
    const item = value;
    return item?.deleted === true && typeof item.id === "string" && typeof item.version === "string";
}
/** Validate a derived official notice without interpreting it as identity metadata. */
export function validateNativeRecallMetadata(value) {
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("Invalid native recall metadata");
    const recall = value;
    if (recall.replacementText != null &&
        (typeof recall.replacementText !== "string" ||
            !recall.replacementText ||
            recall.replacementText.length > 16384 ||
            new TextEncoder().encode(recall.replacementText).length > 16384 ||
            /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffe\uffff]/.test(recall.replacementText)))
        throw new Error("Invalid native recall metadata");
}
function validateMessageRecall(message) {
    if (message.recall != null)
        validateNativeRecallMetadata(message.recall);
}
export class NativeWeChatClient extends NativeProfileMethods {
    mediaBatchSupported = true;
    calls(accountId, webSocketFactory, options = {}) {
        return new NativeCallsClient({ baseUrl: this.baseUrl.toString(), token: this.token, accountId, webSocketFactory, ...options });
    }
    /** Read the current call snapshot and calling capabilities for an account. */
    callSnapshot(accountId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/calls/current`, { signal });
    }
    /** Issue a short-lived single-use browser WebSocket ticket for a calls socket. */
    issueCallTicket(accountId, request, signal) {
        return this.request(`v1/accounts/${id(accountId)}/calls/tickets`, { method: "POST", body: JSON.stringify(request), signal });
    }
    status() {
        return this.request("v1/status");
    }
    accounts() {
        return this.request("v1/accounts");
    }
    account(accountId) {
        return this.request(`v1/accounts/${id(accountId)}`);
    }
    createAccount(input) {
        const body = typeof input === "string" ? { id: input } : input;
        if (!body.id && !body.alias)
            throw new Error("Account ID or alias is required");
        return this.request("v1/accounts", { method: "POST", body: JSON.stringify(body) });
    }
    removeAccount(accountId, confirmAccountId) {
        if (accountId !== confirmAccountId)
            throw new Error("Account confirmation does not match");
        return this.request(`v1/accounts/${id(accountId)}`, { method: "DELETE", body: JSON.stringify({ confirmAccountId }) });
    }
    updateAccount(accountId, options) {
        return this.request(`v1/accounts/${id(accountId)}`, { method: "PATCH", body: JSON.stringify(options) });
    }
    accountSettings(accountId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/settings`, { signal });
    }
    updateAccountSettings(accountId, settings, signal) {
        if (!Number.isSafeInteger(settings.autoDownloadMaxBytes) || settings.autoDownloadMaxBytes < 0 || settings.autoDownloadMaxBytes > NATIVE_MAX_SOURCE_BYTES)
            throw new Error("Invalid automatic download limit");
        return this.request(`v1/accounts/${id(accountId)}/settings`, { method: "PATCH", body: JSON.stringify(settings), signal });
    }
    capabilities(accountId) {
        return this.request(`v1/accounts/${id(accountId)}/capabilities`);
    }
    connect(accountId) {
        return this.request(`v1/accounts/${id(accountId)}/connect`, { method: "POST", body: "{}" });
    }
    sync(accountId) {
        return this.request(`v1/accounts/${id(accountId)}/sync`, { method: "POST", body: "{}" });
    }
    /** Attach stopped official files on the daemon host; requires global admin. */
    prepareOfficialProfile(options = {}) {
        return this.request("v1/profiles/official", { method: "POST", body: JSON.stringify(options) });
    }
    login(accountId, options = {}, key) {
        if (key != null && (!key || key.length > 200 || /[\r\n]/.test(key)))
            throw new Error("Invalid login idempotency key");
        return this.request(`v1/accounts/${id(accountId)}/auth/login`, {
            method: "POST",
            headers: key ? { "Idempotency-Key": key } : undefined,
            body: JSON.stringify(options),
        });
    }
    operation(accountId, operationId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/account-operations/${id(operationId)}`, { signal });
    }
    /** Submit once with a stable key; inspect the returned operation after uncertainty. */
    async recallMessage(accountId, messageId, serverId, idempotencyKey, signal) {
        if (typeof serverId !== "string" || !/^[1-9]\d{0,19}$/.test(serverId) || BigInt(serverId) > 18446744073709551615n)
            throw new Error("Invalid exact recall server ID");
        if (typeof idempotencyKey !== "string" || !idempotencyKey || idempotencyKey.length > 200 || /[\r\n]/.test(idempotencyKey))
            throw new Error("Invalid recall idempotency key");
        const operation = await this.request(`v1/accounts/${id(accountId)}/messages/${id(messageId)}/recall`, {
            method: "POST",
            headers: { "Idempotency-Key": idempotencyKey },
            body: JSON.stringify({ serverId }),
            signal,
        });
        if (!operation ||
            operation.accountId !== accountId ||
            operation.kind !== "message_recall" ||
            typeof operation.id !== "string" ||
            !operation.id ||
            typeof operation.state !== "string")
            throw new Error("Native recall operation identity is invalid");
        return operation;
    }
    /** Transfers still waiting for their receiver, newest first, read from the saved profile. */
    pendingTransfers(accountId, direction, signal) {
        const query = direction ? `?${new URLSearchParams({ direction })}` : "";
        return this.request(`v1/accounts/${id(accountId)}/transfers${query}`, { signal });
    }
    /**
     * Accept or send back the transfer in a received message. The daemon checks the transfer is still pending,
     * sends the action once and checks again; the result says how it ended. Calling it again is safe: it checks first.
     */
    async actOnTransfer(accountId, messageId, action, signal) {
        if (action !== "accept" && action !== "refuse")
            throw new Error("Invalid transfer action");
        return this.request(`v1/accounts/${id(accountId)}/messages/${id(messageId)}/transfer/${action}`, {
            method: "POST",
            signal,
        });
    }
    cancelOperation(accountId, operationId) {
        return this.request(`v1/accounts/${id(accountId)}/account-operations/${id(operationId)}`, { method: "DELETE" });
    }
    async qr(accountId, operationId, generation) {
        if (generation != null && (!Number.isSafeInteger(generation) || generation < 1))
            throw new Error("Invalid QR generation");
        const response = await this.response(`v1/accounts/${id(accountId)}/account-operations/${id(operationId)}/qr${generation == null ? "" : `?generation=${generation}`}`);
        if (!response.headers.get("content-type")?.startsWith("image/png"))
            throw new Error("Native login QR response is not PNG");
        return this.readBounded(response, 1024 * 1024);
    }
    disconnect(accountId) {
        return this.request(`v1/accounts/${id(accountId)}/auth/disconnect`, { method: "POST", body: "{}" });
    }
    logoutLocal(accountId) {
        return this.request(`v1/accounts/${id(accountId)}/auth/logout-local`, { method: "POST", body: "{}" });
    }
    logout(accountId, idempotencyKey) {
        if (!idempotencyKey || /[\r\n]/.test(idempotencyKey))
            throw new Error("An idempotency key is required");
        return this.request(`v1/accounts/${id(accountId)}/logout`, { method: "POST", headers: { "Idempotency-Key": idempotencyKey }, body: "{}" });
    }
    forgetCredentials(accountId, idempotencyKey, confirm) {
        if (confirm !== true || !idempotencyKey || /[\r\n]/.test(idempotencyKey))
            throw new Error("Explicit confirmation and an idempotency key are required");
        return this.request(`v1/accounts/${id(accountId)}/forget-credentials`, {
            method: "POST",
            headers: { "Idempotency-Key": idempotencyKey },
            body: JSON.stringify({ confirm: true }),
        });
    }
    threads(accountId, options) {
        return this.request(`v1/accounts/${id(accountId)}/threads${listQuery(options)}`);
    }
    contacts(accountId, options, signal) {
        return this.request(`v1/accounts/${id(accountId)}/contacts${listQuery(options)}`, { signal });
    }
    thread(accountId, threadId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/threads/${id(threadId)}`, { signal });
    }
    contact(accountId, username, signal) {
        return this.request(`v1/accounts/${id(accountId)}/contacts/${id(username)}`, { signal });
    }
    /** Look up one or two exact known usernames without saving them or proving friendship. */
    lookupContacts(accountId, ids, signal) {
        return this.request(`v1/accounts/${id(accountId)}/contacts/lookup`, { method: "POST", body: JSON.stringify({ ids }), signal });
    }
    /**
     * Search WeChat once. Returned recipient references are private and account/session bound.
     * Pass `{ query, groupId }` to find a WeCom (`@openim`) person in an `@chatroom` group they are in.
     */
    searchContacts(accountId, query, signal) {
        const body = typeof query === "string" ? { query } : query;
        return this.request(`v1/accounts/${id(accountId)}/search/contacts`, { method: "POST", body: JSON.stringify(body), signal });
    }
    /** Read incoming and outgoing request history from the official profile. */
    contactRequests(accountId, options, signal) {
        const query = new URLSearchParams();
        for (const [k, v] of Object.entries(options ?? {}))
            if (v != null)
                query.set(k, String(v));
        return this.request(`v1/accounts/${id(accountId)}/contact-requests${query.size ? `?${query}` : ""}`, { signal });
    }
    /** List saved favorites, newest change first. Reading the list also starts reading changes from WeChat in the background. */
    favorites(accountId, options, signal) {
        const query = new URLSearchParams();
        for (const [k, v] of Object.entries(options ?? {}))
            if (v != null)
                query.set(k, String(v));
        return this.request(`v1/accounts/${id(accountId)}/favorites${query.size ? `?${query}` : ""}`, { signal });
    }
    /** Read one saved favorite with the fields of its type. Attachments are described, not downloaded. */
    favorite(accountId, favoriteId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/favorites/${id(String(favoriteId))}`, { signal });
    }
    /** List the saved Favorites tags with how many favorites carry each. */
    favoriteTags(accountId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/favorite-tags`, { signal });
    }
    /**
     * Add a chat message (a text, link, location, picture or video), a piece of text on its own,
     * or a note (plain text, or ordered text, picture, video and file blocks) to Favorites on WeChat.
     * Adding the same message or text again moves its favorite to the top, so a repeat is safe.
     * Each note is new: adding the same note again makes a second note.
     * Uses `mediaTimeoutMs` (when longer than `timeoutMs`) because large files up to 200 MiB can take minutes to upload.
     */
    addFavorite(accountId, input) {
        return this.favoriteChange("favorites", accountId, "POST", input, Math.max(this.timeoutMs, this.mediaTimeoutMs));
    }
    /** Delete a favorite on WeChat. The change is sent once; after an uncertain result, read the favorite before sending it again. */
    deleteFavorite(accountId, favoriteId) {
        return this.favoriteChange(`favorites/${id(String(favoriteId))}`, accountId, "DELETE", undefined);
    }
    /** Add tags to a favorite and remove tags from it on WeChat, in one request. Names no tag has create tags. */
    updateFavoriteTags(accountId, favoriteId, change) {
        return this.favoriteChange(`favorites/${id(String(favoriteId))}`, accountId, "PATCH", change);
    }
    /**
     * Replace a note's text or blocks on WeChat, as WeChat's note editor saves an edit.
     * Pass a string (or `{ text }`) to replace the text while keeping stored pictures, videos and files,
     * or `{ blocks }` to set text and media in order (using `{ kind: "existing", dataId }` to keep stored items).
     * Sent once; if the note changed elsewhere (-435), saves the edit as a conflict-copy note
     * (`outcome: "conflict_copy"`, `conflictCopyId`) and leaves the original untouched.
     * Uses `mediaTimeoutMs` (when longer than `timeoutMs`) because large files up to 200 MiB can take minutes to upload.
     */
    editFavoriteNote(accountId, favoriteId, input) {
        return this.favoriteChange(`favorites/${id(String(favoriteId))}/note`, accountId, "PUT", typeof input === "string" ? { text: input } : input, Math.max(this.timeoutMs, this.mediaTimeoutMs));
    }
    /** Rename a Favorites tag on WeChat. */
    renameFavoriteTag(accountId, tagId, name) {
        return this.favoriteChange(`favorite-tags/${id(String(tagId))}`, accountId, "PATCH", { name });
    }
    /** Delete a Favorites tag on WeChat, which removes it from every favorite. */
    deleteFavoriteTag(accountId, tagId) {
        return this.favoriteChange(`favorite-tags/${id(String(tagId))}`, accountId, "DELETE", undefined);
    }
    favoriteChange(path, accountId, method, body, timeoutMs) {
        return this.request(`v1/accounts/${id(accountId)}/${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }, timeoutMs);
    }
    /** Read the current request version before accepting or deleting it. */
    contactRequest(accountId, requestId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/contact-requests/${id(requestId)}`, { signal });
    }
    async contactMutation(accountId, path, method, input, key, action, signal) {
        // `null` for a change that sets a value, which takes no key.
        if (key !== null && (!key || key.length > 200 || /[\u0000-\u001f\u007f]/.test(key)))
            throw Error("A stable contact idempotency key is required");
        const op = await this.request(`v1/accounts/${id(accountId)}/${path}`, {
            method,
            body: input == null ? undefined : JSON.stringify(input),
            ...(key === null ? {} : { headers: { "Idempotency-Key": key } }),
            signal,
        });
        if (op.accountId !== accountId || op.kind !== "contact_mutation" || !op.id || op.result?.action !== action)
            throw Error("Native contact operation identity is invalid");
        return op;
    }
    /** Submit one greeting. Keep the same key after an uncertain result. */
    sendContactRequest(accountId, input, key, signal) {
        return this.contactMutation(accountId, "contact-requests", "POST", input, key, "send_request", signal);
    }
    /** Accept the inspected version of an incoming request. */
    acceptContactRequest(accountId, requestId, input, key, signal) {
        return this.contactMutation(accountId, `contact-requests/${id(requestId)}/accept`, "POST", typeof input === "string" ? { expectedVersion: input } : input, key, "accept_request", signal);
    }
    /** Save privacy, the remark, the labels, a star or a block against the inspected version. It sets values, so after an uncertain result, send it again. */
    updateContact(accountId, username, input, signal) {
        const action = input.labelIds !== undefined
            ? "set_labels"
            : input.remark !== undefined
                ? "update_remark"
                : input.starred !== undefined
                    ? "star"
                    : input.blocked !== undefined
                        ? "block"
                        : "update_privacy";
        return this.contactMutation(accountId, `contacts/${id(username)}`, "PATCH", input, null, action, signal);
    }
    /** Delete this account's local request history; no server rejection or cancellation. Repeating it is harmless. */
    deleteContactRequest(accountId, requestId, expectedVersion, signal) {
        return this.contactMutation(accountId, `contact-requests/${id(requestId)}`, "DELETE", { expectedVersion }, null, "delete_request", signal);
    }
    /** Remove this account's contact relationship while preserving chat history. Repeating it is harmless. */
    removeContact(accountId, username, signal) {
        return this.contactMutation(accountId, `contacts/${id(username)}`, "DELETE", null, null, "remove_contact", signal);
    }
    /** Recover the original operation after losing its response; never resend with a new key. */
    contactMutationByKey(accountId, key, signal) {
        return this.request(`v1/accounts/${id(accountId)}/contact-mutations/by-idempotency-key?${new URLSearchParams({ key })}`, { signal });
    }
    refreshContact(accountId, username, signal) {
        return this.request(`v1/accounts/${id(accountId)}/contacts/${id(username)}/refresh`, { method: "POST", body: "{}", signal });
    }
    syncContacts(accountId) {
        return this.request(`v1/accounts/${id(accountId)}/contact-sync`, { method: "POST", body: "{}" });
    }
    async messages(accountId, threadId, options, signal) {
        const result = await this.request(`v1/accounts/${id(accountId)}/threads/${id(threadId)}/messages${listQuery(options)}`, {
            signal,
        });
        for (const msg of result.items) {
            if (isNativeTombstone(msg))
                continue;
            if (typeof msg.id !== "string" ||
                msg.accountId !== accountId ||
                msg.threadId !== threadId ||
                (msg.serverId != null && (typeof msg.serverId !== "string" || !/^\d+$/.test(msg.serverId))))
                throw new Error("Invalid native message identity");
            validateMessageRecall(msg);
        }
        return result;
    }
    async message(accountId, messageId) {
        const message = await this.request(`v1/accounts/${id(accountId)}/messages/${id(messageId)}`);
        if (message.id !== messageId ||
            message.accountId !== accountId ||
            (message.serverId != null && (typeof message.serverId !== "string" || !/^\d+$/.test(message.serverId))))
            throw new Error("Invalid native message identity");
        validateMessageRecall(message);
        return message;
    }
    /** Account-wide local search, with the daemon's query-bound opaque cursor. */
    async searchMessages(accountId, options, signal) {
        const result = await this.request(`v1/accounts/${id(accountId)}/messages${listQuery(options)}`, { signal });
        for (const message of result.items) {
            if (isNativeTombstone(message))
                continue;
            if (typeof message.id !== "string" ||
                message.accountId !== accountId ||
                typeof message.threadId !== "string" ||
                !message.threadId ||
                (message.serverId != null && (typeof message.serverId !== "string" || !/^\d+$/.test(message.serverId))))
                throw new Error("Invalid native archive message identity");
            validateMessageRecall(message);
        }
        return result;
    }
    /** Send text with optional group mentions and a quote of a locally stored message in the same chat.
     * Quoted-reply live acceptance and recipient rendering remain unverified; unsupported targets are rejected.
     */
    sendText(accountId, threadId, text, idempotencyKey, quoteOrOptions) {
        if (!idempotencyKey || /[\r\n]/.test(idempotencyKey))
            throw new Error("An idempotency key is required");
        const options = quoteOrOptions &&
            typeof quoteOrOptions === "object" &&
            !Array.isArray(quoteOrOptions) &&
            ("mentions" in quoteOrOptions || "quote" in quoteOrOptions || Object.keys(quoteOrOptions).length === 0)
            ? quoteOrOptions
            : undefined;
        const quote = options === undefined ? quoteOrOptions : options.quote;
        if (options && Object.keys(options).some((key) => key !== "mentions" && key !== "quote"))
            throw new Error("Invalid text send options");
        const mentions = options?.mentions;
        if (mentions !== undefined) {
            const ids = mentions?.userIds ?? [];
            if (!threadId.endsWith("@chatroom") ||
                !mentions ||
                typeof mentions !== "object" ||
                Array.isArray(mentions) ||
                Object.keys(mentions).some((key) => key !== "userIds" && key !== "all" && key !== "positions") ||
                (mentions.userIds !== undefined && !Array.isArray(mentions.userIds)) ||
                (mentions.all !== undefined && typeof mentions.all !== "boolean") ||
                !Array.isArray(ids) ||
                ids.length > 128 ||
                new Set(ids).size !== ids.length ||
                (mentions.all === true) === ids.length > 0 ||
                ids.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_@.-]{1,256}$/.test(id) || id === "notify@all"))
                throw new Error("Invalid text mentions");
            const positions = mentions.positions ?? [];
            if ((mentions.positions !== undefined && !Array.isArray(mentions.positions)) || positions.length > 256)
                throw new Error("Invalid text mentions");
            if (positions.length) {
                const boundary = (offset) => !(offset > 0 &&
                    offset < text.length &&
                    text.charCodeAt(offset - 1) >= 0xd800 &&
                    text.charCodeAt(offset - 1) <= 0xdbff &&
                    text.charCodeAt(offset) >= 0xdc00 &&
                    text.charCodeAt(offset) <= 0xdfff);
                const covered = new Set();
                const recipients = mentions.all === true ? 1 : ids.length;
                let previous = 0;
                if (!text || text.includes("\0") || new TextEncoder().encode(text).length > 65536)
                    throw new Error("Invalid text mentions");
                for (const position of positions) {
                    if (!position ||
                        typeof position !== "object" ||
                        Array.isArray(position) ||
                        Object.keys(position).some((key) => !["start", "end", "index"].includes(key)) ||
                        !Number.isSafeInteger(position.start) ||
                        !Number.isSafeInteger(position.end) ||
                        !Number.isSafeInteger(position.index) ||
                        position.start < previous ||
                        position.start >= position.end ||
                        position.end > text.length ||
                        position.index < 0 ||
                        position.index >= recipients ||
                        !boundary(position.start) ||
                        !boundary(position.end))
                        throw new Error("Invalid text mentions");
                    const span = text.slice(position.start, position.end);
                    const label = span.slice(1, -1);
                    if (!span.startsWith("@") ||
                        !span.endsWith("\u2005") ||
                        !label.trim() ||
                        new TextEncoder().encode(label).length > 1024 ||
                        /[\u0000-\u001f\u007f-\u009f\u2005\ud800-\udfff]/u.test(label))
                        throw new Error("Invalid text mentions");
                    covered.add(position.index);
                    previous = position.end;
                }
                if (covered.size !== recipients)
                    throw new Error("Invalid text mentions");
            }
        }
        if (quote !== undefined && !isValidQuoteSendReference(quote))
            throw new Error("Invalid quote message identity");
        const input = quote === undefined && mentions === undefined
            ? { threadId, text }
            : { kind: "text", threadId, text, ...(quote !== undefined && { quote }), ...(mentions !== undefined && { mentions }) };
        return this.request(`v1/accounts/${id(accountId)}/sends`, { method: "POST", headers: { "Idempotency-Key": idempotencyKey }, body: JSON.stringify(input) });
    }
    send(accountId, sendId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/sends/${id(sendId)}`, { signal });
    }
    sendShare(accountId, input, key, signal) {
        if (!key || key.length > 200 || /[\u0000-\u001f\u007f]/.test(key))
            throw new Error("An idempotency key is required");
        return this.request(`v1/accounts/${id(accountId)}/sends`, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify(input), signal });
    }
    /** Send a contact card (`"self"`, a contact ID, or an Official Account ID) to a conversation. */
    sendContactCard(accountId, input, key, signal) {
        if (!key || key.length > 200 || /[\u0000-\u001f\u007f]/.test(key))
            throw new Error("An idempotency key is required");
        return this.request(`v1/accounts/${id(accountId)}/sends`, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify(input), signal });
    }
    /** Start a Group Note (接龙) in a group, or add an entry to one with `joinMessageId`. */
    sendGroupNote(accountId, input, key, signal) {
        if (!key || key.length > 200 || /[\u0000-\u001f\u007f]/.test(key))
            throw new Error("An idempotency key is required");
        return this.request(`v1/accounts/${id(accountId)}/sends`, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify(input), signal });
    }
    /** Pat a member of a chat (拍一拍). `referenceMessageId` is the message whose sender is patted. */
    sendPat(accountId, input, key, signal) {
        if (!key || key.length > 200 || /[\u0000-\u001f\u007f]/.test(key))
            throw new Error("An idempotency key is required");
        return this.request(`v1/accounts/${id(accountId)}/sends`, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify(input), signal });
    }
    /** Forward one or more local messages to a single destination chat (one by one or combined). */
    async forwardMessages(accountId, input, key, signal) {
        if (typeof key !== "string" || !key || key.length > 200 || /[\u0000-\u001f\u007f]/.test(key))
            throw new Error("A stable forward idempotency key is required");
        const operation = await this.request(`v1/accounts/${id(accountId)}/forwards`, {
            method: "POST",
            headers: { "Idempotency-Key": key },
            body: JSON.stringify(input),
            signal,
        });
        if (!operation ||
            operation.accountId !== accountId ||
            operation.kind !== "message_forward" ||
            typeof operation.id !== "string" ||
            !operation.id ||
            typeof operation.state !== "string") {
            throw new Error("Native forward operation identity is invalid");
        }
        return operation;
    }
    /** Inspect a message-forward operation using its original idempotency key. */
    forwardByKey(accountId, key, signal) {
        if (typeof key !== "string" || !key || key.length > 200 || /[\u0000-\u001f\u007f]/.test(key))
            throw new Error("Invalid idempotency key");
        return this.request(`v1/accounts/${id(accountId)}/forwards/by-idempotency-key?${new URLSearchParams({ key })}`, { signal });
    }
    /** Preview files, fallbacks and estimated sizes for a multi-select message download without starting transfers. */
    previewMessageDownload(accountId, input, signal) {
        return this.request(`v1/accounts/${id(accountId)}/downloads/preview`, {
            method: "POST",
            body: JSON.stringify(input),
            signal,
        });
    }
    /** Start an ephemeral download bundle for one or more stored messages. */
    createMessageDownload(accountId, input, signal) {
        return this.request(`v1/accounts/${id(accountId)}/downloads`, {
            method: "POST",
            body: JSON.stringify(input),
            signal,
        });
    }
    /** Inspect the live progress and resolved items of an ephemeral download bundle. */
    messageDownload(accountId, downloadId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/downloads/${id(downloadId)}`, { signal });
    }
    /** Cancel an in-progress download bundle or release a ready bundle's ephemeral metadata. */
    cancelMessageDownload(accountId, downloadId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/downloads/${id(downloadId)}`, { method: "DELETE", signal });
    }
    /** Stream a ready download bundle's raw file or ZIP archive in bounded chunks. */
    async messageDownloadContentStream(accountId, downloadId, options = {}) {
        const cancellation = new AbortController();
        const signal = options.signal ? AbortSignal.any([options.signal, cancellation.signal]) : cancellation.signal;
        const response = await this.response(`v1/accounts/${id(accountId)}/downloads/${id(downloadId)}/content`, { signal }, false, this.mediaTimeoutMs);
        const rawLength = response.headers.get("content-length");
        if (rawLength && !/^\d+$/.test(rawLength)) {
            await response.body?.cancel();
            throw new Error("Invalid download content length");
        }
        const contentLength = rawLength ? Number(rawLength) : null;
        if (!response.body && contentLength && contentLength > 0) {
            throw new Error("Download response length mismatch");
        }
        let activeReader;
        const iterate = async function* () {
            cancellation.signal.throwIfAborted();
            options.signal?.throwIfAborted();
            const reader = response.body?.getReader();
            if (!reader)
                return;
            activeReader = reader;
            let received = 0;
            try {
                while (true) {
                    cancellation.signal.throwIfAborted();
                    options.signal?.throwIfAborted();
                    const { value, done } = await reader.read();
                    cancellation.signal.throwIfAborted();
                    options.signal?.throwIfAborted();
                    if (done)
                        break;
                    received += value.byteLength;
                    if (contentLength !== null && received > contentLength) {
                        throw new Error("Download response exceeded declared length");
                    }
                    yield value;
                }
                if (contentLength !== null && received !== contentLength) {
                    throw new Error("Download response ended early");
                }
            }
            finally {
                await reader.cancel().catch(() => { });
                reader.releaseLock();
                activeReader = undefined;
            }
        };
        let claimed = false;
        const stream = {
            [Symbol.asyncIterator]() {
                if (claimed)
                    throw new Error("Download stream was already consumed");
                claimed = true;
                return iterate();
            },
        };
        return {
            stream,
            cancel: async () => {
                cancellation.abort();
                await (activeReader ? activeReader.cancel() : response.body?.cancel())?.catch(() => { });
            },
            contentType: response.headers.get("content-type") ?? "application/octet-stream",
            contentDisposition: response.headers.get("content-disposition"),
            contentLength,
            status: response.status,
        };
    }
    sendByKey(accountId, key) {
        if (!key || key.length > 200)
            throw new Error("Invalid idempotency key");
        return this.request(`v1/accounts/${id(accountId)}/sends/by-idempotency-key?key=${encodeURIComponent(key)}`);
    }
    cancelSend(accountId, sendId) {
        return this.request(`v1/accounts/${id(accountId)}/sends/${id(sendId)}/cancel`, { method: "POST", body: "{}" });
    }
    /** A disk-backed Blob avoids holding the source in memory before staging. */
    async upload(accountId, bytes, name, contentType = "application/octet-stream", signal) {
        const size = bytes instanceof Blob ? bytes.size : bytes.byteLength;
        if (!size || size > NATIVE_MAX_SOURCE_BYTES || !name || name.length > 255 || /[\r\n/\\]/.test(name))
            throw new Error("Invalid bounded media upload");
        const part = bytes instanceof Blob
            ? bytes.slice(0, bytes.size, contentType)
            : new Blob([bytes.buffer instanceof ArrayBuffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes)], {
                type: contentType,
            });
        const form = new FormData();
        form.set("file", part, name);
        const response = await this.response(`v1/accounts/${id(accountId)}/uploads`, { method: "POST", body: form, signal }, false, this.mediaTimeoutMs);
        return JSON.parse(new TextDecoder().decode(await this.readBounded(response)));
    }
    /** Delete an upload you have finished with, such as the source of an added sticker. Uploads a pending send or preparation needs are kept (`upload_in_use`). */
    releaseUpload(accountId, sourceId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/uploads/${id(sourceId)}`, { method: "DELETE", signal });
    }
    /** Derive Saved and all added official pack tabs from the account profile. */
    stickerCollections(accountId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/sticker-collections`, { signal });
    }
    /** Read the available catalog page, or every account-added pack independently of the feed. */
    stickerPacks(accountId, query = {}, signal) {
        if (query.membership && query.cursor)
            throw new Error("The added-pack list does not take a catalog cursor");
        const params = new URLSearchParams();
        if (query.membership)
            params.set("membership", query.membership);
        if (query.cursor)
            params.set("cursor", query.cursor);
        return this.request(`v1/accounts/${id(accountId)}/sticker-packs${params.size ? `?${params}` : ""}`, { signal });
    }
    /** Read pack metadata; membership and content readiness are separate fields. */
    stickerPack(accountId, packId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/sticker-packs/${id(packId)}`, { signal });
    }
    /** Read complete supplied contents and optional official captions without downloading media. */
    stickerPackItems(accountId, packId, language = "en", signal) {
        return this.request(`v1/accounts/${id(accountId)}/sticker-packs/${id(packId)}/stickers?language=${encodeURIComponent(language)}`, { signal });
    }
    /** Read one item within a selected pack, using its stable original identity. */
    stickerPackItem(accountId, packId, stickerId, language = "en", signal) {
        return this.request(`v1/accounts/${id(accountId)}/sticker-packs/${id(packId)}/stickers/${id(stickerId)}?language=${encodeURIComponent(language)}`, {
            signal,
        });
    }
    /** Establish eligible-free membership. Already satisfied intents reconcile as no-ops. */
    addStickerPack(accountId, packId, key, signal) {
        return this.stickerSubmission(accountId, `sticker-packs/${id(packId)}/membership`, "PUT", {}, key, undefined, signal);
    }
    /** Remove membership asynchronously, preserving Saved references and chat history. */
    removeStickerPack(accountId, packId, key, signal) {
        return this.stickerSubmission(accountId, `sticker-packs/${id(packId)}/membership`, "DELETE", undefined, key, undefined, signal);
    }
    /** Read Saved membership and order from the official profile without refreshing it. */
    customStickers(accountId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/custom-stickers`, { signal });
    }
    /** Read one Saved sticker by its stable content identity. */
    customSticker(accountId, stickerId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/custom-stickers/${id(stickerId)}`, { signal });
    }
    /** Prepare owned image/GIF bytes without saving or sending. Reuse the key after timeouts. */
    prepareSticker(accountId, input, key, signal) {
        if (!key || key.length > 200 || /[\r\n]/.test(key))
            throw new Error("An idempotency key is required");
        return this.request(`v1/accounts/${id(accountId)}/sticker-preparations`, {
            method: "POST",
            headers: { "Idempotency-Key": key },
            body: JSON.stringify(input),
            signal,
        });
    }
    /** Save prepared media or a verified received sticker into Saved. Does not send. */
    addCustomSticker(accountId, input, key, signal) {
        return this.stickerSubmission(accountId, "custom-stickers", "POST", input, key, undefined, signal);
    }
    /** Move with a fresh collection revision; null afterId means first. */
    moveCustomSticker(accountId, stickerId, input, revision, key, signal) {
        return this.stickerSubmission(accountId, `custom-stickers/${id(stickerId)}`, "PATCH", input, key, revision, signal);
    }
    /** Remove membership asynchronously. A stale revision returns HTTP 412. */
    removeCustomSticker(accountId, stickerId, revision, key, signal) {
        return this.stickerSubmission(accountId, `custom-stickers/${id(stickerId)}`, "DELETE", undefined, key, revision, signal);
    }
    /** Request reconciliation instead of polling account collection lists. */
    syncStickers(accountId, input, key, signal) {
        return this.stickerSubmission(accountId, "sticker-syncs", "POST", input, key, undefined, signal);
    }
    /** Acquire one Saved original, one pack item or one selected pack; GET never starts transfers. */
    downloadSticker(accountId, input, key, signal) {
        return this.stickerSubmission(accountId, "sticker-downloads", "POST", input, key, undefined, signal);
    }
    stickerSubmission(accountId, resource, method, input, key, revision, signal) {
        if (!key || key.length > 200 || /[\u0000-\u001f\u007f]/.test(key))
            throw new Error("An idempotency key is required");
        if (revision !== undefined && !/^[0-9a-f]{64}$/.test(revision))
            throw new Error("A collection revision is required");
        return this.request(`v1/accounts/${id(accountId)}/${resource}`, {
            method,
            headers: { "Idempotency-Key": key, ...(revision !== undefined && { "If-Match": `"${revision}"` }) },
            ...(input !== undefined && { body: JSON.stringify(input) }),
            signal,
        });
    }
    /** Read the original preparation job and verified output/preview references. */
    stickerPreparation(accountId, preparationId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/sticker-preparations/${id(preparationId)}`, { signal });
    }
    /** Send one stable Saved, added-pack or preparation reference. Reuse the submission key after timeouts. */
    sendSticker(accountId, input, key, signal) {
        return this.stickerSubmission(accountId, "sends", "POST", input, key, undefined, signal);
    }
    sendMedia(accountId, input, key) {
        return this.sendMediaJob(accountId, input, key);
    }
    /**
     * Send 2 to 99 uploaded images and videos to one chat, one after another, as a `send_batch` job. With `asSet`
     * (at least 3 items) WeChat shows them together as one set. The job ends `partial` when some items failed;
     * retrying it sends again only the items that can be retried. Reuse the key after timeouts.
     */
    sendMediaBatch(accountId, input, key) {
        return this.sendMediaJob(accountId, { ...input, kind: "media_batch" }, key);
    }
    sendMediaJob(accountId, input, key) {
        if (!key || /[\r\n]/.test(key))
            throw new Error("An idempotency key is required");
        return this.request(`v1/accounts/${id(accountId)}/sends`, { method: "POST", headers: { "Idempotency-Key": key }, body: JSON.stringify(input) });
    }
    mediaAssets(accountId, messageId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/messages/${id(messageId)}/media`, { signal });
    }
    async mediaAssetsBatch(accountId, messageIds, signal) {
        if (!messageIds.length || messageIds.length > 40 || messageIds.some((id) => !id || id.length > 8192) || new Set(messageIds).size !== messageIds.length)
            throw new Error("Invalid media lookup batch");
        if (this.mediaBatchSupported) {
            try {
                const batch = await this.request(`v1/accounts/${id(accountId)}/media/lookup`, {
                    method: "POST",
                    body: JSON.stringify({ messageIds }),
                    signal,
                });
                const expected = new Set(messageIds);
                if (!Array.isArray(batch.items) || batch.items.length !== expected.size)
                    throw new Error("Invalid media lookup response");
                for (const item of batch.items) {
                    if (!expected.delete(item.messageId) ||
                        !Array.isArray(item.assets) ||
                        (item.error !== null && typeof item.error !== "string") ||
                        item.assets.some((asset) => asset.accountId !== accountId || asset.messageId !== item.messageId))
                        throw new Error("Invalid media lookup identity");
                }
                return batch;
            }
            catch (error) {
                if (!(error instanceof NativeApiError) || ![404, 405].includes(error.status))
                    throw error;
                this.mediaBatchSupported = false;
            }
        }
        return {
            items: await Promise.all(messageIds.map(async (messageId) => {
                try {
                    return { messageId, assets: (await this.mediaAssets(accountId, messageId, signal)).items, error: null };
                }
                catch (error) {
                    if (!(error instanceof NativeApiError))
                        throw error;
                    return { messageId, assets: [], error: error.code };
                }
            })),
        };
    }
    transferMedia(accountId, input) {
        return this.request(`v1/accounts/${id(accountId)}/messages/${id(input.messageId)}/media-transfers`, { method: "POST", body: JSON.stringify(input) });
    }
    /** The copies of one forwarded chat-history item's image, video or file (item IDs come from the message's `chatHistory`). */
    chatHistoryItemMedia(accountId, messageId, itemId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/messages/${id(messageId)}/items/${id(itemId)}/media`, { signal });
    }
    /** Start downloading one copy of a forwarded chat-history item's attachment. */
    transferChatHistoryItemMedia(accountId, itemId, input) {
        const path = `v1/accounts/${id(accountId)}/messages/${id(input.messageId)}/items/${id(itemId)}/media-transfers`;
        return this.request(path, { method: "POST", body: JSON.stringify(input) });
    }
    /** List the media copies of one favorite item's picture, video, file or note body (`dataId` from `dataItems`). Never downloads. */
    favoriteItemMedia(accountId, favoriteId, dataId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/favorites/${id(String(favoriteId))}/items/${id(dataId)}/media`, { signal });
    }
    /** Start downloading one copy of a favorite item's attachment or note body. */
    transferFavoriteItemMedia(accountId, favoriteId, dataId, input) {
        const path = `v1/accounts/${id(accountId)}/favorites/${id(String(favoriteId))}/items/${id(dataId)}/media-transfers`;
        return this.request(path, { method: "POST", body: JSON.stringify(input) });
    }
    mediaAsset(accountId, assetId) {
        return this.request(`v1/accounts/${id(accountId)}/media/${id(assetId)}`);
    }
    job(accountId, jobId, signal) {
        return this.request(`v1/accounts/${id(accountId)}/media-jobs/${id(jobId)}`, { signal });
    }
    cancelJob(accountId, jobId) {
        return this.request(`v1/accounts/${id(accountId)}/media-jobs/${id(jobId)}/cancel`, { method: "POST", body: "{}" });
    }
    retryJob(accountId, jobId, options = {}) {
        if (!options || typeof options !== "object" || Array.isArray(options) || Object.keys(options).some((key) => key !== "reuseCompletedUpload"))
            throw new Error("Invalid media retry options");
        const reuse = options.reuseCompletedUpload;
        if (reuse !== undefined && typeof reuse !== "boolean")
            throw new Error("Invalid media retry options");
        return this.request(`v1/accounts/${id(accountId)}/media-jobs/${id(jobId)}/${reuse === true ? "retry-completed-upload" : "retry"}`, {
            method: "POST",
            body: JSON.stringify(reuse === undefined ? {} : { reuseCompletedUpload: reuse }),
        });
    }
    repairMediaWriteback(accountId, limit = 25) {
        if (!Number.isInteger(limit) || limit < 1 || limit > 100)
            throw new Error("Invalid media writeback limit");
        return this.request(`v1/accounts/${id(accountId)}/media-writeback/repair`, { method: "POST", body: JSON.stringify({ limit }) });
    }
    /** Consume the bounded stream once, or cancel it; this never starts a CDN transfer. */
    async mediaContentStream(accountId, assetId, options = {}) {
        const max = options.maxBytes ?? 128 * 1024 * 1024;
        if (!Number.isInteger(max) ||
            max < 1 ||
            max > Math.max(128 * 1024 * 1024, NATIVE_MAX_SOURCE_BYTES) ||
            (options.range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(options.range)) ||
            (options.representation != null && !["original", "preview"].includes(options.representation)))
            throw new Error("Invalid bounded content request");
        const query = options.representation === "preview" ? "?representation=preview" : "";
        const cancellation = new AbortController();
        const response = await this.response(`v1/accounts/${id(accountId)}/media/${id(assetId)}/content${query}`, {
            signal: options.signal ? AbortSignal.any([options.signal, cancellation.signal]) : cancellation.signal,
            headers: options.range ? { Range: options.range } : {},
        }, false, this.mediaTimeoutMs);
        const length = response.headers.get("content-length");
        if (length && (!/^\d+$/.test(length) || Number(length) > max)) {
            await response.body?.cancel();
            throw new Error("Native media response exceeds its bound");
        }
        if (!response.body && length && Number(length) > 0)
            throw new Error("Native media response length mismatch");
        let activeReader;
        const iterate = async function* () {
            cancellation.signal.throwIfAborted();
            options.signal?.throwIfAborted();
            const reader = response.body?.getReader();
            if (!reader)
                return;
            activeReader = reader;
            let size = 0;
            try {
                while (true) {
                    cancellation.signal.throwIfAborted();
                    options.signal?.throwIfAborted();
                    const { value, done } = await reader.read();
                    cancellation.signal.throwIfAborted();
                    options.signal?.throwIfAborted();
                    if (done)
                        break;
                    size += value.byteLength;
                    if (size > max)
                        throw new Error("Native media response exceeds its bound");
                    yield value;
                }
                if (length && size !== Number(length))
                    throw new Error("Native media response length mismatch");
            }
            finally {
                await reader.cancel().catch(() => { });
                reader.releaseLock();
                activeReader = undefined;
            }
        };
        let claimed = false;
        const stream = {
            [Symbol.asyncIterator]() {
                if (claimed)
                    throw new Error("Native media stream was already consumed");
                claimed = true;
                return iterate();
            },
        };
        return {
            stream,
            cancel: async () => {
                cancellation.abort();
                await (activeReader ? activeReader.cancel() : response.body?.cancel())?.catch(() => { });
            },
            contentType: response.headers.get("content-type") ?? "application/octet-stream",
            etag: response.headers.get("etag"),
            contentRange: response.headers.get("content-range"),
            sourceSha256: response.headers.get("x-source-sha256"),
            status: response.status,
        };
    }
    async mediaContent(accountId, assetId, options = {}) {
        const { stream, cancel: _cancel, ...metadata } = await this.mediaContentStream(accountId, assetId, options);
        const chunks = [];
        let size = 0;
        for await (const chunk of stream) {
            chunks.push(chunk);
            size += chunk.byteLength;
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return { ...metadata, bytes };
    }
    markRead(accountId, threadId, expectedVersion) {
        if (typeof expectedVersion !== "string" || !expectedVersion || expectedVersion.length > 128)
            throw new Error("Read version is required");
        return this.request(`v1/accounts/${id(accountId)}/threads/${id(threadId)}/read-state`, { method: "POST", body: JSON.stringify({ expectedVersion }) });
    }
    events(accountId, after = "0", limit = 100) {
        if (!Number.isInteger(limit) || limit < 1 || limit > 200)
            throw new Error("Invalid event page limit");
        return this.request(`v1/accounts/${id(accountId)}/events?after=${decimal(after)}&limit=${limit}`).then((page) => {
            for (const event of page.items)
                if (event.kind === "message.recalled")
                    validateNativeRecallMetadata(event.data);
            return page;
        });
    }
    ack(accountId, consumerId, cursor) {
        return this.request(`v1/accounts/${id(accountId)}/consumers/${id(consumerId)}/ack`, { method: "POST", body: JSON.stringify({ cursor: decimal(cursor) }) });
    }
    async *watch(accountId, after = "0", signal, options = {}) {
        const connection = new AbortController();
        const streamSignal = signal ? AbortSignal.any([signal, connection.signal]) : connection.signal;
        const bounded = async (work, milliseconds, reason) => {
            if (streamSignal.aborted)
                throw streamSignal.reason;
            let timer;
            let onAbort = () => { };
            const interrupted = new Promise((_resolve, reject) => {
                onAbort = () => reject(streamSignal.reason ?? new Error("Native SSE cancelled"));
                streamSignal.addEventListener("abort", onAbort, { once: true });
                timer = setTimeout(() => connection.abort(new Error(reason)), milliseconds);
            });
            try {
                return await Promise.race([work(), interrupted]);
            }
            finally {
                clearTimeout(timer);
                streamSignal.removeEventListener("abort", onAbort);
            }
        };
        let reader;
        const decoder = new TextDecoder();
        let buffer = "";
        let data = [];
        let dataBytes = 0;
        let eventCursor = "";
        let eventType = "";
        try {
            const response = await bounded(() => this.response(`v1/accounts/${id(accountId)}/events/stream?after=${decimal(after)}`, { signal: streamSignal, headers: { Accept: "text/event-stream" } }, true), this.timeoutMs, "Native SSE connection timeout");
            if (!response.headers.get("content-type")?.startsWith("text/event-stream")) {
                await response.body?.cancel();
                throw new Error("Expected native SSE response");
            }
            reader = response.body?.getReader();
            if (!reader)
                throw new Error("Native SSE has no body");
            while (true) {
                // Server keepalive comments arrive every 15 seconds. Bound only the
                // awaited read, not time spent yielding an event to a slow consumer.
                const activeReader = reader;
                const { value, done } = await bounded(() => activeReader.read(), this.streamIdleTimeoutMs, "Native SSE idle timeout");
                if (done)
                    break;
                options.onActivity?.();
                buffer += decoder.decode(value, { stream: true });
                if (buffer.length > 1024 * 1024)
                    throw new Error("Native SSE frame exceeds its bound");
                let newline;
                while ((newline = buffer.indexOf("\n")) >= 0) {
                    const line = buffer.slice(0, newline).replace(/\r$/, "");
                    buffer = buffer.slice(newline + 1);
                    if (!line) {
                        if (data.length) {
                            const payload = JSON.parse(data.join("\n"));
                            if (eventType === "error") {
                                const code = typeof payload.error?.code === "string" && /^[a-z0-9_]{1,80}$/.test(payload.error.code) ? payload.error.code : "stream_failed";
                                throw new NativeApiError(code === "event_cursor_expired" ? 410 : 500, code, false);
                            }
                            const event = payload;
                            if (!event || typeof event.kind !== "string" || !event.data || typeof event.data !== "object")
                                throw new Error("Invalid native event");
                            if (event.kind === "message.recalled")
                                validateNativeRecallMetadata(event.data);
                            event.cursor = decimal(event.cursor ?? eventCursor);
                            yield event;
                        }
                        data = [];
                        dataBytes = 0;
                        eventCursor = "";
                        eventType = "";
                    }
                    else if (line.startsWith("data:")) {
                        const item = line.slice(5).replace(/^ /, "");
                        data.push(item);
                        dataBytes += item.length;
                    }
                    else if (line.startsWith("event:"))
                        eventType = line.slice(6).trim();
                    else if (line.startsWith("id:"))
                        eventCursor = line.slice(3).trim();
                    if (dataBytes > 1024 * 1024)
                        throw new Error("Native SSE event exceeds its bound");
                }
            }
        }
        finally {
            connection.abort();
            if (reader) {
                await reader.cancel().catch(() => { });
                reader.releaseLock();
            }
        }
    }
}
//# sourceMappingURL=native-client.js.map
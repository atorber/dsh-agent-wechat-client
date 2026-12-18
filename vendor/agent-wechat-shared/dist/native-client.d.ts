import { NativeCallsClient } from "./native-calls.ts";
import type { NativeCallWebSocketFactory, NativeCallsClientOptions } from "./native-calls.ts";
export * from "./native-calls.ts";
/** Native v1 HTTP transport. This does not start a daemon or use the legacy API. */
import type { NativeContactSearch, NativeContactSearchRequest, NativeContactRequestPage, NativeContactRequest, NativeContactRequestSend, NativeContactRequestAccept, NativeContactUpdate, NativeTransferPage, TransferDirection, TransferActionResult, TextMentions } from "./native.generated.js";
export type NativeTextSendOptions = {
    quote?: QuoteSendReference;
    mentions?: TextMentions;
};
export type NativeTextMentionOptions = NativeTextSendOptions & {
    mentions: TextMentions;
};
import type { AccountSettings, ContactCardSendRequest, FavoriteMediaTransferRequest, PatSendRequest, LoginRequest, MediaAsset, NativeMediaAssets, MediaBatchSendRequest, MediaJob, MediaSendRequest, MediaTransferRequest, MessageDownload, MessageDownloadPreview, MessageDownloadRequest, MessageForwardRequest, NativeAccountRemoval, NativeContact, NativeEvent, NativeMediaJobRetryRequest, NativeMessage, NativeOperation, NativePage, NativeSendIntent, NativeStatus, NativeThread, NativeTombstone, NativeUploadRelease, OfficialProfileRequest, OfficialProfileSelection, OwnedMediaSource, QrRefresh, QuoteSendReference, ShareSendRequest } from "./native.generated.js";
export type * from "./native.generated.js";
export { NATIVE_MAX_SOURCE_BYTES, NATIVE_MAX_ORDINARY_SOURCE_BYTES, NATIVE_MAX_VIDEO_SOURCE_BYTES } from "./native.generated.ts";
import { NativeProfileMethods } from "./native-profile.ts";
export { NativeApiError, validateNativeBaseUrl } from "./native-transport.ts";
export type { NativeClientOptions, NativeListOptions } from "./native-transport.ts";
export type { NativeBinaryContent, NativeImageQuality } from "./native-images.ts";
export type { NativeOwnImage, NativeOwnQrCode } from "./native-profile.ts";
/** Contact lists default to confirmed saved friends; all includes other cached people. */
export type NativeContactListOptions = NativeListOptions & {
    relation?: "friend" | "non_contact" | "unknown" | "all";
    blocked?: boolean;
};
/** Chat lists can keep only folded chats (in "Minimized Groups") or only the others. */
export type NativeThreadListOptions = NativeListOptions & {
    folded?: boolean;
};
import type { NativeListOptions } from "./native-transport.ts";
export declare function isNativeTombstone(value: unknown): value is NativeTombstone;
/** Validate a derived official notice without interpreting it as identity metadata. */
export declare function validateNativeRecallMetadata(value: unknown): void;
export type NativeLoginOptions = Partial<Omit<LoginRequest, "qrRefresh">> & {
    qrRefresh?: Partial<QrRefresh>;
};
export type NativeMediaContentOptions = {
    maxBytes?: number;
    range?: string;
    representation?: "original" | "preview";
    signal?: AbortSignal;
};
export type NativeMediaContentMetadata = {
    contentType: string;
    etag: string | null;
    contentRange: string | null;
    sourceSha256: string | null;
    status: number;
};
export type NativeMediaContentStream = NativeMediaContentMetadata & {
    stream: AsyncIterable<Uint8Array>;
    cancel: () => Promise<void>;
};
/** Metadata and once-consumable byte stream for a ready message download bundle. */
export type NativeDownloadContentStream = {
    stream: AsyncIterable<Uint8Array>;
    cancel: () => Promise<void>;
    contentType: string;
    contentDisposition: string | null;
    contentLength: number | null;
    status: number;
};
export declare class NativeWeChatClient extends NativeProfileMethods {
    private mediaBatchSupported;
    calls(accountId: string, webSocketFactory: NativeCallWebSocketFactory, options?: Pick<NativeCallsClientOptions, "handshakeTimeoutMs" | "commandTimeoutMs" | "maxEvents" | "maxBufferedBytes" | "ticketProvider">): NativeCallsClient;
    /** Read the current call snapshot and calling capabilities for an account. */
    callSnapshot(accountId: string, signal?: AbortSignal): Promise<import("./native.generated.js").CallSnapshot>;
    /** Issue a short-lived single-use browser WebSocket ticket for a calls socket. */
    issueCallTicket(accountId: string, request: import("./native.generated.js").CallTicketRequest, signal?: AbortSignal): Promise<import("./native.generated.js").CallTicketResponse>;
    status(): Promise<NativeStatus>;
    accounts(): Promise<{
        items: Record<string, unknown>[];
    }>;
    account(accountId: string): Promise<Record<string, unknown>>;
    createAccount(input: string | {
        id?: string;
        alias?: string;
    }): Promise<Record<string, unknown>>;
    removeAccount(accountId: string, confirmAccountId: string): Promise<NativeAccountRemoval>;
    updateAccount(accountId: string, options: {
        alias?: string;
        autoConnect?: boolean;
    }): Promise<Record<string, unknown>>;
    accountSettings(accountId: string, signal?: AbortSignal): Promise<AccountSettings>;
    updateAccountSettings(accountId: string, settings: AccountSettings, signal?: AbortSignal): Promise<AccountSettings>;
    capabilities(accountId: string): Promise<Record<string, unknown>>;
    connect(accountId: string): Promise<NativeOperation>;
    sync(accountId: string): Promise<NativeOperation>;
    /** Attach stopped official files on the daemon host; requires global admin. */
    prepareOfficialProfile(options?: Partial<OfficialProfileRequest>): Promise<OfficialProfileSelection>;
    login(accountId: string, options?: NativeLoginOptions, key?: string): Promise<NativeOperation>;
    operation(accountId: string, operationId: string, signal?: AbortSignal): Promise<NativeOperation>;
    /** Submit once with a stable key; inspect the returned operation after uncertainty. */
    recallMessage(accountId: string, messageId: string, serverId: string, idempotencyKey: string, signal?: AbortSignal): Promise<NativeOperation>;
    /** Transfers still waiting for their receiver, newest first, read from the saved profile. */
    pendingTransfers(accountId: string, direction?: TransferDirection, signal?: AbortSignal): Promise<NativeTransferPage>;
    /**
     * Accept or send back the transfer in a received message. The daemon checks the transfer is still pending,
     * sends the action once and checks again; the result says how it ended. Calling it again is safe: it checks first.
     */
    actOnTransfer(accountId: string, messageId: string, action: "accept" | "refuse", signal?: AbortSignal): Promise<TransferActionResult>;
    cancelOperation(accountId: string, operationId: string): Promise<NativeOperation>;
    qr(accountId: string, operationId: string, generation?: number): Promise<Uint8Array>;
    disconnect(accountId: string): Promise<unknown>;
    logoutLocal(accountId: string): Promise<unknown>;
    logout(accountId: string, idempotencyKey: string): Promise<NativeOperation>;
    forgetCredentials(accountId: string, idempotencyKey: string, confirm: true): Promise<NativeOperation>;
    threads(accountId: string, options?: string | NativeThreadListOptions): Promise<NativePage<NativeThread>>;
    contacts(accountId: string, options?: string | NativeContactListOptions, signal?: AbortSignal): Promise<NativePage<NativeContact>>;
    thread(accountId: string, threadId: string, signal?: AbortSignal): Promise<NativeThread>;
    contact(accountId: string, username: string, signal?: AbortSignal): Promise<NativeContact>;
    /** Look up one or two exact known usernames without saving them or proving friendship. */
    lookupContacts(accountId: string, ids: string[], signal?: AbortSignal): Promise<{
        items: Array<{
            id: string;
            username: string;
            displayName: string;
        }>;
        results: number[];
    }>;
    /**
     * Search WeChat once. Returned recipient references are private and account/session bound.
     * Pass `{ query, groupId }` to find a WeCom (`@openim`) person in an `@chatroom` group they are in.
     */
    searchContacts(accountId: string, query: string | NativeContactSearchRequest, signal?: AbortSignal): Promise<NativeContactSearch>;
    /** Read incoming and outgoing request history from the official profile. */
    contactRequests(accountId: string, options?: {
        direction?: "incoming" | "outgoing";
        actionable?: boolean;
        search?: string;
        limit?: number;
        cursor?: string;
    }, signal?: AbortSignal): Promise<NativeContactRequestPage>;
    /** List saved favorites, newest change first. Reading the list also starts reading changes from WeChat in the background. */
    favorites(accountId: string, options?: {
        type?: import("./native.generated.js").FavoriteType;
        tag?: number;
        limit?: number;
        cursor?: string;
    }, signal?: AbortSignal): Promise<import("./native.generated.js").FavoriteList>;
    /** Read one saved favorite with the fields of its type. Attachments are described, not downloaded. */
    favorite(accountId: string, favoriteId: number, signal?: AbortSignal): Promise<import("./native.generated.js").Favorite>;
    /** List the saved Favorites tags with how many favorites carry each. */
    favoriteTags(accountId: string, signal?: AbortSignal): Promise<import("./native.generated.js").FavoriteTags>;
    /**
     * Add a chat message (a text, link, location, picture or video), a piece of text on its own,
     * or a note (plain text, or ordered text, picture, video and file blocks) to Favorites on WeChat.
     * Adding the same message or text again moves its favorite to the top, so a repeat is safe.
     * Each note is new: adding the same note again makes a second note.
     * Uses `mediaTimeoutMs` (when longer than `timeoutMs`) because large files up to 200 MiB can take minutes to upload.
     */
    addFavorite(accountId: string, input: {
        messageId: string;
    } | {
        text: string;
    } | {
        note: import("./native.generated.js").FavoriteNoteInput;
    }): Promise<import("./native.generated.js").FavoriteAdd>;
    /** Delete a favorite on WeChat. The change is sent once; after an uncertain result, read the favorite before sending it again. */
    deleteFavorite(accountId: string, favoriteId: number): Promise<import("./native.generated.js").FavoriteChange>;
    /** Add tags to a favorite and remove tags from it on WeChat, in one request. Names no tag has create tags. */
    updateFavoriteTags(accountId: string, favoriteId: number, change: {
        addTags?: import("./native.generated.js").FavoriteTagName[];
        removeTags?: import("./native.generated.js").FavoriteTagName[];
    }): Promise<import("./native.generated.js").FavoriteTagsChange>;
    /**
     * Replace a note's text or blocks on WeChat, as WeChat's note editor saves an edit.
     * Pass a string (or `{ text }`) to replace the text while keeping stored pictures, videos and files,
     * or `{ blocks }` to set text and media in order (using `{ kind: "existing", dataId }` to keep stored items).
     * Sent once; if the note changed elsewhere (-435), saves the edit as a conflict-copy note
     * (`outcome: "conflict_copy"`, `conflictCopyId`) and leaves the original untouched.
     * Uses `mediaTimeoutMs` (when longer than `timeoutMs`) because large files up to 200 MiB can take minutes to upload.
     */
    editFavoriteNote(accountId: string, favoriteId: number, input: string | import("./native.generated.js").FavoriteNoteInput): Promise<import("./native.generated.js").FavoriteNoteChange>;
    /** Rename a Favorites tag on WeChat. */
    renameFavoriteTag(accountId: string, tagId: number, name: string): Promise<import("./native.generated.js").FavoriteChange>;
    /** Delete a Favorites tag on WeChat, which removes it from every favorite. */
    deleteFavoriteTag(accountId: string, tagId: number): Promise<import("./native.generated.js").FavoriteChange>;
    private favoriteChange;
    /** Read the current request version before accepting or deleting it. */
    contactRequest(accountId: string, requestId: string, signal?: AbortSignal): Promise<NativeContactRequest>;
    private contactMutation;
    /** Submit one greeting. Keep the same key after an uncertain result. */
    sendContactRequest(accountId: string, input: NativeContactRequestSend, key: string, signal?: AbortSignal): Promise<NativeOperation>;
    /** Accept the inspected version of an incoming request. */
    acceptContactRequest(accountId: string, requestId: string, input: NativeContactRequestAccept | string, key: string, signal?: AbortSignal): Promise<NativeOperation>;
    /** Save privacy, the remark, the labels, a star or a block against the inspected version. It sets values, so after an uncertain result, send it again. */
    updateContact(accountId: string, username: string, input: NativeContactUpdate, signal?: AbortSignal): Promise<NativeOperation>;
    /** Delete this account's local request history; no server rejection or cancellation. Repeating it is harmless. */
    deleteContactRequest(accountId: string, requestId: string, expectedVersion: string, signal?: AbortSignal): Promise<NativeOperation>;
    /** Remove this account's contact relationship while preserving chat history. Repeating it is harmless. */
    removeContact(accountId: string, username: string, signal?: AbortSignal): Promise<NativeOperation>;
    /** Recover the original operation after losing its response; never resend with a new key. */
    contactMutationByKey(accountId: string, key: string, signal?: AbortSignal): Promise<NativeOperation>;
    refreshContact(accountId: string, username: string, signal?: AbortSignal): Promise<NativeOperation>;
    syncContacts(accountId: string): Promise<NativeOperation>;
    messages(accountId: string, threadId: string, options?: string | NativeListOptions, signal?: AbortSignal): Promise<NativePage<NativeMessage>>;
    message(accountId: string, messageId: string): Promise<NativeMessage>;
    /** Account-wide local search, with the daemon's query-bound opaque cursor. */
    searchMessages(accountId: string, options: NativeListOptions, signal?: AbortSignal): Promise<NativePage<NativeMessage>>;
    /** Send text with optional group mentions and a quote of a locally stored message in the same chat.
     * Quoted-reply live acceptance and recipient rendering remain unverified; unsupported targets are rejected.
     */
    sendText(accountId: string, threadId: string, text: string, idempotencyKey: string, quoteOrOptions?: QuoteSendReference | NativeTextSendOptions): Promise<NativeSendIntent>;
    send(accountId: string, sendId: string, signal?: AbortSignal): Promise<NativeSendIntent>;
    sendShare(accountId: string, input: ShareSendRequest, key: string, signal?: AbortSignal): Promise<NativeSendIntent>;
    /** Send a contact card (`"self"`, a contact ID, or an Official Account ID) to a conversation. */
    sendContactCard(accountId: string, input: ContactCardSendRequest, key: string, signal?: AbortSignal): Promise<NativeSendIntent>;
    /** Start a Group Note (接龙) in a group, or add an entry to one with `joinMessageId`. */
    sendGroupNote(accountId: string, input: import("./native.generated.js").GroupNoteSendRequest, key: string, signal?: AbortSignal): Promise<NativeSendIntent>;
    /** Pat a member of a chat (拍一拍). `referenceMessageId` is the message whose sender is patted. */
    sendPat(accountId: string, input: PatSendRequest, key: string, signal?: AbortSignal): Promise<NativeSendIntent>;
    /** Forward one or more local messages to a single destination chat (one by one or combined). */
    forwardMessages(accountId: string, input: MessageForwardRequest, key: string, signal?: AbortSignal): Promise<NativeOperation>;
    /** Inspect a message-forward operation using its original idempotency key. */
    forwardByKey(accountId: string, key: string, signal?: AbortSignal): Promise<NativeOperation>;
    /** Preview files, fallbacks and estimated sizes for a multi-select message download without starting transfers. */
    previewMessageDownload(accountId: string, input: MessageDownloadRequest, signal?: AbortSignal): Promise<MessageDownloadPreview>;
    /** Start an ephemeral download bundle for one or more stored messages. */
    createMessageDownload(accountId: string, input: MessageDownloadRequest, signal?: AbortSignal): Promise<MessageDownload>;
    /** Inspect the live progress and resolved items of an ephemeral download bundle. */
    messageDownload(accountId: string, downloadId: string, signal?: AbortSignal): Promise<MessageDownload>;
    /** Cancel an in-progress download bundle or release a ready bundle's ephemeral metadata. */
    cancelMessageDownload(accountId: string, downloadId: string, signal?: AbortSignal): Promise<MessageDownload>;
    /** Stream a ready download bundle's raw file or ZIP archive in bounded chunks. */
    messageDownloadContentStream(accountId: string, downloadId: string, options?: {
        signal?: AbortSignal;
    }): Promise<NativeDownloadContentStream>;
    sendByKey(accountId: string, key: string): Promise<NativeSendIntent | MediaJob>;
    cancelSend(accountId: string, sendId: string): Promise<NativeSendIntent | MediaJob>;
    /** A disk-backed Blob avoids holding the source in memory before staging. */
    upload(accountId: string, bytes: Uint8Array | Blob, name: string, contentType?: string, signal?: AbortSignal): Promise<OwnedMediaSource>;
    /** Delete an upload you have finished with, such as the source of an added sticker. Uploads a pending send or preparation needs are kept (`upload_in_use`). */
    releaseUpload(accountId: string, sourceId: string, signal?: AbortSignal): Promise<NativeUploadRelease>;
    /** Derive Saved and all added official pack tabs from the account profile. */
    stickerCollections(accountId: string, signal?: AbortSignal): Promise<import("./native.generated.js").StickerCollections>;
    /** Read the available catalog page, or every account-added pack independently of the feed. */
    stickerPacks(accountId: string, query?: {
        membership?: "added";
        cursor?: string;
    }, signal?: AbortSignal): Promise<import("./native.generated.js").StickerPackList>;
    /** Read pack metadata; membership and content readiness are separate fields. */
    stickerPack(accountId: string, packId: string, signal?: AbortSignal): Promise<import("./native.generated.js").StickerPack>;
    /** Read complete supplied contents and optional official captions without downloading media. */
    stickerPackItems(accountId: string, packId: string, language?: string, signal?: AbortSignal): Promise<import("./native.generated.js").StickerPackStickers>;
    /** Read one item within a selected pack, using its stable original identity. */
    stickerPackItem(accountId: string, packId: string, stickerId: string, language?: string, signal?: AbortSignal): Promise<import("./native.generated.js").StickerPackSticker>;
    /** Establish eligible-free membership. Already satisfied intents reconcile as no-ops. */
    addStickerPack(accountId: string, packId: string, key: string, signal?: AbortSignal): Promise<MediaJob>;
    /** Remove membership asynchronously, preserving Saved references and chat history. */
    removeStickerPack(accountId: string, packId: string, key: string, signal?: AbortSignal): Promise<MediaJob>;
    /** Read Saved membership and order from the official profile without refreshing it. */
    customStickers(accountId: string, signal?: AbortSignal): Promise<import("./native.generated.js").CustomStickerList>;
    /** Read one Saved sticker by its stable content identity. */
    customSticker(accountId: string, stickerId: string, signal?: AbortSignal): Promise<import("./native.generated.js").CustomSticker>;
    /** Prepare owned image/GIF bytes without saving or sending. Reuse the key after timeouts. */
    prepareSticker(accountId: string, input: import("./native.generated.js").StickerPreparationRequest, key: string, signal?: AbortSignal): Promise<MediaJob>;
    /** Save prepared media or a verified received sticker into Saved. Does not send. */
    addCustomSticker(accountId: string, input: import("./native.generated.js").AddCustomStickerRequest, key: string, signal?: AbortSignal): Promise<MediaJob>;
    /** Move with a fresh collection revision; null afterId means first. */
    moveCustomSticker(accountId: string, stickerId: string, input: import("./native.generated.js").MoveCustomStickerRequest, revision: string, key: string, signal?: AbortSignal): Promise<MediaJob>;
    /** Remove membership asynchronously. A stale revision returns HTTP 412. */
    removeCustomSticker(accountId: string, stickerId: string, revision: string, key: string, signal?: AbortSignal): Promise<MediaJob>;
    /** Request reconciliation instead of polling account collection lists. */
    syncStickers(accountId: string, input: import("./native.generated.js").StickerSyncRequest, key: string, signal?: AbortSignal): Promise<MediaJob>;
    /** Acquire one Saved original, one pack item or one selected pack; GET never starts transfers. */
    downloadSticker(accountId: string, input: import("./native.generated.js").StickerDownloadRequest, key: string, signal?: AbortSignal): Promise<MediaJob>;
    private stickerSubmission;
    /** Read the original preparation job and verified output/preview references. */
    stickerPreparation(accountId: string, preparationId: string, signal?: AbortSignal): Promise<MediaJob>;
    /** Send one stable Saved, added-pack or preparation reference. Reuse the submission key after timeouts. */
    sendSticker(accountId: string, input: import("./native.generated.js").StickerSendRequest, key: string, signal?: AbortSignal): Promise<MediaJob>;
    sendMedia(accountId: string, input: MediaSendRequest, key: string): Promise<MediaJob>;
    /**
     * Send 2 to 99 uploaded images and videos to one chat, one after another, as a `send_batch` job. With `asSet`
     * (at least 3 items) WeChat shows them together as one set. The job ends `partial` when some items failed;
     * retrying it sends again only the items that can be retried. Reuse the key after timeouts.
     */
    sendMediaBatch(accountId: string, input: Omit<MediaBatchSendRequest, "kind">, key: string): Promise<MediaJob>;
    private sendMediaJob;
    mediaAssets(accountId: string, messageId: string, signal?: AbortSignal): Promise<{
        items: MediaAsset[];
    }>;
    mediaAssetsBatch(accountId: string, messageIds: string[], signal?: AbortSignal): Promise<import("./native.generated.js").NativeMediaBatch>;
    transferMedia(accountId: string, input: MediaTransferRequest): Promise<MediaJob>;
    /** The copies of one forwarded chat-history item's image, video or file (item IDs come from the message's `chatHistory`). */
    chatHistoryItemMedia(accountId: string, messageId: string, itemId: string, signal?: AbortSignal): Promise<NativeMediaAssets>;
    /** Start downloading one copy of a forwarded chat-history item's attachment. */
    transferChatHistoryItemMedia(accountId: string, itemId: string, input: MediaTransferRequest): Promise<MediaJob>;
    /** List the media copies of one favorite item's picture, video, file or note body (`dataId` from `dataItems`). Never downloads. */
    favoriteItemMedia(accountId: string, favoriteId: number, dataId: string, signal?: AbortSignal): Promise<NativeMediaAssets>;
    /** Start downloading one copy of a favorite item's attachment or note body. */
    transferFavoriteItemMedia(accountId: string, favoriteId: number, dataId: string, input: FavoriteMediaTransferRequest): Promise<MediaJob>;
    mediaAsset(accountId: string, assetId: string): Promise<MediaAsset>;
    job(accountId: string, jobId: string, signal?: AbortSignal): Promise<MediaJob>;
    cancelJob(accountId: string, jobId: string): Promise<MediaJob>;
    retryJob(accountId: string, jobId: string, options?: NativeMediaJobRetryRequest): Promise<MediaJob>;
    repairMediaWriteback(accountId: string, limit?: number): Promise<NativeOperation>;
    /** Consume the bounded stream once, or cancel it; this never starts a CDN transfer. */
    mediaContentStream(accountId: string, assetId: string, options?: NativeMediaContentOptions): Promise<NativeMediaContentStream>;
    mediaContent(accountId: string, assetId: string, options?: NativeMediaContentOptions): Promise<NativeMediaContentMetadata & {
        bytes: Uint8Array;
    }>;
    markRead(accountId: string, threadId: string, expectedVersion: string): Promise<unknown>;
    events(accountId: string, after?: string, limit?: number): Promise<{
        items: NativeEvent[];
        nextCursor: string;
    }>;
    ack(accountId: string, consumerId: string, cursor: string): Promise<unknown>;
    watch(accountId: string, after?: string, signal?: AbortSignal, options?: {
        onActivity?: () => void;
    }): AsyncGenerator<NativeEvent>;
}
//# sourceMappingURL=native-client.d.ts.map
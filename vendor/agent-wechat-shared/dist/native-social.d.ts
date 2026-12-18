import type { MessageArticle, Moment, MomentCommentBody, MomentCommentOperation, MomentDeletion, MomentFeedRead, MomentFeedReadRequest, MomentMediaQuery, MomentMediaVariant, MomentNoticePage, MomentNoticesQuery, MomentNoticesRead, MomentPage, MomentPostJob, MomentPostRequest, MomentQuery, MomentsQuery, MomentsStatus, NativeContactLabelList, NativeOperation, RedPacketOpenResult, RedPacketQuery, RedPacketView } from "./native.generated.js";
import type { NativeBinaryContent } from "./native-images.ts";
import { NativeImageMethods } from "./native-images.ts";
/** Contact labels (tags), Moments and Official Account articles. */
export declare class NativeSocialMethods extends NativeImageMethods {
    /** List the account's contact labels as saved in the profile, without asking WeChat. */
    contactLabels(accountId: string, signal?: AbortSignal): Promise<NativeContactLabelList>;
    /** Fetch the account's contact labels from WeChat and save them in the profile. Poll the returned operation. */
    refreshContactLabels(accountId: string): Promise<NativeOperation>;
    /**
     * Create a contact label, or return the label that already has the name. The finished operation's
     * result carries the label's ID and name, and `reused` when it already existed. Retrying is safe.
     */
    createContactLabel(accountId: string, name: string): Promise<NativeOperation>;
    /** Rename a contact label. Renaming it to its current name sends nothing. */
    renameContactLabel(accountId: string, labelId: number, name: string): Promise<NativeOperation>;
    /** Delete a contact label. It no longer shows on any contact. A label that is already gone fails with `contact_label_not_found`. */
    deleteContactLabel(accountId: string, labelId: number): Promise<NativeOperation>;
    /** List the Moments feed, or one person's album, newest first. The first page is read from WeChat and stored in the profile. */
    moments(accountId: string, query?: MomentsQuery, signal?: AbortSignal): Promise<MomentPage>;
    /** Read one post from the profile, or from WeChat when it is not stored or `refresh` is set. */
    moment(accountId: string, postId: string, options?: MomentQuery & {
        signal?: AbortSignal;
    }): Promise<Moment>;
    /**
     * Read a post's photo or video (`full`, the default) or its thumbnail (`thumb`, a video's cover). The daemon
     * downloads and caches the file in the profile when it is not cached yet. `index` counts the post's media from 0.
     */
    momentMediaContent(accountId: string, postId: string, index: number, options?: MomentMediaQuery & {
        maxBytes?: number;
        range?: string;
        signal?: AbortSignal;
    }): Promise<NativeBinaryContent>;
    /**
     * Publish a post: text, photos, a video, or a shared link, article, Channels post or live stream, LiteApp page or
     * Favorites note. It runs as a job: poll it with `operation()`. The daemon sends a post once, and a post whose
     * outcome is unknown ends as `needs_review`. `idempotencyKey` is optional: retrying with the same key and request
     * returns the same job; without a key, each call starts a separate post job.
     */
    postMoment(accountId: string, request: MomentPostRequest, idempotencyKey?: string): Promise<MomentPostJob>;
    /** Delete one of the account's own posts. Deleting it again leaves it deleted. */
    deleteMoment(accountId: string, postId: string): Promise<MomentDeletion>;
    /** Read the local Moments feed indicator and unread interaction notice count from sns.db without querying WeChat. */
    momentsStatus(accountId: string, signal?: AbortSignal): Promise<MomentsStatus>;
    /** Mark the stored Moments feed indicator read locally in the profile. Repeating it is safe. */
    markMomentsRead(accountId: string, request?: MomentFeedReadRequest, signal?: AbortSignal): Promise<MomentFeedRead>;
    /**
     * List the likes, comments, replies and mentions on this account's posts and comments that the Moments sync
     * stored in the profile, newest first. Pass the previous page's `next` as `before` for the next page.
     */
    momentNotices(accountId: string, query?: MomentNoticesQuery, signal?: AbortSignal): Promise<MomentNoticePage>;
    /**
     * Mark all unread Moments notices read in the profile and notify other devices when the profile holds at least one
     * notice. Repeating it is safe.
     */
    markMomentNoticesRead(accountId: string, signal?: AbortSignal): Promise<MomentNoticesRead>;
    /** Like a post and return it. Repeating it is safe. */
    likeMoment(accountId: string, postId: string): Promise<Moment>;
    /** Take this account's like of a post back and return the post. Repeating it is safe. */
    unlikeMoment(accountId: string, postId: string): Promise<Moment>;
    /**
     * Comment on a post, or reply to one of its comments with `replyTo`. The comment is sent once; poll the returned
     * operation. When WeChat may have the comment but the outcome is unknown it stops at `needs_review` and is never sent
     * again. `idempotencyKey` is optional: retrying with the same key returns the same operation for 7 days, when the
     * operation and its key are removed; without a key, or with one reused after that, a retry may post the comment twice.
     */
    commentMoment(accountId: string, postId: string, body: MomentCommentBody, idempotencyKey?: string): Promise<MomentCommentOperation>;
    /** Delete one of this account's comments on a post and return the post. Repeating it is safe. */
    deleteMomentComment(accountId: string, postId: string, commentId: string): Promise<Moment>;
    /**
     * Read the Official Account article a saved message links to, as Markdown and optional structured
     * `media` metadata. The daemon fetches the page with the account's web session and stores nothing.
     * A message without an `mp.weixin.qq.com` link fails with `article_link_required`; a page that
     * cannot be read fails with `article_unavailable` (with a factual `reason` and, for non-200 HTTP
     * responses, `upstreamStatus`).
     */
    messageArticle(accountId: string, messageId: string, signal?: AbortSignal): Promise<MessageArticle>;
    /**
     * Read the Official Account article a saved link favorite points to, as Markdown and optional
     * structured `media` metadata. The daemon fetches the page with the account's web session and
     * stores nothing. A favorite without an `mp.weixin.qq.com` link fails with
     * `article_link_required`; a page that cannot be read fails with `article_unavailable` (with a
     * factual `reason` and, for non-200 HTTP responses, `upstreamStatus`).
     */
    favoriteArticle(accountId: string, favoriteId: number, signal?: AbortSignal): Promise<MessageArticle>;
    /**
     * Read the Official Account article a stored Moments post links to, as Markdown and optional
     * structured `media` metadata. The daemon fetches the page with the account's web session and
     * stores nothing. A post without an `mp.weixin.qq.com` link fails with `article_link_required`;
     * a page that cannot be read fails with `article_unavailable` (with a factual `reason` and, for
     * non-200 HTTP responses, `upstreamStatus`).
     */
    momentArticle(accountId: string, momentId: string, signal?: AbortSignal): Promise<MessageArticle>;
    /**
     * Read a Channels favorite's video (`full`, the default) or cover image (`thumb`).
     */
    favoriteChannelsMediaContent(accountId: string, favoriteId: number, variant?: MomentMediaVariant, signal?: AbortSignal): Promise<{
        bytes: Uint8Array;
        contentType: string | null;
    }>;
    protected readArticle(path: string, signal?: AbortSignal): Promise<MessageArticle>;
    /**
     * Inspect an ordinary red packet's cover status (`receivewxhb`) or receipt details (`qrydetailwxhb`)
     * without opening it. Moves no money and updates the official profile's red-packet status.
     */
    redPacket(accountId: string, messageId: string, query?: RedPacketQuery, signal?: AbortSignal): Promise<RedPacketView>;
    /**
     * Open an eligible ordinary red packet. The daemon inspects it first (`receivewxhb`), sends `openwxhb`
     * at most once when openable, updates the official profile's red-packet status, and reports how it ended.
     * Calling it again is safe: it checks the red packet first.
     */
    openRedPacket(accountId: string, messageId: string, signal?: AbortSignal): Promise<RedPacketOpenResult>;
}
//# sourceMappingURL=native-social.d.ts.map
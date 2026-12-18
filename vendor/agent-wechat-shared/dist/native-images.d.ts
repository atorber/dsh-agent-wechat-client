import type { NativeMediaTicket, NativeMediaTicketRequest, NativeOperation } from "./native.generated.js";
import { NativeGroupMethods } from "./native-groups.ts";
/** Saved image quality: the best copy saved (the default), or a specific one. */
export type NativeImageQuality = "best" | "original" | "standard" | "thumbnail";
/** Bytes of an image or video the daemon returned, with their media type. */
export type NativeBinaryContent = {
    bytes: Uint8Array;
    contentType: string;
};
/** Avatars, saved message images and media stream tickets. */
export declare class NativeImageMethods extends NativeGroupMethods {
    /**
     * Issue a short-lived, multi-use stream ticket bound to one media asset or Moments media item
     * on this account, so `<video>`/`<audio>` elements or browser downloads can stream without
     * putting persistent bearer tokens in URLs.
     */
    createMediaTicket(accountId: string, input: NativeMediaTicketRequest, signal?: AbortSignal): Promise<NativeMediaTicket>;
    /**
     * Resolve a relative `ticket.url` returned by `createMediaTicket()` against this client's
     * `baseUrl` (preserving any proxy path prefix), optionally appending `&download=1` and a
     * safe attachment `filename`.
     */
    mediaTicketUrl(ticketUrl: string, options?: {
        download?: boolean;
        filename?: string;
    }): string;
    refreshAvatar(accountId: string, username: string, options?: {
        roomId?: string;
    }): Promise<NativeOperation>;
    avatar(accountId: string, username: string, signal?: AbortSignal): Promise<{
        bytes: Uint8Array;
        contentType: string;
        etag: string | null;
    }>;
    /** Fetch the avatar image for a stored contact-card message. */
    messageCardAvatar(accountId: string, messageId: string, signal?: AbortSignal): Promise<{
        bytes: Uint8Array;
        contentType: string;
    }>;
    /** Get a saved image message at the requested quality. This reads saved bytes and never starts a download. */
    messageImage(accountId: string, messageId: string, options?: {
        quality?: NativeImageQuality;
        maxBytes?: number;
        signal?: AbortSignal;
    }): Promise<NativeBinaryContent>;
    /** Read a bounded binary response whose media type starts with one of `types`. */
    protected binaryContent(path: string, types: string[], maxBytes: number, signal?: AbortSignal, headers?: Record<string, string>): Promise<NativeBinaryContent>;
}
//# sourceMappingURL=native-images.d.ts.map
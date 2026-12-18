import { NativeGroupMethods } from "./native-groups.js";
import { id } from "./native-transport.js";
/** Avatars, saved message images and media stream tickets. */
export class NativeImageMethods extends NativeGroupMethods {
    /**
     * Issue a short-lived, multi-use stream ticket bound to one media asset or Moments media item
     * on this account, so `<video>`/`<audio>` elements or browser downloads can stream without
     * putting persistent bearer tokens in URLs.
     */
    createMediaTicket(accountId, input, signal) {
        return this.request(`v1/accounts/${id(accountId)}/media-tickets`, {
            method: "POST",
            body: JSON.stringify(input),
            signal,
        });
    }
    /**
     * Resolve a relative `ticket.url` returned by `createMediaTicket()` against this client's
     * `baseUrl` (preserving any proxy path prefix), optionally appending `&download=1` and a
     * safe attachment `filename`.
     */
    mediaTicketUrl(ticketUrl, options) {
        if (typeof ticketUrl !== "string" || !ticketUrl.startsWith("/v1/accounts/") || ticketUrl.startsWith("//") || /[\r\n\\]/.test(ticketUrl)) {
            throw new Error("Invalid media ticket URL");
        }
        const rawPath = ticketUrl.split("?")[0] ?? "";
        if (rawPath.split("/").some((segment) => segment === "." || segment === ".." || /%2e|%2f|%5c/i.test(segment))) {
            throw new Error("Invalid media ticket URL");
        }
        const resolved = new URL(ticketUrl.slice(1), this.baseUrl);
        if (resolved.origin !== this.baseUrl.origin || !resolved.pathname.startsWith(`${this.baseUrl.pathname}v1/accounts/`)) {
            throw new Error("Media ticket URL escaped client base URL");
        }
        if (options?.download)
            resolved.searchParams.set("download", "1");
        if (options?.filename !== undefined)
            resolved.searchParams.set("filename", options.filename);
        return resolved.toString();
    }
    refreshAvatar(accountId, username, options = {}) {
        return this.request(`v1/accounts/${id(accountId)}/avatars/${id(username)}/refresh`, { method: "POST", body: JSON.stringify(options) });
    }
    async avatar(accountId, username, signal) {
        const response = await this.response(`v1/accounts/${id(accountId)}/avatars/${id(username)}`, { signal });
        const type = response.headers.get("content-type") ?? "";
        if (!type.startsWith("image/")) {
            await response.body?.cancel();
            throw new Error("Cached avatar is not an image");
        }
        return { bytes: await this.readBounded(response, 16 * 1024 * 1024), contentType: type, etag: response.headers.get("etag") };
    }
    /** Fetch the avatar image for a stored contact-card message. */
    async messageCardAvatar(accountId, messageId, signal) {
        const response = await this.response(`v1/accounts/${id(accountId)}/messages/${id(messageId)}/card-avatar`, { signal });
        const type = response.headers.get("content-type") ?? "";
        if (!type.startsWith("image/")) {
            await response.body?.cancel();
            throw new Error("Contact card avatar is not an image");
        }
        return { bytes: await this.readBounded(response, 16 * 1024 * 1024), contentType: type };
    }
    /** Get a saved image message at the requested quality. This reads saved bytes and never starts a download. */
    messageImage(accountId, messageId, options = {}) {
        const { quality, maxBytes = 128 * 1024 * 1024, signal } = options;
        if (quality !== undefined && !["best", "original", "standard", "thumbnail"].includes(quality))
            throw new Error("Invalid image quality");
        const query = quality === undefined ? "" : `?quality=${quality}`;
        return this.binaryContent(`v1/accounts/${id(accountId)}/messages/${id(messageId)}/image${query}`, ["image/"], maxBytes, signal);
    }
    /** Read a bounded binary response whose media type starts with one of `types`. */
    async binaryContent(path, types, maxBytes, signal, headers) {
        if (!Number.isInteger(maxBytes) || maxBytes < 1)
            throw new Error("Invalid content bound");
        const response = await this.response(path, { signal, headers }, false, this.mediaTimeoutMs);
        const contentType = response.headers.get("content-type") ?? "";
        if (!types.some((type) => contentType.startsWith(type))) {
            await response.body?.cancel();
            throw new Error(`Native API returned ${contentType || "no media type"}, not ${types.join(" or ")}`);
        }
        return { bytes: await this.readBounded(response, maxBytes), contentType };
    }
}
//# sourceMappingURL=native-images.js.map
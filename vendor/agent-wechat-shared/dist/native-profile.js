import { NativeSocialMethods } from "./native-social.js";
import { id } from "./native-transport.js";
const MAX_PROFILE_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_QR_IMAGE_BYTES = 4 * 1024 * 1024;
function imageBody(bytes, contentType) {
    const size = bytes instanceof Blob ? bytes.size : bytes.byteLength;
    if (!size || size > MAX_PROFILE_IMAGE_BYTES)
        throw new Error("Profile image size must be between 1 byte and 10 MiB");
    const mime = contentType || "application/octet-stream";
    const body = bytes instanceof Blob
        ? bytes.slice(0, bytes.size, mime)
        : new Blob([bytes.buffer instanceof ArrayBuffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes)], {
            type: mime,
        });
    return { body, contentType: mime };
}
function qrQuery(style) {
    if (style === undefined)
        return "";
    if (style !== "classic" && style !== "colorful")
        throw new Error("Invalid QR code style");
    return `?style=${style}`;
}
function decodeHeaderValue(raw) {
    if (!raw)
        return null;
    try {
        return decodeURIComponent(raw);
    }
    catch {
        return raw;
    }
}
/** Logged-in account personal profile: fields, avatar, Moments cover, and own QR code. */
export class NativeProfileMethods extends NativeSocialMethods {
    /** Read the logged-in account's personal profile. Pass `{ refresh: true }` to force a live `getprofile` fetch. */
    ownProfile(accountId, options = {}) {
        const query = options.refresh ? "?refresh=true" : "";
        return this.request(`v1/accounts/${id(accountId)}/profile${query}`, { signal: options.signal });
    }
    /** Update one or more personal profile fields (nickname, gender, region, signature, pat suffix). */
    updateOwnProfile(accountId, patch, signal) {
        return this.request(`v1/accounts/${id(accountId)}/profile`, {
            method: "PATCH",
            body: JSON.stringify(patch),
            signal,
        });
    }
    /** Fetch the logged-in account's own avatar image bytes. */
    async ownAvatar(accountId, signal) {
        const response = await this.response(`v1/accounts/${id(accountId)}/profile/avatar`, { signal });
        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.startsWith("image/")) {
            await response.body?.cancel();
            throw new Error("Own avatar response is not an image");
        }
        return {
            bytes: await this.readBounded(response, 16 * 1024 * 1024),
            contentType,
            etag: response.headers.get("etag"),
        };
    }
    /** Upload a new profile avatar image (JPEG, PNG, WebP, or GIF up to 10 MiB). */
    async updateOwnAvatar(accountId, bytes, contentType = "image/jpeg", signal) {
        const prepared = imageBody(bytes, contentType);
        const response = await this.response(`v1/accounts/${id(accountId)}/profile/avatar`, {
            method: "PUT",
            body: prepared.body,
            headers: { "Content-Type": prepared.contentType },
            signal,
        }, false, this.mediaTimeoutMs);
        return JSON.parse(new TextDecoder().decode(await this.readBounded(response)));
    }
    /** Fetch the logged-in account's current Moments cover image bytes. */
    async ownCover(accountId, signal) {
        const response = await this.response(`v1/accounts/${id(accountId)}/profile/cover`, { signal });
        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.startsWith("image/")) {
            await response.body?.cancel();
            throw new Error("Own Moments cover response is not an image");
        }
        return {
            bytes: await this.readBounded(response, 16 * 1024 * 1024),
            contentType,
            etag: response.headers.get("etag"),
        };
    }
    /** Upload a new Moments cover photo (JPEG, PNG, WebP, or GIF up to 10 MiB) with optional vertical offset (-1.0..1.0). */
    async updateOwnCover(accountId, bytes, options = {}) {
        const prepared = imageBody(bytes, options.contentType ?? "image/jpeg");
        if (options.offset !== undefined && (!Number.isFinite(options.offset) || options.offset < -1 || options.offset > 1)) {
            throw new Error("Moments cover offset must be between -1 and 1");
        }
        const query = options.offset === undefined ? "" : `?offset=${encodeURIComponent(String(options.offset))}`;
        const response = await this.response(`v1/accounts/${id(accountId)}/profile/cover${query}`, {
            method: "PUT",
            body: prepared.body,
            headers: { "Content-Type": prepared.contentType },
            signal: options.signal,
        }, false, this.mediaTimeoutMs);
        return JSON.parse(new TextDecoder().decode(await this.readBounded(response)));
    }
    /** Fetch the logged-in account's personal QR code live from WeChat without storing it. */
    async ownQrCode(accountId, options = {}) {
        const response = await this.response(`v1/accounts/${id(accountId)}/profile/qr-code${qrQuery(options.style)}`, { signal: options.signal });
        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.startsWith("image/")) {
            await response.body?.cancel();
            throw new Error("Own QR code response is not an image");
        }
        return {
            bytes: await this.readBounded(response, MAX_QR_IMAGE_BYTES),
            contentType,
            url: response.headers.get("x-qr-code-url"),
            footer: decodeHeaderValue(response.headers.get("x-qr-code-footer")),
        };
    }
    /** Revoke the account's previous personal QR code link and return the newly issued QR code. */
    async resetOwnQrCode(accountId, options = {}) {
        const response = await this.response(`v1/accounts/${id(accountId)}/profile/qr-code/reset${qrQuery(options.style)}`, {
            method: "POST",
            signal: options.signal,
        });
        const contentType = response.headers.get("content-type") ?? "";
        if (!contentType.startsWith("image/")) {
            await response.body?.cancel();
            throw new Error("Own QR code response is not an image");
        }
        return {
            bytes: await this.readBounded(response, MAX_QR_IMAGE_BYTES),
            contentType,
            url: response.headers.get("x-qr-code-url"),
            footer: decodeHeaderValue(response.headers.get("x-qr-code-footer")),
        };
    }
}
//# sourceMappingURL=native-profile.js.map
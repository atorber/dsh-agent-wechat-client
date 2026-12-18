import type { OwnProfilePatchInput, OwnProfileView, OwnQrCodeStyle } from "./native.generated.js";
import { NativeSocialMethods } from "./native-social.ts";
/** Own QR code bytes returned by `ownQrCode` and `resetOwnQrCode`. */
export type NativeOwnQrCode = {
    bytes: Uint8Array;
    contentType: string;
    url: string | null;
    footer: string | null;
};
/** Own avatar or Moments cover bytes with ETag. */
export type NativeOwnImage = {
    bytes: Uint8Array;
    contentType: string;
    etag: string | null;
};
/** Logged-in account personal profile: fields, avatar, Moments cover, and own QR code. */
export declare class NativeProfileMethods extends NativeSocialMethods {
    /** Read the logged-in account's personal profile. Pass `{ refresh: true }` to force a live `getprofile` fetch. */
    ownProfile(accountId: string, options?: {
        refresh?: boolean;
        signal?: AbortSignal;
    }): Promise<OwnProfileView>;
    /** Update one or more personal profile fields (nickname, gender, region, signature, pat suffix). */
    updateOwnProfile(accountId: string, patch: OwnProfilePatchInput, signal?: AbortSignal): Promise<OwnProfileView>;
    /** Fetch the logged-in account's own avatar image bytes. */
    ownAvatar(accountId: string, signal?: AbortSignal): Promise<NativeOwnImage>;
    /** Upload a new profile avatar image (JPEG, PNG, WebP, or GIF up to 10 MiB). */
    updateOwnAvatar(accountId: string, bytes: Uint8Array | Blob, contentType?: string, signal?: AbortSignal): Promise<OwnProfileView>;
    /** Fetch the logged-in account's current Moments cover image bytes. */
    ownCover(accountId: string, signal?: AbortSignal): Promise<NativeOwnImage>;
    /** Upload a new Moments cover photo (JPEG, PNG, WebP, or GIF up to 10 MiB) with optional vertical offset (-1.0..1.0). */
    updateOwnCover(accountId: string, bytes: Uint8Array | Blob, options?: {
        contentType?: string;
        offset?: number;
        signal?: AbortSignal;
    }): Promise<OwnProfileView>;
    /** Fetch the logged-in account's personal QR code live from WeChat without storing it. */
    ownQrCode(accountId: string, options?: {
        style?: OwnQrCodeStyle;
        signal?: AbortSignal;
    }): Promise<NativeOwnQrCode>;
    /** Revoke the account's previous personal QR code link and return the newly issued QR code. */
    resetOwnQrCode(accountId: string, options?: {
        style?: OwnQrCodeStyle;
        signal?: AbortSignal;
    }): Promise<NativeOwnQrCode>;
}
//# sourceMappingURL=native-profile.d.ts.map
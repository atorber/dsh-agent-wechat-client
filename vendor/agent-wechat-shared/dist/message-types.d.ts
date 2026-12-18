import type { NativeMessage } from "./native.generated.js";
/** Named WeChat message `type` codes shared across UI and SDK helpers. */
export declare const WECHAT_MESSAGE_TYPE: {
    readonly TEXT: 1;
    readonly IMAGE: 3;
    readonly VOICE: 34;
    readonly MAIL_NOTICE: 35;
    readonly CONTACT_CARD: 42;
    readonly VIDEO: 43;
    readonly STICKER: 47;
    readonly LOCATION: 48;
    readonly APP: 49;
    readonly VOIP_CALL: 50;
    readonly SHORT_VIDEO: 62;
    readonly WECOM_CONTACT_CARD: 66;
    readonly CUSTOMER_SUPPORT_CARD: 67;
    readonly SYSTEM_MIN: 10000;
    readonly RECALLED_SYSTEM: 10002;
};
/** Named WeChat type-49 (`APP`) `appMessageType` subtype codes. */
export declare const WECHAT_APP_SUBTYPE: {
    readonly TEXT: 1;
    /** A music card. */
    readonly MUSIC: 3;
    /** A video link card. */
    readonly VIDEO_LINK: 4;
    readonly LINK: 5;
    readonly FILE: 6;
    readonly STICKER: 8;
    readonly CHAT_HISTORY: 19;
    readonly CHANNELS_CARD: 50;
    readonly CHANNELS_VIDEO: 51;
    readonly GROUP_NOTE: 53;
    readonly QUOTE_REPLY: 57;
    /** A pat line (拍一拍), shown as a centred system line. */
    readonly PAT: 62;
    /** The notice a sender's client posts while it uploads a file. */
    readonly FILE_UPLOAD_NOTICE: 74;
    /** A group announcement. */
    readonly GROUP_ANNOUNCEMENT: 87;
    /** The other file form. No sample of it has been seen on the desktop platforms. */
    readonly FILE_VARIANT: 130;
    /** The other upload-notice form. No sample of it has been seen on the desktop platforms. */
    readonly FILE_UPLOAD_NOTICE_VARIANT: 131;
    readonly TRANSFER: 2000;
    /** A red packet or a group split bill. */
    readonly RED_PACKET: 2001;
    /** A Relative Card (亲属卡) record, which the desktop client doesn't open. */
    readonly RELATIVE_CARD: 2002;
    /** Another transfer record form, which the desktop client doesn't open. */
    readonly TRANSFER_VARIANT: 2011;
};
/** Whether a stored message is a pat line (type 49, subtype 62). */
export declare function isPatMessage(message: Pick<NativeMessage, "type" | "appMessageType">): boolean;
/** Whether a WeChat message type code represents a system notice (`>= 10000`). */
export declare function isSystemMessageType(type: number): boolean;
/**
 * Whether a stored message can be selected for multi-message download.
 * Includes text, media, voice notes, contact cards (personal, OA, WeCom, support),
 * locations, links, quotes and stickers; excludes recalled and system rows.
 */
export declare function isDownloadableMessage(message: Pick<NativeMessage, "type" | "recall">): boolean;
/**
 * Whether a stored chat message can be saved to Favorites via `POST /favorites`.
 * Matches the backend's 5 supported kinds (non-empty text, link, location, image, video)
 * for non-recalled messages that WeChat has assigned a positive server ID.
 */
export declare function isFavoritableMessage(message: Pick<NativeMessage, "type" | "appMessageType" | "body" | "recall" | "serverId">): boolean;
/** Why a saved message changed, sent as `change` in the data of a `message.updated` event. */
export declare const NATIVE_MESSAGE_CHANGE: {
    /** An upload notice became the file it announced; the message ID stays the same. */
    readonly FILE_UPLOAD_COMPLETED: "file_upload_completed";
    /** An upload notice was deleted because its file was already saved or recalled; the message no longer exists. */
    readonly FILE_UPLOAD_REMOVED: "file_upload_removed";
    /** A transfer or red packet changed status, such as accepted, refused or expired. */
    readonly PAYMENT_STATUS_CHANGED: "payment_status_changed";
    /** A voice note that was still being recorded finished. */
    readonly VOICE_NOTE_FINISHED: "voice_note_finished";
    /** A forwarded chat history's full content was fetched and saved. */
    readonly CHAT_HISTORY_EXPANDED: "chat_history_expanded";
};
//# sourceMappingURL=message-types.d.ts.map
import type { NativeAccessTokenList, NativeIssuedAccessToken, NativeRevokedAccessToken, NativeStatus, StorageUsage, TokenRequest } from "./native.generated.js";
import { NativeTransport } from "./native-transport.ts";
/** Daemon administration: health, API tokens, shutdown and an account's stored records. */
export declare class NativeDaemonMethods extends NativeTransport {
    /** Report that the daemon is running. The daemon answers this without checking the token. */
    health(): Promise<{
        status: string;
    }>;
    /** List the API tokens that have been issued, without their secret values. Needs the owner token. */
    tokens(signal?: AbortSignal): Promise<NativeAccessTokenList>;
    /** Create an API token limited to chosen accounts and scopes. The secret value is returned only here. Needs the owner token. */
    issueToken(input: TokenRequest): Promise<NativeIssuedAccessToken>;
    /** Revoke an API token so it stops working. `revoked` is false when no token has the ID. Needs the owner token. */
    revokeToken(tokenId: string): Promise<NativeRevokedAccessToken>;
    /**
     * Stop the daemon. Pass the status this client read: the daemon stops only when its process ID,
     * server ID and ownership generation still match, so a stale caller cannot stop a newer daemon.
     * Needs the owner token.
     */
    shutdownDaemon(status: Pick<NativeStatus, "pid" | "serverId" | "ownershipGeneration">): Promise<{
        state: string;
        logout: boolean;
    }>;
    /** Size of the account's control database and counts of pending, blocked or needs-review work. */
    storageUsage(accountId: string, signal?: AbortSignal): Promise<StorageUsage>;
    /** Describe the layout of the account's saved WeChat profile. */
    profileSchema(accountId: string, signal?: AbortSignal): Promise<Record<string, unknown>>;
    /** Repair the account profile from records the daemon already holds. It never resends messages or starts transfers. */
    recoverProjection(accountId: string): Promise<Record<string, unknown>>;
}
//# sourceMappingURL=native-daemon.d.ts.map
export type NativeListOptions = {
    cursor?: string;
    limit?: number;
    query?: string;
    kind?: string;
};
/** Native v1 HTTP transport shared by every client method. This does not start a daemon. */
export type NativeClientOptions = {
    baseUrl: string;
    token: string;
    fetch?: typeof fetch;
    timeoutMs?: number;
    mediaTimeoutMs?: number;
    streamIdleTimeoutMs?: number;
};
export declare class NativeApiError extends Error {
    readonly status: number;
    readonly code: string;
    readonly retryable: boolean;
    readonly reason?: string;
    readonly upstreamStatus?: number;
    constructor(status: number, code: string, retryable?: boolean, reason?: string, upstreamStatus?: number);
}
export declare function validateNativeBaseUrl(input: string): URL;
export declare const id: (value: string) => string;
export declare const decimal: (value: string) => string;
export declare function listQuery(input?: string | NativeListOptions): string;
/** The HTTP transport: authentication, timeouts, bounded reads and the renamed-route fallback. */
export declare class NativeTransport {
    /** False once the hub has answered a renamed route as unknown; later requests use the older paths. */
    private renamedRoutesSupported;
    readonly baseUrl: URL;
    protected readonly token: string;
    private readonly fetchImpl;
    protected readonly timeoutMs: number;
    protected readonly mediaTimeoutMs: number;
    protected readonly streamIdleTimeoutMs: number;
    constructor(options: NativeClientOptions);
    protected response(path: string, init?: RequestInit, stream?: boolean, timeoutMs?: number): Promise<Response>;
    protected readBounded(response: Response, max?: number): Promise<Uint8Array>;
    request<T>(path: string, init?: RequestInit, timeoutMs?: number): Promise<T>;
}
//# sourceMappingURL=native-transport.d.ts.map
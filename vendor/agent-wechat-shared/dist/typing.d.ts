/**
 * True when `threadId` has the shape of a 1:1 personal WeChat peer that can
 * receive typing indicators (excludes groups, WeCom, official accounts,
 * built-in system threads, and self).
 */
export declare function isTypingSupportedThread(threadId: string | null | undefined, ownUsername?: string | null): threadId is string;
//# sourceMappingURL=typing.d.ts.map
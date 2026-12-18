import type { NativeConsumerEventKind, NativeEvent, NativeEventOf, NativeKnownEvent } from "./native.generated.js";
export { NATIVE_CONSUMER_EVENT_KINDS, NATIVE_DIAGNOSTIC_EVENT_KINDS } from "./native.generated.ts";
/**
 * The event as a `NativeKnownEvent`, which narrows on `kind` to that kind's typed
 * `data`, or `undefined` when this SDK does not know the kind (a newer daemon may
 * send one; ignore it).
 */
export declare function knownEvent(event: NativeEvent): NativeKnownEvent | undefined;
/** Whether `event` is of consumer kind `kind`, narrowing its `data` to that kind's payload. */
export declare function isEventKind<K extends NativeConsumerEventKind>(event: NativeEvent, kind: K): event is NativeEventOf<K>;
//# sourceMappingURL=native-events.d.ts.map
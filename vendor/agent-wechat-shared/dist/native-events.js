import { NATIVE_CONSUMER_EVENT_KINDS, NATIVE_DIAGNOSTIC_EVENT_KINDS } from "./native.generated.js";
export { NATIVE_CONSUMER_EVENT_KINDS, NATIVE_DIAGNOSTIC_EVENT_KINDS } from "./native.generated.js";
const known = new Set([...NATIVE_CONSUMER_EVENT_KINDS, ...NATIVE_DIAGNOSTIC_EVENT_KINDS]);
/**
 * The event as a `NativeKnownEvent`, which narrows on `kind` to that kind's typed
 * `data`, or `undefined` when this SDK does not know the kind (a newer daemon may
 * send one; ignore it).
 */
export function knownEvent(event) {
    return known.has(event.kind) ? event : undefined;
}
/** Whether `event` is of consumer kind `kind`, narrowing its `data` to that kind's payload. */
export function isEventKind(event, kind) {
    return event.kind === kind;
}
//# sourceMappingURL=native-events.js.map
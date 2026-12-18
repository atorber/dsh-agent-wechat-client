import type { CallAudioFormat, CallCommand, CallEvent, CallMediaCommand, CallMediaSyncMode, CallReadyScope, CallTicketSocket, CallTrack, CallType, CallVideoCapabilities, CallVideoCodec } from "./native.generated.js";
export type CallAudioTrack = Extract<CallTrack, {
    media: "audio";
}>;
export type CallVideoTrack = Extract<CallTrack, {
    media: "video";
}>;
export type { CallAudioFormat, CallTrack, CallCommand, CallControl, CallParticipantControl, CallEvent, CallMediaSyncMode, CallSnapshot, CallPendingOffer, CallReadyScope, CallConferenceInvitation, CallParticipant, CallParticipantStatus, CallParticipantStatusKind, CallInvitationResult, CallType, CallVideoCapabilities, CallVideoCodec, CallVideoFormat, CallVideoMode, CallTicketSocket, CallTicketRequest, CallTicketResponse, } from "./native.generated.js";
export declare const NATIVE_CALL_MAX_FRAME_BYTES: number;
export declare const NATIVE_CALL_MAX_VIDEO_FRAME_BYTES: number;
export declare const NATIVE_CALL_PROTOCOL_VERSION = 4;
export declare const NATIVE_CALL_SUPPORTED_PROTOCOL_VERSIONS: readonly [3, 4];
export declare const NATIVE_CALL_VIDEO_FLAG_KEYFRAME = 1;
export declare const NATIVE_CALL_VIDEO_FLAG_CODEC_CONFIG = 2;
export declare const NATIVE_CALL_VIDEO_FLAG_ROTATE_90 = 4;
export declare const NATIVE_CALL_VIDEO_FLAG_ROTATE_180 = 8;
export declare const NATIVE_CALL_VIDEO_FLAG_ROTATE_270 = 12;
export declare const NATIVE_CALL_VIDEO_FLAG_ROTATION_MASK = 12;
export type NativeCallVideoRotationDegrees = 0 | 90 | 180 | 270;
export type NativeCallPcmFormat = CallAudioFormat;
export type NativeCallMediaFrame = {
    trackId: number;
    generation: number;
    payload: Uint8Array;
    /** Per-track sequence, independent of transport and application generations. */
    sequence?: number;
    /** Per-channel sample position on the shared call timeline, including queue drops. */
    sampleOffset?: number;
    /** Stream timestamp in microseconds from the WXCM v3 header. */
    timestampMicros?: number;
    /** Monotonic arrival time when a PCM observer is attached. */
    receivedAtMs?: number;
};
export type NativeCallVideoFrame = {
    trackId: number;
    generation: number;
    codec: CallVideoCodec;
    flags: number;
    keyframe: boolean;
    codecConfig: boolean;
    rotationDegrees: NativeCallVideoRotationDegrees;
    sequence: number;
    timestampMicros: number;
    payload: Uint8Array;
};
export type NativeCallKeyframeRequest = {
    callId: string;
    trackId: number;
    generation: number;
};
export type NativeCallDialOptions = {
    callType?: CallType;
    cameraEnabled?: boolean;
    muted?: boolean;
};
export type NativeCallAnswerOptions = {
    cameraEnabled?: boolean;
    muted?: boolean;
};
export type NativeCallJoinOptions = {
    cameraEnabled?: boolean;
    muted?: boolean;
};
export type NativeCallPcmSendOptions = {
    /** Monotonic sender-clock timestamp in microseconds (used with `mediaSync: "shared_clock"`). */
    timestampMicros?: number;
};
export type NativeCallVideoSendOptions = {
    codec?: CallVideoCodec;
    keyframe?: boolean;
    codecConfig?: boolean;
    rotationDegrees?: NativeCallVideoRotationDegrees;
    timestampMicros?: number;
};
export type NativeCallAttachMediaOptions = {
    observePcm?: NativeCallPcmObserver;
    /** Opt into cross-stream A/V pacing on call protocol v4+ daemons. Omit for live calls. */
    mediaSync?: CallMediaSyncMode;
    /** Maximum arrival skew in milliseconds absorbed in `shared_clock` mode (0..=1000, default 400). */
    maxSyncSkewMs?: number;
};
export type NativeCallTicketProvider = (socket: CallTicketSocket, callId?: string) => Promise<string>;
export type NativeCallPcmObserver = (arrival: {
    receivedAtMs: number;
    samples: number;
    queueDepth: number;
    droppedSamples: number;
}) => void;
export interface NativeCallSocket {
    readonly readyState: number;
    readonly bufferedAmount: number;
    binaryType: string;
    onopen: ((event: unknown) => void) | null;
    onmessage: ((event: {
        data: unknown;
    }) => void) | null;
    onerror: ((event: unknown) => void) | null;
    onclose: ((event: unknown) => void) | null;
    send(data: string | Uint8Array): void;
    close(code?: number, reason?: string): void;
}
export type NativeCallWebSocketFactory = (url: string, options: {
    headers: Record<string, string>;
    maxPayload: number;
}) => NativeCallSocket;
export declare class NativeCallError extends Error {
    readonly code: string;
    readonly outcomeUnknown: boolean;
    constructor(code: string, outcomeUnknown?: boolean);
}
type CallHello = Extract<CallEvent, {
    type: "hello";
}>;
type CallResult = Extract<CallEvent, {
    type: "command.result";
}>;
type MediaReady = Extract<CallEvent, {
    type: "media.ready";
}>;
export type NativeCallsClientOptions = {
    baseUrl: string;
    token?: string;
    ticketProvider?: NativeCallTicketProvider;
    accountId: string;
    webSocketFactory: NativeCallWebSocketFactory;
    handshakeTimeoutMs?: number;
    commandTimeoutMs?: number;
    maxEvents?: number;
    maxBufferedBytes?: number;
};
/** Explicitly connected headless call controller. No command is automatically
 * retried, no readiness is implied by connection, and no microphone is opened. */
export declare class NativeCallsClient {
    private readonly options;
    private readonly queue;
    private readonly pending;
    private socket?;
    private opening?;
    private openResolve?;
    private openReject?;
    private handshakeTimer?;
    private hello?;
    private closed;
    private owner?;
    private readonly media;
    constructor(options: NativeCallsClientOptions);
    connect(): Promise<CallHello>;
    events(): AsyncIterable<CallEvent>;
    private receive;
    command(command: CallCommand): Promise<CallResult>;
    ready(requestId: string, ready: boolean, format?: CallAudioFormat | undefined, scope?: CallReadyScope, video?: CallVideoCapabilities): Promise<CallResult>;
    dial(requestId: string, contactId: string, options?: NativeCallDialOptions): Promise<CallResult>;
    startConference(requestId: string, groupId: string, invitees: string[], options?: NativeCallDialOptions): Promise<CallResult>;
    joinConference(requestId: string, invitationId: string, invitationRevision: number, options?: NativeCallJoinOptions): Promise<CallResult>;
    invite(requestId: string, callId: string, contactIds: string[]): Promise<CallResult>;
    answer(requestId: string, callId: string, expectedRevision: number, options?: NativeCallAnswerOptions): Promise<CallResult>;
    setMute(requestId: string, callId: string, muted: boolean): Promise<CallResult>;
    setCamera(requestId: string, callId: string, enabled: boolean): Promise<CallResult>;
    /** Say whether you watch the video you receive: one track, or every track when `trackId` is
     * omitted. Watching is on until you turn it off. Daemons older than 3.6.0 close the control
     * socket on this command, which ends the call. */
    setWatching(requestId: string, callId: string, enabled: boolean, trackId?: number): Promise<CallResult>;
    /** Acceptance starts termination. Retain control and media transports until
     * the terminal call.state event; a lost confirmation leaves an unknown outcome. */
    end(type: "call.reject" | "call.cancel" | "call.hangup", requestId: string, callId: string, expectedRevision: number): Promise<CallResult>;
    /** Negotiated call protocol version after `connect()` completes. */
    protocolVersion(): number | undefined;
    /** Whether the daemon supports `call.clear_video` and `shared_clock` media sync (protocol v4+). */
    supportsSyntheticMedia(): boolean;
    clearAudio(requestId: string, callId: string): Promise<CallResult>;
    /** Discard queued outgoing video without turning the camera off for the remote party.
     * Rejects locally with `unsupported_protocol_version` when connected to a v3 daemon. */
    clearVideo(requestId: string, callId: string): Promise<CallResult>;
    attachMedia(callId: string, observeOrOptions?: NativeCallPcmObserver | NativeCallAttachMediaOptions): Promise<NativeCallMediaClient>;
    private dropMedia;
    private fail;
    close(): void;
}
/** Owner-only binary WXCM v3 media socket. connect resolves only after the server's
 * media.ready acknowledgement; opening TCP/WebSocket alone does not establish attachment. */
export declare class NativeCallMediaClient {
    private readonly options;
    private readonly callId;
    private readonly attachment;
    private readonly observePcm?;
    private readonly queue;
    private readonly videoQueue;
    private readonly keyframeQueue;
    private readonly sampleOffsets;
    private socket?;
    private opening?;
    private openResolve?;
    private openReject?;
    private timer?;
    private readyEvent?;
    private sendGeneration?;
    private videoSendGeneration?;
    private sendSequence;
    private videoSendSequence;
    private ending;
    private closed;
    constructor(options: NativeCallsClientOptions, callId: string, attachment: CallMediaCommand, observePcm?: NativeCallPcmObserver);
    connect(): Promise<MediaReady>;
    frames(): AsyncIterable<NativeCallMediaFrame>;
    videoFrames(): AsyncIterable<NativeCallVideoFrame>;
    keyframeRequests(): AsyncIterable<NativeCallKeyframeRequest>;
    private audioSendTrack;
    private videoSendTrack;
    tracks(): {
        sendTrack: CallAudioTrack;
        receiveTracks: CallAudioTrack[];
    };
    videoTracks(): {
        sendTrack: CallVideoTrack | null;
        receiveTracks: CallVideoTrack[];
    };
    private receive;
    /** Called from authenticated control track updates as well as this socket. */
    updateTrack(track: CallTrack): void;
    /** Stop audio and video immediately without detaching the owner before termination. */
    stopAudio(): void;
    /** Send PCM chunks as binary WXCM v3 frames, with the generation captured for
     * this producer. The daemon frames and clocks the samples, but queues at most
     * eight seconds: a chunk that does not fit fails this socket with `capacity`
     * and ends the call. Hold longer audio in the caller and send it as it plays.
     * An old producer cannot silently adopt the new generation after clearAudio. */
    sendPcm(samples: Int16Array, generation: number, options?: NativeCallPcmSendOptions): void;
    /** Send one encoded video frame (Annex-B H.265/H.264 or JPEG) on the negotiated
     * video send track for the captured generation. */
    sendVideo(payload: Uint8Array, generation: number, options?: NativeCallVideoSendOptions): void;
    /** Ask the remote sender of a receive video track to emit a fresh keyframe. */
    requestKeyframe(trackId: number): void;
    private fail;
    close(): void;
}
//# sourceMappingURL=native-calls.d.ts.map
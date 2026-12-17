import { useEffect, useRef, useState } from "react";
import type { ArcTurn } from "@/lib/arc";
import { createArcVoiceDetector, encodeArcVoiceWav } from "@/lib/arc-audio";

export type ArcVoicePhase = "off" | "starting" | "listening" | "recording" | "processing" | "replying";

type Session = {
  abort: AbortController;
  context: AudioContext;
  stream?: MediaStream;
  node?: AudioWorkletNode;
  cooldown?: number;
};

function release(session: Session) {
  session.abort.abort();
  window.clearTimeout(session.cooldown);
  session.node?.port.close();
  session.stream?.getTracks().forEach(track => track.stop());
  void session.context.close().catch(() => undefined);
}

export function useArcVoiceChat({ onTurn, stopPlayback, getSessionId }: {
  onTurn: (turn: ArcTurn) => Promise<void>;
  stopPlayback: () => void;
  getSessionId?: () => string | null;
}) {
  const [phase, setPhase] = useState<ArcVoicePhase>("off");
  const [error, setError] = useState("");
  const active = useRef<Session | null>(null);
  const currentStopPlayback = useRef(stopPlayback);
  const currentGetSessionId = useRef(getSessionId);
  useEffect(() => { currentStopPlayback.current = stopPlayback; }, [stopPlayback]);
  useEffect(() => { currentGetSessionId.current = getSessionId; }, [getSessionId]);

  function stop() {
    const session = active.current;
    active.current = null;
    if (session) release(session);
    setPhase("off");
    if (session) currentStopPlayback.current();
  }

  useEffect(() => {
    function endSession() {
      const session = active.current;
      if (!session) return;
      active.current = null;
      release(session);
    }
    function onVisibility() {
      if (document.visibilityState === "visible" || !active.current) return;
      endSession();
      currentStopPlayback.current();
      setPhase("off");
    }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", endSession);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", endSession);
      endSession();
    };
  }, []);

  async function start() {
    if (active.current) return;
    setError("");
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined" || typeof AudioWorkletNode === "undefined") {
      setError("Voice chat needs a microphone-capable browser on HTTPS or localhost.");
      return;
    }
    let context: AudioContext;
    try { context = new AudioContext(); } catch {
      setError("Arc couldn’t start browser audio. Check your audio device and try again.");
      return;
    }
    const session: Session = { abort: new AbortController(), context };
    active.current = session;
    currentStopPlayback.current();
    setPhase("starting");
    try {
      // Resume during the user's click before awaiting microphone permission.
      const ready = session.context.resume();
      void ready.catch(() => undefined);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (active.current !== session) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      session.stream = stream;
      await ready;
      await session.context.audioWorklet.addModule("/arc/microphone.js");
      if (active.current !== session) return;
      const source = session.context.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(session.context, "arc-microphone");
      session.node = node;
      const track = stream.getAudioTracks()[0];
      let recording = false;
      let suspended = false;
      let detector = createArcVoiceDetector();
      track.onended = () => {
        if (active.current !== session) return;
        stop();
        setError("The microphone disconnected. Start voice chat to reconnect.");
      };

      async function exchange(turn: Float32Array[]) {
        suspended = true;
        track.enabled = false;
        setPhase("processing");
        setError("");
        try {
          const activeSession = currentGetSessionId.current?.();
          const headers: Record<string, string> = { "Content-Type": "audio/wav", "X-Arc-Turn-Id": crypto.randomUUID() };
          if (activeSession) headers["X-Arc-Session-Id"] = activeSession;
          const response = await fetch("/api/arc", {
            method: "POST",
            headers,
            body: encodeArcVoiceWav(turn, session.context.sampleRate),
            signal: session.abort.signal,
          });
          if (active.current !== session || response.status === 204) return;
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || "Arc couldn’t complete that voice turn.");
          if (active.current !== session) return;
          if (result.reply) setPhase("replying");
          await onTurn(result);
        } catch (reason) {
          if (active.current === session) setError(reason instanceof Error ? reason.message : "Voice chat couldn’t complete that turn.");
        } finally {
          if (active.current === session) session.cooldown = window.setTimeout(() => {
            detector = createArcVoiceDetector();
            track.enabled = true;
            suspended = false;
            setPhase("listening");
          }, 300);
        }
      }

      node.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (suspended || active.current !== session) return;
        const frame = detector.push(event.data);
        if (frame.turn) void exchange(frame.turn);
        else if (recording !== frame.recording) setPhase(frame.recording ? "recording" : "listening");
        recording = frame.recording;
      };
      // This worklet posts PCM frames and outputs silence. The microphone is never monitored through speakers.
      source.connect(node).connect(session.context.destination);
      setPhase("listening");
    } catch (reason) {
      if (active.current !== session) return;
      stop();
      if (reason instanceof DOMException && reason.name === "NotAllowedError") {
        let permState: PermissionState | null = null;
        try {
          if (navigator.permissions?.query) {
            const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
            permState = status.state;
          }
        } catch { /* Permissions API optional across browsers */ }
        setError(permState === "denied"
          ? "Microphone is blocked for this site. Click the site-settings icon beside the URL bar, set Microphone to Allow, and reload."
          : "Microphone access was blocked by the browser or OS. Allow microphone access in your browser site settings (and Windows Privacy → Microphone), then try again.");
      } else if (reason instanceof DOMException && reason.name === "NotFoundError") {
        setError("No microphone was detected on this device. Connect a microphone and try again.");
      } else {
        setError("Arc couldn’t open the microphone. Check your audio device and try again.");
      }
    }
  }

  return { active: phase !== "off", phase, error, start, stop };
}

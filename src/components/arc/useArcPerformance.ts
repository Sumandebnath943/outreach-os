import { useEffect, useRef, useState } from "react";

type Reaction = { expression: "greeting" | "talking"; id?: string };
type VoiceState = { id: string; phase: "loading" | "ready" | "speaking" };
type Playback = { id: string; stop: () => void; resume?: () => void; complete?: () => void };

export function useArcPerformance() {
  const [reaction, setReaction] = useState<Reaction | null>(null);
  const [voiceState, setVoiceState] = useState<VoiceState | null>(null);
  const [speechAvailable, setSpeechAvailable] = useState(false);
  const [speechStatus, setSpeechStatus] = useState("");
  const reactionTimer = useRef<number | undefined>(undefined);
  const playback = useRef<Playback | null>(null);

  useEffect(() => {
    setSpeechAvailable("speechSynthesis" in window && "SpeechSynthesisUtterance" in window);
    window.speechSynthesis?.getVoices();
    return () => {
      window.clearTimeout(reactionTimer.current);
      const current = playback.current;
      playback.current = null;
      current?.stop();
      current?.complete?.();
    };
  }, []);

  function react(next: Reaction, duration: number) {
    window.clearTimeout(reactionTimer.current);
    setReaction(next);
    reactionTimer.current = window.setTimeout(() => setReaction(null), duration);
  }

  function showReply(id: string, text: string) {
    react({ expression: "talking", id }, Math.min(4700, Math.max(1100, text.trim().split(/\s+/).length * 105)));
  }

  function stop(complete = true) {
    const current = playback.current;
    playback.current = null;
    current?.stop();
    if (complete) current?.complete?.();
    setVoiceState(null);
  }

  function speakLocally(id: string, text: string, calm: boolean, fallback = false, complete?: () => void) {
    const engine = window.speechSynthesis;
    const local = engine?.getVoices().filter(voice => voice.localService) ?? [];
    const voice = local.find(item => item.lang.toLowerCase() === "en-in")
      ?? local.find(item => item.default && item.lang.toLowerCase().startsWith("en"))
      ?? local.find(item => item.lang.toLowerCase().startsWith("en"))
      ?? local.find(item => item.default) ?? local[0];
    if (!voice || !engine || !("SpeechSynthesisUtterance" in window)) {
      setSpeechStatus(fallback ? "Puck couldn’t play this reply, and there’s no on-device voice available." : "Your browser has no on-device voice available. You can still read Arc’s replies here.");
      complete?.();
      return;
    }
    const next = new SpeechSynthesisUtterance(text);
    next.voice = voice;
    next.lang = voice.lang;
    next.rate = calm ? 1 : 1.12;
    next.pitch = calm ? 1.05 : 1.18;
    const current = { id, stop: () => engine.cancel(), complete };
    playback.current = current;
    setVoiceState({ id, phase: "loading" });
    if (fallback) setSpeechStatus("Puck couldn’t play this reply. Using an on-device voice.");
    const finish = (error: boolean) => {
      if (playback.current !== current) return;
      playback.current = null;
      setVoiceState(null);
      complete?.();
      if (error) setSpeechStatus("The browser couldn’t play this reply. You can still read it here.");
    };
    next.onstart = () => { if (playback.current === current) setVoiceState({ id, phase: "speaking" }); };
    next.onend = () => finish(false);
    next.onerror = () => finish(true);
    try { engine.speak(next); } catch { finish(true); }
  }

  async function speakWithPuck(id: string, text: string, calm: boolean, complete?: () => void) {
    const controller = new AbortController();
    let audio: HTMLAudioElement | undefined;
    let url: string | undefined;
    const current: Playback = { id, complete, stop: () => {
      controller.abort();
      audio?.pause();
      if (url) URL.revokeObjectURL(url);
    } };
    playback.current = current;
    setVoiceState({ id, phase: "loading" });
    const fallback = () => {
      if (playback.current !== current) return;
      stop(false);
      speakLocally(id, text, calm, true, complete);
    };
    try {
      const response = await fetch("/api/arc", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ speech: true, id }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("Puck audio unavailable");
      const blob = await response.blob();
      if (playback.current !== current) return;
      url = URL.createObjectURL(blob);
      const player = new Audio(url);
      audio = player;
      player.onplaying = () => { if (playback.current === current) setVoiceState({ id, phase: "speaking" }); };
      player.onwaiting = () => { if (playback.current === current) setVoiceState({ id, phase: "loading" }); };
      player.onended = () => { if (playback.current === current) stop(); };
      player.onerror = fallback;
      current.resume = () => {
        void player.play().catch((error: unknown) => {
          if (playback.current !== current) return;
          if (error instanceof DOMException && error.name === "NotAllowedError") {
            setVoiceState({ id, phase: "ready" });
          } else fallback();
        });
      };
      current.resume();
    } catch { fallback(); }
  }

  function speak(id: string, text: string, puck: boolean, calm: boolean) {
    const current = playback.current;
    if (current?.id === id && voiceState?.phase === "ready") {
      current.resume?.();
      return;
    }
    stop();
    setSpeechStatus("");
    if (current?.id === id) return;
    if (puck) void speakWithPuck(id, text, calm);
    else speakLocally(id, text, calm);
  }

  function playVoiceReply(id: string, text: string, puck: boolean, calm: boolean) {
    stop();
    setSpeechStatus("");
    return new Promise<void>(complete => {
      if (puck) void speakWithPuck(id, text, calm, complete);
      else speakLocally(id, text, calm, false, complete);
    });
  }

  const speaking = voiceState?.phase === "speaking" ? voiceState.id : null;
  return { reaction, speaking, voiceState, speechAvailable, speechStatus, speak, showReply, playVoiceReply, stopVoiceReply: stop,
    greet: () => react({ expression: "greeting" }, 980) };
}

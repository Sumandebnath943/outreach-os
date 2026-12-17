"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ARC_FILE_LIMIT, ARC_IMAGE_TYPES, ARC_MESSAGE_LIMIT, ARC_PUCK_TEXT_LIMIT, type ArcSendMode, type ArcSession, type ArcTurn } from "@/lib/arc";
import { ArcMascot, type ArcExpression } from "./ArcMascot";
import { useArcPerformance } from "./useArcPerformance";
import { useArcVoiceChat } from "./useArcVoiceChat";

type ChatState = {
  turns: ArcTurn[];
  sessions: ArcSession[];
  activeSessionId: string | null;
  resume: string | null;
  mode: "draft" | "pilot" | "live";
  sendMode: ArcSendMode;
  puckVoice: boolean;
};
type RequestData = { id: string; message: string; sessionId?: string | null; choice?: { id: string; index: number }; path?: string; name?: string };

const PRIMARY_CHOICE_RE = /^(?:send\b|apply\b|retry\b|switch to\b)/i;

async function api<T>(body?: object, query = ""): Promise<T> {
  const url = query ? `/api/arc?${query}` : "/api/arc";
  const response = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Arc could not complete the request.");
  return result as T;
}

export function ArcChat() {
  const [state, setState] = useState<ChatState | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [showChats, setShowChats] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [outgoing, setOutgoing] = useState("");
  const [resolving, setResolving] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const request = useRef<RequestData | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const locked = useRef(false);
  const turnCount = state?.turns.length ?? 0;
  const performance = useArcPerformance();

  async function load(sessionParam?: string | null) {
    const query = sessionParam === "new"
      ? "session=new"
      : sessionParam
        ? `session=${encodeURIComponent(sessionParam)}`
        : "";
    const snapshot = await api<ChatState>(undefined, query);
    activeSessionRef.current = snapshot.activeSessionId;
    setState(snapshot);
    return snapshot;
  }

  const voice = useArcVoiceChat({
    stopPlayback: performance.stopVoiceReply,
    getSessionId: () => activeSessionRef.current,
    async onTurn(turn) {
      if (turn.sessionId) activeSessionRef.current = turn.sessionId;
      setState(current => current && ({
        ...current,
        activeSessionId: turn.sessionId ?? current.activeSessionId,
        turns: [...current.turns.filter(item => item.id !== turn.id), turn],
      }));
      if (!turn.reply) return;
      const { reply } = turn;
      performance.showReply(turn.id, reply.text);
      await performance.playVoiceReply(turn.id, reply.text, Boolean(state?.puckVoice && reply.conversation && reply.text.length <= ARC_PUCK_TEXT_LIMIT),
        reply.voiceMood === "calm" || !reply.conversation);
      void load(turn.sessionId ?? activeSessionRef.current).catch(() => undefined);
    },
  });

  useEffect(() => {
    void load().catch(e => setError(e.message)).finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    if (turnCount || outgoing) end.current?.scrollIntoView({ block: "end" });
  }, [turnCount, outgoing]);

  function chooseFile(selected?: File) {
    if (!selected) return;
    if (![...ARC_IMAGE_TYPES, "application/pdf"].includes(selected.type) || selected.size > ARC_FILE_LIMIT) {
      setError("Choose a PNG, JPEG or PDF up to 8 MB.");
      return;
    }
    setFile(selected);
    setError("");
    request.current = null;
  }

  function startNewChat() {
    if (busy || voice.active) return;
    performance.stopVoiceReply();
    activeSessionRef.current = null;
    request.current = null;
    setError("");
    setMessage("");
    setFile(null);
    setConfirmDeleteId(null);
    setShowChats(false);
    if (picker.current) picker.current.value = "";
    setState(current => current && ({ ...current, activeSessionId: null, turns: [] }));
    composer.current?.focus();
  }

  async function selectChat(sessionId: string) {
    if (busy || voice.active) return;
    setBusy(true);
    setError("");
    setConfirmDeleteId(null);
    try {
      await load(sessionId);
      setShowChats(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load that chat.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteChat(sessionId: string) {
    if (busy || voice.active) return;
    setBusy(true);
    setError("");
    setConfirmDeleteId(null);
    try {
      await api<{ deleted: string }>({ deleteSession: sessionId });
      const deletedActive = state?.activeSessionId === sessionId;
      await load(deletedActive ? "new" : state?.activeSessionId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete that chat.");
    } finally {
      setBusy(false);
    }
  }

  async function toggleSendMode(nextMode: ArcSendMode) {
    if (!state || modeBusy || state.sendMode === nextMode) return;
    setModeBusy(true);
    setError("");
    try {
      const updated = await api<{ sendMode: ArcSendMode }>({ setSendMode: nextMode });
      setState(current => current && ({ ...current, sendMode: updated.sendMode }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not change Arc send mode.");
    } finally {
      setModeBusy(false);
    }
  }

  async function submit(text: string, selected?: { id: string; index: number; label?: string }, selectedFile = file) {
    if (locked.current || voice.active || (!text.trim() && !selected && !selectedFile)) return;
    locked.current = true;
    setBusy(true);
    setError("");
    setConfirmDeleteId(null);
    setOutgoing(selected?.label || text || (selectedFile ? `Attached ${selectedFile.name}` : "Selected an option"));
    setResolving(selected?.id ?? null);
    const previous = request.current;
    const choicePayload = selected ? { id: selected.id, index: selected.index } : undefined;
    const currentSessionId = activeSessionRef.current;
    const payload = previous && previous.message === text && previous.sessionId === currentSessionId
      && previous.choice?.id === choicePayload?.id && previous.choice?.index === choicePayload?.index
      ? previous : { id: crypto.randomUUID(), message: text, sessionId: currentSessionId, choice: choicePayload };
    try {
      if (selectedFile && !choicePayload && !payload.path) {
        const target = await api<{ path: string; url: string }>({ upload: true, type: selectedFile.type, size: selectedFile.size });
        const upload = new FormData();
        upload.append("cacheControl", "0");
        upload.append("", selectedFile);
        const uploaded = await fetch(target.url, { method: "PUT", body: upload, headers: { "x-upsert": "false" } });
        if (!uploaded.ok) throw new Error("Arc could not upload the file. Try attaching it again.");
        payload.path = target.path;
        payload.name = selectedFile.name;
      }
      request.current = payload;
      const turn = await api<ArcTurn>(payload);
      const nextSession = turn.sessionId ?? currentSessionId;
      activeSessionRef.current = nextSession;
      if (turn.reply) {
        setState(current => current && ({
          ...current,
          activeSessionId: nextSession,
          turns: [...current.turns.filter(item => item.id !== turn.id), turn],
        }));
        performance.showReply(turn.id, turn.reply.text);
      } else {
        setError("This request is already processing. Refresh history to check its result.");
      }
      setMessage("");
      setFile(null);
      if (picker.current) picker.current.value = "";
      request.current = null;
      await load(nextSession ?? undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Arc could not complete the request.");
    } finally {
      setOutgoing("");
      setBusy(false);
      setResolving(null);
      locked.current = false;
    }
  }

  function send(event: FormEvent) {
    event.preventDefault();
    void submit(message);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (!busy && state && (message.trim() || file)) void submit(message);
    }
  }

  async function copyDraft(turnId: string, draft: NonNullable<NonNullable<ArcTurn["reply"]>["draft"]>) {
    try {
      await navigator.clipboard.writeText(`To: ${draft.to}\nSubject: ${draft.subject}\n\n${draft.body}`);
      setCopiedId(turnId);
      window.setTimeout(() => setCopiedId(current => current === turnId ? null : current), 1800);
    } catch { /* Clipboard unavailable */ }
  }

  const prompts = ["Pipeline snapshot", "Today’s activity", "Which leads replied positively?", "Arc email history", "Tell me a tiny joke"];
  const expression: ArcExpression = performance.speaking || performance.reaction?.expression === "talking" ? "talking"
    : busy || voice.phase === "processing" ? "thinking" : performance.reaction?.expression ?? "idle";
  const hasConversation = Boolean(turnCount || outgoing);
  const voiceStatus = {
    off: "", starting: "Opening microphone…", listening: "Listening. Speak when you’re ready.", recording: "Listening to you…",
    processing: "Arc is thinking…", replying: "Arc is replying…",
  }[voice.phase];
  const currentDeletableId = state?.activeSessionId || (turnCount > 0 ? "legacy" : null);
  const envBadgeTitle = state?.mode === "pilot"
    ? "Pilot mode: ARC_TEST_RECIPIENT is set in environment variables, so Arc only sends to your test inbox. Remove ARC_TEST_RECIPIENT and set ARC_LIVE_SEND=true in Vercel Production to enable live sending."
    : state?.mode === "draft"
      ? "Draft mode: ARC_LIVE_SEND is off in environment variables."
      : "Live sending is enabled (ARC_LIVE_SEND=true).";

  return (
    <section aria-label="Arc chat" className="mx-auto flex min-h-[calc(100dvh-5rem)] w-full max-w-4xl flex-col px-4 py-5 sm:px-7 lg:min-h-[calc(100dvh-3.125rem)]">
      <header className="flex flex-wrap items-center gap-2 border-b border-line pb-4">
        <button type="button" aria-label="Wave to Arc" title="Wave to Arc" onClick={performance.greet} className="shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c7a4fa]">
          <ArcMascot size={58} animated={hasConversation || voice.active} expression={hasConversation || voice.active ? expression : "idle"} />
        </button>
        <div className="mr-auto">
          <h1 className="text-xl font-semibold text-fg">Arc</h1>
          <p className="text-sm text-muted">{performance.speaking ? "Reading aloud" : busy ? "Thinking…" : "Your OutreachOS assistant"}</p>
        </div>
        {state && <button
          type="button"
          disabled={busy || voice.active}
          onClick={startNewChat}
          className="rounded-md border border-line bg-bg px-2.5 py-1.5 text-xs font-medium text-fg hover:bg-raised disabled:opacity-50"
        >+ New chat</button>}
        {state && state.sessions.length > 0 && <button
          type="button"
          disabled={busy || voice.active}
          onClick={() => { setShowChats(open => !open); setConfirmDeleteId(null); }}
          className={`rounded-md border px-2.5 py-1.5 text-xs transition-colors disabled:opacity-50 ${showChats ? "border-line-strong bg-raised text-fg" : "border-line text-muted hover:bg-raised hover:text-fg"}`}
        >Chats ({state.sessions.length})</button>}
        {state && currentDeletableId && (confirmDeleteId === currentDeletableId ? (
          <div className="inline-flex items-center gap-1 rounded-md border border-danger/40 bg-danger/10 px-2 py-1 text-xs">
            <button type="button" disabled={busy} onClick={() => void deleteChat(currentDeletableId)} className="font-semibold text-danger hover:underline">Confirm delete</button>
            <span className="text-muted">·</span>
            <button type="button" disabled={busy} onClick={() => setConfirmDeleteId(null)} className="text-muted hover:text-fg">Cancel</button>
          </div>
        ) : (
          <button
            type="button"
            disabled={busy || voice.active}
            onClick={() => setConfirmDeleteId(currentDeletableId)}
            className="rounded-md px-2 py-1.5 text-xs text-muted hover:bg-raised hover:text-danger disabled:opacity-50"
          >Delete chat</button>
        ))}
        {state && <div role="group" aria-label="Arc send mode" className="inline-flex items-center rounded-lg border border-line bg-bg p-0.5 text-xs">
          <button
            type="button"
            disabled={modeBusy || busy}
            title="Direct Send/Apply requests send immediately when clear; Drafts show a 1-click Send button"
            onClick={() => void toggleSendMode("auto")}
            className={`rounded-md px-2.5 py-1 transition-colors disabled:opacity-50 ${state.sendMode === "auto" ? "bg-[#e0cdfa] font-semibold text-[#261b38]" : "text-muted hover:text-fg"}`}
          >Auto send</button>
          <button
            type="button"
            disabled={modeBusy || busy}
            title="Every email pauses with a preview and a 1-click Send now button before Gmail sends"
            onClick={() => void toggleSendMode("approval")}
            className={`rounded-md px-2.5 py-1 transition-colors disabled:opacity-50 ${state.sendMode === "approval" ? "bg-[#e0cdfa] font-semibold text-[#261b38]" : "text-muted hover:text-fg"}`}
          >Approval gate</button>
        </div>}
        {state && <span title={envBadgeTitle} className="rounded-full border border-line px-3 py-1 text-xs text-muted">{state.mode === "draft" ? "Draft mode" : state.mode === "pilot" ? "Test inbox only" : "Sending enabled"}</span>}
        {state?.puckVoice && <button type="button" className="rounded-md border border-line px-3 py-1.5 text-xs text-fg hover:bg-raised disabled:opacity-50" disabled={busy}
          onClick={() => { if (voice.active) voice.stop(); else void voice.start(); }}>{voice.active ? "Back to text" : "Start voice chat"}</button>}
        <button type="button" className="rounded-md px-2 py-1 text-xs text-muted hover:bg-raised hover:text-fg" disabled={busy || voice.active} onClick={() => void load(state?.activeSessionId ?? "new").then(() => setError("")).catch(e => setError(e.message))}>Refresh</button>
      </header>
      {showChats && state && <div className="mt-3 rounded-2xl border border-line bg-card p-3">
        <div className="mb-2 flex items-center justify-between text-xs text-muted">
          <span>Recent chats (deleting a chat keeps your Arc email history intact)</span>
          <button type="button" onClick={() => setShowChats(false)} className="hover:text-fg">Close</button>
        </div>
        <div className="flex max-h-56 flex-col gap-1 overflow-y-auto">
          {state.sessions.map(session => {
            const active = state.activeSessionId === session.id;
            return (
              <div key={session.id} className={`flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs ${active ? "bg-raised text-fg" : "text-muted hover:bg-raised/60 hover:text-fg"}`}>
                <button type="button" disabled={busy} onClick={() => void selectChat(session.id)} className="min-w-0 flex-1 truncate text-left font-medium">
                  {session.title}
                </button>
                <span className="shrink-0 text-[11px] text-muted">{new Date(session.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>
                {confirmDeleteId === session.id ? (
                  <span className="inline-flex shrink-0 items-center gap-1">
                    <button type="button" disabled={busy} onClick={() => void deleteChat(session.id)} className="font-semibold text-danger hover:underline">Delete</button>
                    <button type="button" disabled={busy} onClick={() => setConfirmDeleteId(null)} className="text-muted hover:text-fg">Cancel</button>
                  </span>
                ) : (
                  <button type="button" disabled={busy} onClick={() => setConfirmDeleteId(session.id)} className="shrink-0 rounded px-1.5 py-0.5 text-muted hover:text-danger">Delete</button>
                )}
              </div>
            );
          })}
        </div>
      </div>}
      <div className="flex flex-1 flex-col gap-5 py-3" aria-live="polite">
        {loading && <p className="text-sm text-muted">Loading conversation…</p>}
        {state && !hasConversation && !loading && !voice.active && <div className="my-auto flex flex-col items-center rounded-3xl border border-line bg-card px-4 py-4 text-center sm:px-5">
          <button type="button" aria-label="Say hi to Arc" title="Say hi to Arc" onClick={performance.greet} className="rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c7a4fa]">
            <ArcMascot size="clamp(96px, 16dvh, 148px)" animated expression={expression} />
          </button>
          <h2 className="mt-1 text-2xl font-semibold text-fg">Hey, I’m Arc.</h2>
          <p className="mt-2 max-w-xl text-sm text-muted">Want to check your outreach, tackle a hiring post, or think something through together?</p>
          <div className="mt-4 flex flex-wrap justify-center gap-1.5">
            {prompts.map(prompt => <button key={prompt} type="button" disabled={busy} onClick={() => void submit(prompt, undefined, null)} className="rounded-xl border border-line bg-bg px-2.5 py-2 text-sm text-fg hover:border-line-strong hover:bg-raised">{prompt}</button>)}
          </div>
        </div>}
        {state?.turns.map(turn => {
          const reply = turn.reply;
          const puck = Boolean(state.puckVoice && reply?.conversation && !reply.draft && reply.text.length <= ARC_PUCK_TEXT_LIMIT);
          const playback = performance.voiceState?.id === turn.id ? performance.voiceState.phase : null;
          const voiceLabel = playback === "ready" ? "Play audio" : playback === "loading" ? "Cancel audio"
            : playback === "speaking" ? "Stop reading" : puck ? "Read aloud with Puck" : "Read aloud";
          return (
            <div key={turn.id} className="space-y-3">
              <p className="ml-auto w-fit max-w-[88%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-2xl bg-raised px-4 py-3 text-sm text-fg">{turn.message}</p>
              <div className="flex items-start gap-2.5">
                <ArcMascot size={38} expression={performance.speaking === turn.id || performance.reaction?.id === turn.id ? "talking" : "idle"} />
                <div className="min-w-0 max-w-[88%] rounded-2xl border border-line bg-card px-4 py-3 text-sm text-fg">
                  <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{reply?.text || "This request is processing. Refresh history to check its result."}</p>
                  {reply?.draft && <div className="mt-3 rounded-lg border border-line bg-bg p-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs text-muted">To {reply.draft.to}</div>
                        <div className="mt-0.5 font-medium">{reply.draft.subject}</div>
                        {reply.draft.attachment && <div className="mt-0.5 text-xs text-muted">Attachment · {reply.draft.attachment}</div>}
                      </div>
                      <button type="button" onClick={() => void copyDraft(turn.id, reply.draft!)} className="shrink-0 rounded-md border border-line px-2 py-1 text-xs text-muted hover:bg-raised hover:text-fg">
                        {copiedId === turn.id ? "Copied" : "Copy"}
                      </button>
                    </div>
                    <div className="mt-3 border-t border-line pt-3">{reply.draft.body}</div>
                  </div>}
                  <div className="flex flex-wrap gap-x-3 gap-y-1">
                    {reply?.links?.map(link => <a key={link.href} href={link.href} className="mt-2 text-xs text-fg underline underline-offset-4">{link.label}</a>)}
                    {reply && (puck || performance.speechAvailable) && <button type="button" disabled={voice.active && !playback} className="mt-2 text-xs text-muted hover:text-fg disabled:opacity-40" onClick={() => {
                      const text = reply.draft ? `${reply.text}. Subject: ${reply.draft.subject}. ${reply.draft.body}` : reply.text;
                      performance.speak(turn.id, text, puck, reply.voiceMood === "calm" || !reply.conversation);
                    }}>{voiceLabel}</button>}
                  </div>
                  {reply?.choices && <div className="mt-3 flex flex-wrap gap-2">
                    {reply.choices.map((choice, index) => {
                      const primary = PRIMARY_CHOICE_RE.test(choice);
                      return (
                        <button
                          key={index}
                          type="button"
                          disabled={busy || voice.active}
                          onClick={() => void submit("", { id: turn.id, index, label: choice }, null)}
                          className={primary
                            ? "rounded-lg bg-[#e0cdfa] px-3.5 py-1.5 text-xs font-semibold text-[#261b38] hover:bg-[#eadcff] disabled:opacity-60"
                            : "rounded-lg border border-line bg-raised px-3 py-1.5 text-xs text-fg hover:border-line-strong disabled:opacity-60"}
                        >
                          {resolving === turn.id ? "Working…" : choice}
                        </button>
                      );
                    })}
                  </div>}
                </div>
              </div>
            </div>
          );
        })}
        {outgoing && <div className="space-y-3"><p className="ml-auto w-fit max-w-[88%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-2xl bg-raised px-4 py-3 text-sm text-fg">{outgoing}</p><div className="flex items-center gap-2"><ArcMascot size={38} expression="thinking" /><p className="text-sm text-muted" role="status">Arc is thinking…</p></div></div>}
        {hasConversation && <div ref={end} className="scroll-mb-52" />}
      </div>
      <form onSubmit={send} className={`shrink-0 space-y-2 bg-bg pb-3 pt-2${hasConversation || voice.active ? " sticky bottom-0" : ""}`}>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        {voice.error && <p role="status" className="text-sm text-danger">{voice.error}</p>}
        {performance.speechStatus && <p role="status" className="text-sm text-muted">{performance.speechStatus}</p>}
        {voice.active ? <div className="space-y-1.5 rounded-2xl border border-line bg-card px-4 py-3">
          <p role="status" className="text-sm font-medium text-fg">{voiceStatus}</p>
          <p className="text-xs text-muted">Gemini transcribes each clip after you pause. Arc listens again after replying. Switch to text to approve any email.</p>
        </div> : <div className="rounded-2xl border border-line bg-card p-3 focus-within:border-line-strong">
          {file && <div className="mb-2 flex items-center gap-2 text-xs text-muted"><span className="min-w-0 truncate">{file.name}</span><button type="button" disabled={busy} className="underline" onClick={() => { setFile(null); request.current = null; if (picker.current) picker.current.value = ""; }}>Remove</button></div>}
          <textarea ref={composer} aria-label="Message Arc" rows={3} maxLength={ARC_MESSAGE_LIMIT} disabled={busy || !state} value={message} placeholder="Message Arc… (Enter to send, Shift+Enter for a new line)"
            onChange={event => { setMessage(event.target.value); request.current = null; }}
            onKeyDown={handleKeyDown}
            onPaste={event => { const image = Array.from(event.clipboardData.files).find(item => ARC_IMAGE_TYPES.includes(item.type)); if (image) { event.preventDefault(); chooseFile(image); } }}
            className="block w-full resize-y bg-transparent px-1 py-1 text-sm text-fg outline-none placeholder:text-muted" />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input ref={picker} type="file" accept="image/png,image/jpeg,application/pdf" hidden onChange={event => chooseFile(event.target.files?.[0])} />
            <button type="button" disabled={busy || !state} className="rounded-md px-2 py-1.5 text-xs text-muted hover:bg-raised hover:text-fg" onClick={() => picker.current?.click()}>Attach file</button>
            {file?.type === "application/pdf" && <button type="button" disabled={busy} onClick={() => void submit("Save default résumé")} className="rounded-md px-2 py-1.5 text-xs text-muted hover:bg-raised hover:text-fg">Save as default résumé</button>}
            <button type="submit" disabled={busy || !state || (!message.trim() && !file)} className="ml-auto rounded-xl bg-[#e0cdfa] px-4 py-2 text-sm font-semibold text-[#261b38] hover:bg-[#eadcff] disabled:opacity-50">{busy ? "Working…" : "Send message"}</button>
          </div>
        </div>}
        {state?.resume && <p className="px-2 text-xs text-muted">Default résumé · {state.resume}</p>}
      </form>
    </section>
  );
}

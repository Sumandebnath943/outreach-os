"use client";

import { Fragment, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowUp, Brain, Check, Copy, FileText, Mic, MicOff, MoreHorizontal, PanelLeft, Paperclip, Pencil, Plus, Trash2, X } from "lucide-react";
import {
  ARC_FILE_LIMIT,
  ARC_IMAGE_TYPES,
  ARC_MESSAGE_LIMIT,
  ARC_PUCK_TEXT_LIMIT,
  type ArcDraft,
  type ArcMemoryCategory,
  type ArcMemoryItem,
  type ArcSendMode,
  type ArcSession,
  type ArcTurn,
} from "@/lib/arc";
import { ArcMascot, type ArcExpression } from "./ArcMascot";
import { useArcPerformance } from "./useArcPerformance";
import { useArcVoiceChat } from "./useArcVoiceChat";

type ChatState = {
  turns: ArcTurn[];
  sessions: ArcSession[];
  activeSessionId: string | null;
  memories: ArcMemoryItem[];
  resume: string | null;
  mode: "draft" | "pilot" | "live";
  sendMode: ArcSendMode;
  puckVoice: boolean;
};
type RequestData = { id: string; message: string; sessionId?: string | null; choice?: { id: string; index: number }; path?: string; name?: string };
type DraftEditState = { turnId: string; to: string; subject: string; body: string };

const PRIMARY_CHOICE_RE = /^(?:send\b|apply\b|retry\b|switch to\b)/i;
const MEMORY_CATEGORIES: { value: ArcMemoryCategory; label: string }[] = [
  { value: "note", label: "Note" },
  { value: "positioning", label: "Positioning" },
  { value: "experience", label: "Experience" },
  { value: "projects", label: "Projects" },
  { value: "guardrails", label: "Guardrail" },
  { value: "identity", label: "Identity" },
];

async function api<T>(body?: object, query = ""): Promise<T> {
  const url = query ? `/api/arc?${query}` : "/api/arc";
  const response = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Arc could not complete the request.");
  return result as T;
}

function renderRichLine(line: string) {
  const nodes: React.ReactNode[] = [];
  const re = /\[([^\]]{1,120})\]\((https?:\/\/[^\s)]+)\)/gi;
  let last = 0;
  let key = 0;
  for (const match of line.matchAll(re)) {
    const idx = match.index ?? 0;
    if (idx > last) nodes.push(<Fragment key={key++}>{line.slice(last, idx)}</Fragment>);
    nodes.push(
      <a
        key={key++}
        href={match[2]}
        target="_blank"
        rel="noreferrer"
        title={match[2]}
        className="font-medium text-[#c7a4fa] underline underline-offset-2 hover:text-[#e0cdfa]"
      >
        {match[1]}
      </a>,
    );
    last = idx + match[0].length;
  }
  if (last < line.length) nodes.push(<Fragment key={key++}>{line.slice(last)}</Fragment>);
  return nodes;
}

function splitDraftBodyAndSignature(draft: ArcDraft): { bodyText: string; sigLines: string[] } {
  const source = (draft.richBody || draft.body).replace(/\r\n/g, "\n").trim();
  const paragraphs = source.split(/\n{2,}/);
  if (paragraphs.length > 1) {
    const last = paragraphs[paragraphs.length - 1];
    // Full signature is multi-line; short sign-off is 1 line (sender name). Strip for editing so server re-attaches cleanly.
    const bodyText = paragraphs.slice(0, -1).join("\n\n");
    const sigLines = draft.fullSignature ? last.split("\n").filter(Boolean) : [];
    return { bodyText, sigLines };
  }
  return { bodyText: source, sigLines: [] };
}

function DraftBodyPreview({ draft }: { draft: ArcDraft }) {
  const source = (draft.richBody || draft.body).replace(/\r\n/g, "\n").trim();
  const paragraphs = source.split(/\n{2,}/);
  const sigBlock = draft.fullSignature && paragraphs.length > 1 ? paragraphs.pop()! : null;
  const sigLines = sigBlock ? sigBlock.split("\n").filter(Boolean) : [];

  return (
    <div className="mt-3 border-t border-line/70 pt-3 text-sm leading-relaxed text-fg">
      <div className="space-y-2.5">
        {paragraphs.map((para, i) => (
          <p key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
            {para.split("\n").map((line, j) => (
              <Fragment key={j}>
                {j > 0 && <br />}
                {renderRichLine(line)}
              </Fragment>
            ))}
          </p>
        ))}
      </div>
      {sigLines.length > 0 && (
        <div className="mt-4 border-l-[3px] border-[#c7a4fa]/70 pl-3.5 text-xs">
          <div className="text-sm font-semibold text-fg">{sigLines[0]}</div>
          {sigLines[1] && <div className="mt-0.5 font-medium text-fg/85">{sigLines[1]}</div>}
          {sigLines[2] && <div className="mt-0.5 text-muted">{sigLines[2]}</div>}
          {sigLines.slice(3).map((line, idx) => (
            <div key={idx} className="mt-1 text-muted">{renderRichLine(line)}</div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ArcChat() {
  const [state, setState] = useState<ChatState | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [modeBusy, setModeBusy] = useState(false);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [editBusy, setEditBusy] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showBrain, setShowBrain] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [editingDraft, setEditingDraft] = useState<DraftEditState | null>(null);
  const [memCategory, setMemCategory] = useState<ArcMemoryCategory>("note");
  const [memTitle, setMemTitle] = useState("");
  const [memContent, setMemContent] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [outgoing, setOutgoing] = useState("");
  const [resolving, setResolving] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const request = useRef<RequestData | null>(null);
  const activeSessionRef = useRef<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const resumePicker = useRef<HTMLInputElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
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
    if (scrollArea.current && (turnCount || outgoing)) {
      scrollArea.current.scrollTop = scrollArea.current.scrollHeight;
    }
  }, [turnCount, outgoing]);

  useEffect(() => {
    const el = composer.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [message]);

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

  async function uploadDefaultResume(selected?: File) {
    if (!selected || resumeBusy) return;
    if (selected.type !== "application/pdf" || selected.size > ARC_FILE_LIMIT) {
      setError("Choose a PDF résumé up to 8 MB.");
      return;
    }
    setResumeBusy(true);
    setError("");
    setNotice("");
    setShowMenu(false);
    try {
      const target = await api<{ path: string; url: string }>({ upload: true, type: selected.type, size: selected.size });
      const upload = new FormData();
      upload.append("cacheControl", "0");
      upload.append("", selected);
      const uploaded = await fetch(target.url, { method: "PUT", body: upload, headers: { "x-upsert": "false" } });
      if (!uploaded.ok) throw new Error("Could not upload the résumé PDF.");
      const saved = await api<{ resume: string }>({ saveDefaultResume: { path: target.path, name: selected.name } });
      setState(current => current && ({ ...current, resume: saved.resume }));
      setNotice(`Default résumé updated: ${saved.resume}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save default résumé.");
    } finally {
      setResumeBusy(false);
      if (resumePicker.current) resumePicker.current.value = "";
    }
  }

  async function saveNewMemory(event: FormEvent) {
    event.preventDefault();
    if (!memContent.trim() || memoryBusy) return;
    setMemoryBusy(true);
    setError("");
    try {
      const { memory } = await api<{ memory: ArcMemoryItem }>({
        addMemory: { category: memCategory, title: memTitle.trim() || memContent.trim().slice(0, 60), content: memContent.trim() },
      });
      setState(current => current && ({ ...current, memories: [memory, ...current.memories] }));
      setMemTitle("");
      setMemContent("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save memory.");
    } finally {
      setMemoryBusy(false);
    }
  }

  async function removeMemory(memoryId: string) {
    if (memoryBusy) return;
    setMemoryBusy(true);
    setError("");
    try {
      await api<{ deleted: string }>({ deleteMemory: memoryId });
      setState(current => current && ({ ...current, memories: current.memories.filter(m => m.id !== memoryId) }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete memory.");
    } finally {
      setMemoryBusy(false);
    }
  }

  function startEditDraft(turnId: string, draft: ArcDraft) {
    const { bodyText } = splitDraftBodyAndSignature(draft);
    setEditingDraft({ turnId, to: draft.to, subject: draft.subject, body: bodyText });
    setError("");
  }

  async function submitEditedDraft(sendNow: boolean) {
    if (!editingDraft || editBusy) return;
    setEditBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api<{ draft?: ArcDraft; turn?: ArcTurn }>({
        editDraft: {
          turnId: editingDraft.turnId,
          to: editingDraft.to,
          subject: editingDraft.subject,
          body: editingDraft.body,
          sendNow,
          id: sendNow ? crypto.randomUUID() : undefined,
          sessionId: activeSessionRef.current,
        },
      });
      if (result.draft) {
        setState(current => current && ({
          ...current,
          turns: current.turns.map(t => t.id === editingDraft.turnId && t.reply ? { ...t, reply: { ...t.reply, draft: result.draft } } : t),
        }));
        setNotice("Draft updated.");
      }
      setEditingDraft(null);
      if (sendNow) await load(activeSessionRef.current ?? undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save draft edits.");
    } finally {
      setEditBusy(false);
    }
  }

  function startNewChat() {
    if (busy || voice.active) return;
    performance.stopVoiceReply();
    activeSessionRef.current = null;
    request.current = null;
    setError("");
    setNotice("");
    setMessage("");
    setFile(null);
    setEditingDraft(null);
    setConfirmDeleteId(null);
    setShowMenu(false);
    if (picker.current) picker.current.value = "";
    setState(current => current && ({ ...current, activeSessionId: null, turns: [] }));
    composer.current?.focus();
  }

  async function selectChat(sessionId: string) {
    if (busy || voice.active) return;
    setBusy(true);
    setError("");
    setEditingDraft(null);
    setConfirmDeleteId(null);
    try {
      await load(sessionId);
      setSidebarOpen(false);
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
    setEditingDraft(null);
    setConfirmDeleteId(null);
    setShowMenu(false);
    try {
      await api<{ deleted: string }>({ deleteSession: sessionId });
      const deletedActive = state?.activeSessionId === sessionId || sessionId === "legacy";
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
    setNotice("");
    setEditingDraft(null);
    setConfirmDeleteId(null);
    setShowMenu(false);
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
        setError("This request is already processing. Refresh to check its result.");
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

  async function copyDraft(turnId: string, draft: ArcDraft) {
    try {
      await navigator.clipboard.writeText(`To: ${draft.to}\nSubject: ${draft.subject}\n\n${draft.body}`);
      setCopiedId(turnId);
      window.setTimeout(() => setCopiedId(current => current === turnId ? null : current), 1800);
    } catch { /* Clipboard unavailable */ }
  }

  const prompts = ["Pipeline snapshot", "Today’s activity", "Which leads replied positively?", "Arc email history"];
  const expression: ArcExpression = performance.speaking || performance.reaction?.expression === "talking" ? "talking"
    : busy || voice.phase === "processing" ? "thinking" : performance.reaction?.expression ?? "idle";
  const hasConversation = Boolean(turnCount || outgoing);
  const voiceStatus = {
    off: "", starting: "Opening microphone…", listening: "Listening. Speak when you’re ready.", recording: "Listening to you…",
    processing: "Arc is thinking…", replying: "Arc is replying…",
  }[voice.phase];
  const currentDeletableId = state?.activeSessionId || (turnCount > 0 ? "legacy" : null);
  const envBadgeLabel = state?.mode === "draft" ? "Draft mode" : state?.mode === "pilot" ? "Test inbox" : "Live";
  const envBadgeTone = state?.mode === "live" ? "bg-success" : "bg-warning";

  return (
    <section aria-label="Arc chat" className="relative flex h-[calc(100dvh-5.6rem)] w-full overflow-hidden bg-bg lg:h-[calc(100dvh-3.05rem)]">
      <input ref={picker} type="file" accept="image/png,image/jpeg,application/pdf" hidden onChange={event => chooseFile(event.target.files?.[0])} />
      <input ref={resumePicker} type="file" accept="application/pdf" hidden onChange={event => void uploadDefaultResume(event.target.files?.[0])} />

      {/* Collapsible ChatGPT/Claude-style Chat History Sidebar */}
      {sidebarOpen && state && (
        <aside className="absolute inset-y-0 left-0 z-20 flex w-64 flex-col border-r border-line bg-card shadow-xl md:static md:shadow-none">
          <div className="flex items-center justify-between gap-2 border-b border-line/70 px-3 py-2.5">
            <button
              type="button"
              disabled={busy || voice.active}
              onClick={startNewChat}
              className="flex flex-1 items-center gap-1.5 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs font-medium text-fg hover:bg-raised disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" /> New chat
            </button>
            <button type="button" aria-label="Close sidebar" onClick={() => setSidebarOpen(false)} className="rounded-md p-1.5 text-muted hover:bg-raised hover:text-fg">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex-1 space-y-0.5 overflow-y-auto p-2">
            {state.sessions.length === 0 ? (
              <p className="px-2 py-4 text-xs text-muted">No saved chats yet.</p>
            ) : state.sessions.map(session => {
              const active = state.activeSessionId === session.id;
              return (
                <div key={session.id} className={`group flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs ${active ? "bg-raised text-fg" : "text-muted hover:bg-raised/60 hover:text-fg"}`}>
                  <button type="button" disabled={busy} onClick={() => void selectChat(session.id)} className="min-w-0 flex-1 truncate text-left font-medium">
                    {session.title}
                  </button>
                  {confirmDeleteId === session.id ? (
                    <span className="inline-flex shrink-0 items-center gap-1">
                      <button type="button" disabled={busy} onClick={() => void deleteChat(session.id)} className="font-semibold text-danger hover:underline">Delete</button>
                      <button type="button" disabled={busy} onClick={() => setConfirmDeleteId(null)} className="text-muted hover:text-fg">No</button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      aria-label="Delete chat"
                      disabled={busy}
                      onClick={() => setConfirmDeleteId(session.id)}
                      className="shrink-0 rounded p-1 text-muted opacity-70 hover:text-danger group-hover:opacity-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
          <div className="border-t border-line/70 p-3 text-xs">
            <div className="flex items-center gap-1.5 text-muted">
              <FileText className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 truncate">{state.resume || "No default résumé"}</span>
            </div>
            <button
              type="button"
              disabled={resumeBusy}
              onClick={() => resumePicker.current?.click()}
              className="mt-1.5 text-[11px] text-[#c7a4fa] hover:underline disabled:opacity-50"
            >
              {resumeBusy ? "Uploading…" : state.resume ? "Replace résumé PDF" : "Upload default résumé PDF"}
            </button>
          </div>
        </aside>
      )}

      {/* Main Spacious Chat Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Ultra-slim single-row header — mascot ONLY appears here during active conversation (never twice!) */}
        <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line/60 px-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2">
            <button
              type="button"
              aria-label="Toggle chats"
              title={`Chats (${state?.sessions.length ?? 0})`}
              onClick={() => setSidebarOpen(open => !open)}
              className={`rounded-md p-1.5 text-muted hover:bg-raised hover:text-fg ${sidebarOpen ? "bg-raised text-fg" : ""}`}
            >
              <PanelLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={busy || voice.active}
              onClick={startNewChat}
              title="New chat"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted hover:bg-raised hover:text-fg disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">New</span>
            </button>
            {(hasConversation || voice.active) && (
              <button
                type="button"
                aria-label="Wave to Arc"
                title="Wave to Arc"
                onClick={performance.greet}
                className="shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-[#c7a4fa]"
              >
                <ArcMascot size={28} animated expression={expression} />
              </button>
            )}
            <span className="truncate text-sm font-semibold text-fg">Arc</span>
            {state && (
              <span className="hidden items-center gap-1.5 rounded-full border border-line/80 px-2 py-0.5 text-[11px] text-muted sm:inline-flex" title={state.mode === "live" ? "Live sending enabled" : "Check Vercel env vars"}>
                <span className={`h-1.5 w-1.5 rounded-full ${envBadgeTone}`} />
                {envBadgeLabel}
              </span>
            )}
            {(busy || performance.speaking) && (
              <span className="hidden text-xs text-muted md:inline">{performance.speaking ? "Speaking…" : "Thinking…"}</span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {state && (
              <div role="group" aria-label="Arc send mode" className="inline-flex items-center rounded-md border border-line bg-card p-0.5 text-[11px]">
                <button
                  type="button"
                  disabled={modeBusy || busy}
                  title="Auto send: direct Send/Apply sends immediately; Drafts show 1-click Send"
                  onClick={() => void toggleSendMode("auto")}
                  className={`rounded px-2 py-0.5 transition-colors disabled:opacity-50 ${state.sendMode === "auto" ? "bg-[#e0cdfa] font-semibold text-[#261b38]" : "text-muted hover:text-fg"}`}
                >Auto</button>
                <button
                  type="button"
                  disabled={modeBusy || busy}
                  title="Approval gate: every email previews first with a 1-click Send now button"
                  onClick={() => void toggleSendMode("approval")}
                  className={`rounded px-2 py-0.5 transition-colors disabled:opacity-50 ${state.sendMode === "approval" ? "bg-[#e0cdfa] font-semibold text-[#261b38]" : "text-muted hover:text-fg"}`}
                >Gate</button>
              </div>
            )}
            {state && (
              <button
                type="button"
                disabled={busy || voice.active}
                onClick={() => { setShowBrain(open => !open); setShowMenu(false); }}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors disabled:opacity-50 ${showBrain ? "bg-raised text-fg" : "text-muted hover:bg-raised hover:text-fg"}`}
              >
                <Brain className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Brain</span>
              </button>
            )}
            {state?.puckVoice && (
              <button
                type="button"
                disabled={busy}
                onClick={() => { if (voice.active) voice.stop(); else void voice.start(); }}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors disabled:opacity-50 ${voice.active ? "bg-[#e0cdfa] font-semibold text-[#261b38]" : "text-muted hover:bg-raised hover:text-fg"}`}
              >
                {voice.active ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">{voice.active ? "Stop voice" : "Voice"}</span>
              </button>
            )}
            <div className="relative">
              <button
                type="button"
                aria-label="More options"
                onClick={() => { setShowMenu(open => !open); setConfirmDeleteId(null); }}
                className="rounded-md p-1.5 text-muted hover:bg-raised hover:text-fg"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
              {showMenu && state && (
                <div className="absolute right-0 top-9 z-30 w-56 rounded-xl border border-line bg-card p-1.5 text-xs shadow-xl">
                  <button
                    type="button"
                    disabled={resumeBusy}
                    onClick={() => resumePicker.current?.click()}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-fg hover:bg-raised"
                  >
                    <FileText className="h-3.5 w-3.5 text-muted" />
                    <span className="truncate">{state.resume ? "Replace résumé PDF" : "Upload default résumé"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy || voice.active}
                    onClick={() => { setShowMenu(false); void load(state.activeSessionId ?? "new").then(() => setError("")).catch(e => setError(e.message)); }}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-fg hover:bg-raised"
                  >
                    Refresh conversation
                  </button>
                  {currentDeletableId && (
                    confirmDeleteId === currentDeletableId ? (
                      <div className="mt-1 flex items-center justify-between rounded-lg bg-danger/10 px-2.5 py-2">
                        <button type="button" disabled={busy} onClick={() => void deleteChat(currentDeletableId)} className="font-semibold text-danger hover:underline">Confirm delete</button>
                        <button type="button" onClick={() => setConfirmDeleteId(null)} className="text-muted hover:text-fg">Cancel</button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busy || voice.active}
                        onClick={() => setConfirmDeleteId(currentDeletableId)}
                        className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-danger hover:bg-danger/10"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete current chat
                      </button>
                    )
                  )}
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Collapsible Brain & Memory Drawer */}
        {showBrain && state && (
          <div className="shrink-0 border-b border-line bg-card/90 px-4 py-3">
            <div className="mx-auto max-w-3xl space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-xs font-semibold text-fg">Arc’s Brain &amp; Memory</h2>
                  <p className="text-[11px] text-muted">Loaded with your verified Nov 2026 résumé + portfolio + phrasing &amp; honesty rules. Add notes here or say “Remember that…” in chat.</p>
                </div>
                <button type="button" onClick={() => setShowBrain(false)} className="rounded p-1 text-muted hover:text-fg"><X className="h-3.5 w-3.5" /></button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-bg px-3 py-1.5 text-xs">
                <span className="text-muted">Default résumé: <strong className="font-medium text-fg">{state.resume || "None uploaded"}</strong></span>
                <button type="button" disabled={resumeBusy} onClick={() => resumePicker.current?.click()} className="text-[#c7a4fa] hover:underline disabled:opacity-50">
                  {resumeBusy ? "Uploading…" : state.resume ? "Replace PDF" : "Upload PDF"}
                </button>
              </div>
              <form onSubmit={saveNewMemory} className="flex flex-wrap gap-2">
                <select
                  aria-label="Memory category"
                  value={memCategory}
                  onChange={e => setMemCategory(e.target.value as ArcMemoryCategory)}
                  className="rounded-lg border border-line bg-bg px-2 py-1.5 text-xs text-fg outline-none"
                >
                  {MEMORY_CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                </select>
                <input
                  type="text"
                  placeholder="Add a rule, preference, or fact for Arc to remember…"
                  maxLength={2000}
                  value={memContent}
                  onChange={e => setMemContent(e.target.value)}
                  className="min-w-[200px] flex-1 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-fg outline-none placeholder:text-muted"
                />
                <button type="submit" disabled={memoryBusy || !memContent.trim()} className="rounded-lg bg-[#e0cdfa] px-3 py-1.5 text-xs font-semibold text-[#261b38] hover:bg-[#eadcff] disabled:opacity-50">
                  {memoryBusy ? "Saving…" : "Save"}
                </button>
              </form>
              {state.memories.length > 0 && (
                <div className="max-h-36 space-y-1 overflow-y-auto">
                  {state.memories.map(item => (
                    <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg border border-line/70 bg-bg px-2.5 py-1.5 text-xs">
                      <div className="min-w-0 truncate">
                        <span className="mr-1.5 rounded bg-raised px-1.5 py-0.5 text-[10px] uppercase text-muted">{item.category}</span>
                        <span className="text-fg">{item.content}</span>
                      </div>
                      <button type="button" disabled={memoryBusy} onClick={() => void removeMemory(item.id)} className="shrink-0 text-muted hover:text-danger">Remove</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Spacious ChatGPT/Claude-style Scrollable Message Area */}
        <div ref={scrollArea} className="flex-1 overflow-y-auto px-4 py-6" aria-live="polite">
          <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-6">
            {loading && <p className="my-auto text-center text-sm text-muted">Loading conversation…</p>}

            {/* Welcome screen — the ONLY Arc mascot on screen */}
            {state && !hasConversation && !loading && !voice.active && (
              <div className="my-auto flex flex-col items-center px-2 py-6 text-center">
                <button type="button" aria-label="Say hi to Arc" title="Say hi to Arc" onClick={performance.greet} className="rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c7a4fa]">
                  <ArcMascot size={104} animated expression={expression} />
                </button>
                <h1 className="mt-3 text-2xl font-semibold tracking-tight text-fg">Hey, I’m Arc.</h1>
                <p className="mt-1.5 max-w-md text-sm text-muted">Check your pipeline, drop a job post to apply honestly, or talk something through.</p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  {prompts.map(prompt => (
                    <button
                      key={prompt}
                      type="button"
                      disabled={busy}
                      onClick={() => void submit(prompt, undefined, null)}
                      className="rounded-full border border-line bg-card px-3.5 py-1.5 text-xs text-fg transition-colors hover:border-line-strong hover:bg-raised"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Conversation turns — clean borderless editorial prose for Arc replies, no duplicate mascot */}
            {state?.turns.map(turn => {
              const reply = turn.reply;
              const puck = Boolean(state.puckVoice && reply?.conversation && !reply.draft && reply.text.length <= ARC_PUCK_TEXT_LIMIT);
              const playback = performance.voiceState?.id === turn.id ? performance.voiceState.phase : null;
              const voiceLabel = playback === "ready" ? "Play audio" : playback === "loading" ? "Cancel audio"
                : playback === "speaking" ? "Stop reading" : puck ? "Read aloud with Puck" : "Read aloud";
              const isEditing = editingDraft?.turnId === turn.id;
              const canEditDraft = Boolean(reply?.draft && reply.choices?.length);

              return (
                <div key={turn.id} className="space-y-4">
                  {/* User message pill */}
                  <div className="flex justify-end">
                    <p className="max-w-[80%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-2xl bg-raised px-4 py-2.5 text-sm leading-relaxed text-fg">
                      {turn.message}
                    </p>
                  </div>

                  {/* Arc reply — clean full-width Claude/ChatGPT typography */}
                  <div className="min-w-0 space-y-2.5 text-[15px] leading-relaxed text-fg">
                    <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {reply?.text || "This request is processing. Refresh to check its result."}
                    </p>

                    {reply?.draft && (
                      <div className="rounded-xl border border-line bg-card p-4">
                        {isEditing && editingDraft ? (
                          <div className="space-y-3 text-sm">
                            <div className="grid gap-2 sm:grid-cols-2">
                              <label className="block">
                                <span className="text-[11px] font-medium text-muted">To</span>
                                <input
                                  type="email"
                                  value={editingDraft.to}
                                  onChange={e => setEditingDraft({ ...editingDraft, to: e.target.value })}
                                  className="mt-1 w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-fg outline-none focus:border-line-strong"
                                />
                              </label>
                              <label className="block">
                                <span className="text-[11px] font-medium text-muted">Subject</span>
                                <input
                                  type="text"
                                  value={editingDraft.subject}
                                  onChange={e => setEditingDraft({ ...editingDraft, subject: e.target.value })}
                                  className="mt-1 w-full rounded-lg border border-line bg-bg px-2.5 py-1.5 text-xs text-fg outline-none focus:border-line-strong"
                                />
                              </label>
                            </div>
                            <label className="block">
                              <span className="text-[11px] font-medium text-muted">Body (links stay clickable; your editorial signature is added automatically)</span>
                              <textarea
                                rows={8}
                                value={editingDraft.body}
                                onChange={e => setEditingDraft({ ...editingDraft, body: e.target.value })}
                                className="mt-1 w-full resize-y rounded-lg border border-line bg-bg p-2.5 text-sm leading-relaxed text-fg outline-none focus:border-line-strong"
                              />
                            </label>
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                disabled={editBusy}
                                onClick={() => void submitEditedDraft(true)}
                                className="rounded-lg bg-[#e0cdfa] px-3.5 py-1.5 text-xs font-semibold text-[#261b38] hover:bg-[#eadcff] disabled:opacity-50"
                              >{editBusy ? "Sending…" : "Save & Send"}</button>
                              <button
                                type="button"
                                disabled={editBusy}
                                onClick={() => void submitEditedDraft(false)}
                                className="rounded-lg border border-line bg-raised px-3 py-1.5 text-xs text-fg hover:border-line-strong disabled:opacity-50"
                              >{editBusy ? "Saving…" : "Save changes"}</button>
                              <button
                                type="button"
                                disabled={editBusy}
                                onClick={() => setEditingDraft(null)}
                                className="rounded-lg px-2.5 py-1.5 text-xs text-muted hover:text-fg"
                              >Cancel</button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-xs text-muted">To {reply.draft.to}</div>
                                <div className="mt-0.5 text-sm font-semibold text-fg">{reply.draft.subject}</div>
                                {reply.draft.attachment && (
                                  <div className="mt-0.5 text-xs text-muted">Attachment · {reply.draft.attachment}</div>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                {canEditDraft && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => startEditDraft(turn.id, reply.draft!)}
                                    className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs text-muted hover:bg-raised hover:text-fg"
                                  >
                                    <Pencil className="h-3 w-3" /> Edit
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => void copyDraft(turn.id, reply.draft!)}
                                  className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-xs text-muted hover:bg-raised hover:text-fg"
                                >
                                  {copiedId === turn.id ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                                  {copiedId === turn.id ? "Copied" : "Copy"}
                                </button>
                              </div>
                            </div>
                            <DraftBodyPreview draft={reply.draft} />
                          </>
                        )}
                      </div>
                    )}

                    {!isEditing && reply?.choices && (
                      <div className="flex flex-wrap gap-2 pt-0.5">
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
                                : "rounded-lg border border-line bg-card px-3 py-1.5 text-xs text-fg hover:border-line-strong hover:bg-raised disabled:opacity-60"}
                            >
                              {resolving === turn.id ? "Working…" : choice}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      {reply?.links?.map(link => (
                        <a key={link.href} href={link.href} target={link.href.startsWith("http") ? "_blank" : undefined} rel="noreferrer" className="text-xs text-muted underline underline-offset-4 hover:text-fg">
                          {link.label}
                        </a>
                      ))}
                      {reply && (puck || performance.speechAvailable) && (
                        <button
                          type="button"
                          disabled={voice.active && !playback}
                          className="text-xs text-muted hover:text-fg disabled:opacity-40"
                          onClick={() => {
                            const text = reply.draft ? `${reply.text}. Subject: ${reply.draft.subject}. ${reply.draft.body}` : reply.text;
                            performance.speak(turn.id, text, puck, reply.voiceMood === "calm" || !reply.conversation);
                          }}
                        >
                          {voiceLabel}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {outgoing && (
              <div className="space-y-4">
                <div className="flex justify-end">
                  <p className="max-w-[80%] whitespace-pre-wrap [overflow-wrap:anywhere] rounded-2xl bg-raised px-4 py-2.5 text-sm leading-relaxed text-fg">{outgoing}</p>
                </div>
                <p className="text-sm text-muted" role="status">Arc is thinking…</p>
              </div>
            )}
          </div>
        </div>

        {/* Slim ChatGPT/Claude-style Bottom Composer */}
        <form onSubmit={send} className="shrink-0 px-4 pb-3 pt-1">
          <div className="mx-auto w-full max-w-3xl space-y-1.5">
            {error && <p role="alert" className="px-1 text-xs text-danger">{error}</p>}
            {notice && <p role="status" className="px-1 text-xs text-fg">{notice}</p>}
            {voice.error && <p role="status" className="px-1 text-xs text-danger">{voice.error}</p>}
            {performance.speechStatus && <p role="status" className="px-1 text-xs text-muted">{performance.speechStatus}</p>}

            {voice.active ? (
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-card px-4 py-2.5">
                <div>
                  <p role="status" className="text-sm font-medium text-fg">{voiceStatus}</p>
                  <p className="text-xs text-muted">Speak naturally — switch back to text to approve any email.</p>
                </div>
                <button type="button" onClick={() => voice.stop()} className="rounded-lg border border-line px-3 py-1.5 text-xs text-fg hover:bg-raised">
                  Back to text
                </button>
              </div>
            ) : (
              <div className="rounded-2xl border border-line bg-card px-2.5 py-2 shadow-sm focus-within:border-line-strong">
                {file && (
                  <div className="mb-1.5 flex items-center gap-2 px-1 text-xs text-muted">
                    <span className="min-w-0 truncate font-medium text-fg">{file.name}</span>
                    {file.type === "application/pdf" && (
                      <button type="button" disabled={busy} onClick={() => void submit("Save default résumé")} className="text-[#c7a4fa] hover:underline">
                        Save as default résumé
                      </button>
                    )}
                    <button type="button" disabled={busy} className="ml-auto hover:text-fg" onClick={() => { setFile(null); request.current = null; if (picker.current) picker.current.value = ""; }}>
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
                <div className="flex items-end gap-2">
                  <button
                    type="button"
                    aria-label="Attach file"
                    title="Attach screenshot or PDF"
                    disabled={busy || !state}
                    onClick={() => picker.current?.click()}
                    className="mb-0.5 shrink-0 rounded-lg p-1.5 text-muted hover:bg-raised hover:text-fg disabled:opacity-40"
                  >
                    <Paperclip className="h-4 w-4" />
                  </button>
                  <textarea
                    ref={composer}
                    aria-label="Message Arc"
                    rows={1}
                    maxLength={ARC_MESSAGE_LIMIT}
                    disabled={busy || !state}
                    value={message}
                    placeholder="Message Arc…"
                    onChange={event => { setMessage(event.target.value); request.current = null; }}
                    onKeyDown={handleKeyDown}
                    onPaste={event => {
                      const image = Array.from(event.clipboardData.files).find(item => ARC_IMAGE_TYPES.includes(item.type));
                      if (image) { event.preventDefault(); chooseFile(image); }
                    }}
                    className="max-h-40 min-h-[28px] flex-1 resize-none bg-transparent py-1 text-sm leading-relaxed text-fg outline-none placeholder:text-muted"
                  />
                  <button
                    type="submit"
                    aria-label="Send message"
                    disabled={busy || !state || (!message.trim() && !file)}
                    className="mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#e0cdfa] text-[#261b38] transition-colors hover:bg-[#eadcff] disabled:opacity-35"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </form>
      </div>
    </section>
  );
}

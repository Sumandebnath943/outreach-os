import "server-only";
import { randomUUID } from "node:crypto";
import { ARC_FILE_LIMIT, ARC_IMAGE_TYPES } from "@/lib/arc";
import { db, must } from "../db";
import { ArcInputError } from "./model";

const storage = () => db().storage.from("arc-private");
const uploadPath = /^upload\/[0-9a-f-]{36}\.(pdf|png|jpg)$/;
const extensions: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png" };
export type ArcFile = { bytes: Buffer; type: string; name: string };
export type Resume = { resume_path: string; resume_name: string };

export function readArcFile(bytes: Buffer, name: string): ArcFile {
  const type = bytes.subarray(0, 5).toString() === "%PDF-" ? "application/pdf"
    : bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "image/png"
    : bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ? "image/jpeg" : "";
  if (!bytes.length || bytes.length > ARC_FILE_LIMIT || !type) throw new ArcInputError("Use a PNG or JPEG screenshot or a PDF résumé up to 8 MB.");
  const base = name.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9 _.-]/g, "_").trim().slice(0, 90);
  return { bytes, type, name: `${base || (type === "application/pdf" ? "Resume" : "Screenshot")}.${extensions[type]}` };
}

export async function signedArcUpload(type: unknown, size: unknown) {
  if (typeof type !== "string" || !Object.hasOwn(extensions, type) || typeof size !== "number" || !Number.isInteger(size) || size < 1 || size > ARC_FILE_LIMIT) {
    throw new ArcInputError("Use a PNG or JPEG screenshot or a PDF résumé up to 8 MB.");
  }
  await pruneArcFiles("upload");
  return must(await storage().createSignedUploadUrl(`upload/${randomUUID()}.${extensions[type]}`), "create Arc upload");
}

export async function downloadArcUpload(path: string, name: string): Promise<ArcFile> {
  if (!uploadPath.test(path)) throw new ArcInputError("This upload link is invalid. Attach the file again.");
  const blob = must(await storage().download(path), "read Arc upload");
  return readArcFile(Buffer.from(await blob.arrayBuffer()), name);
}

export async function removeArcUpload(path: string) {
  if (uploadPath.test(path)) await storage().remove([path]);
}

export async function defaultResume(): Promise<Resume | null> {
  const row = must(await db().from("arc_profile").select("resume_path,resume_name").eq("id", 1).maybeSingle(), "load Arc résumé") as { resume_path: string | null; resume_name: string | null } | null;
  return row?.resume_path && row.resume_name ? { resume_path: row.resume_path, resume_name: row.resume_name } : null;
}

export async function saveResume(file: ArcFile, path: string, makeDefault: boolean): Promise<Resume> {
  if (file.type !== "application/pdf") throw new ArcInputError("Attach a PDF to save a résumé.");
  const resume = { resume_path: `${makeDefault ? "resume" : "attachment"}/${path}.pdf`, resume_name: file.name };
  must(await storage().upload(resume.resume_path, file.bytes, { contentType: file.type, upsert: true }), "store Arc résumé");
  if (makeDefault) must(await db().from("arc_profile").upsert({ id: 1, ...resume }), "set default Arc résumé");
  await pruneArcFiles(makeDefault ? "resume" : "attachment", resume.resume_path);
  return resume;
}

async function pruneArcFiles(folder: "upload" | "resume" | "attachment", keep?: string) {
  try {
    const cutoff = Date.now() - 24 * 60 * 60_000;
    const list = await storage().list(folder, { limit: 24, sortBy: { column: "created_at", order: "asc" } });
    if (list.error) return;
    const stale = list.data.filter(file => file.created_at && Date.parse(file.created_at) < cutoff)
      .map(file => `${folder}/${file.name}`).filter(path => path !== keep);
    if (stale.length) await storage().remove(stale);
  } catch { /* Housekeeping must not interrupt an upload or change its result. */ }
}

export async function loadResume(resume: Resume): Promise<ArcFile> {
  const blob = must(await storage().download(resume.resume_path), "read Arc résumé");
  const file = readArcFile(Buffer.from(await blob.arrayBuffer()), resume.resume_name);
  if (file.type !== "application/pdf") throw new ArcInputError("Upload a valid PDF résumé before sending.");
  return file;
}

export function arcImage(file?: ArcFile): string | undefined {
  if (!file || !ARC_IMAGE_TYPES.includes(file.type)) return;
  // Inline image data avoids sending a private storage URL to the model.
  if (file.bytes.length > 2.8 * 1024 * 1024) throw new ArcInputError("Send a smaller screenshot (up to 2.8 MB) or paste the job description.");
  return `data:${file.type};base64,${file.bytes.toString("base64")}`;
}

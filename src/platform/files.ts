import { invoke } from "@tauri-apps/api/core";
import { Image } from "@tauri-apps/api/image";
import { open, save } from "@tauri-apps/plugin-dialog";
import { writeImage } from "@tauri-apps/plugin-clipboard-manager";
import { writeTextFile } from "@tauri-apps/plugin-fs";

export interface OpenedTextFile {
  name: string;
  path?: string;
  text: string;
  revision?: string;
}

export interface SavedTextFile {
  name: string;
  path?: string;
  revision?: string;
}

function savedFile(path: string, revision?: string): SavedTextFile {
  return { path, revision, name: path.split(/[\\/]/).at(-1) ?? "plan.txt" };
}

export function samePath(a?: string, b?: string): boolean {
  if (!a || !b) return false;
  const normalize = (path: string) => {
    const value = path.replace(/\\/g, "/");
    return /^[a-z]:/i.test(value) || value.startsWith("//") ? value.toLowerCase() : value;
  };
  return normalize(a) === normalize(b);
}

export async function readPlanFile(path: string): Promise<OpenedTextFile> {
  const result = await invoke<{ text: string; revision: string }>("read_plan_file", { path });
  return { ...savedFile(path, result.revision), text: result.text };
}

export interface PlanVersion { id: string; savedAt: number; bytes: number }
export const listPlanHistory = (path: string) => invoke<PlanVersion[]>("list_plan_history", { path });
export const readPlanHistory = (path: string, id: string) => invoke<string>("read_plan_history", { path, id });

export function isTauriRuntime(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

export async function openNativeTextFiles(): Promise<OpenedTextFile[] | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const selected = await open({
    multiple: true,
    directory: false,
    filters: [{ name: "SuperMemo schedules", extensions: ["txt"] }],
  });
  if (!selected) {
    return [];
  }
  const paths = Array.isArray(selected) ? selected : [selected];
  return Promise.all(paths.map(readPlanFile));
}

export async function saveText(
  defaultName: string,
  text: string,
  extension: "txt" | "htm" | "md",
  current?: { path?: string; revision?: string; otherPaths: string[] },
): Promise<SavedTextFile | null> {
  if (isTauriRuntime()) {
    const path = await save({
      defaultPath: defaultName,
      filters: [
        {
          name: extension === "txt" ? "SuperMemo schedule" : extension === "md" ? "Markdown table" : "HTML report",
          extensions: [extension],
        },
      ],
    });
    if (!path) {
      return null;
    }
    let revision: string | undefined;
    if (extension === "txt") {
      if (current?.otherPaths.some((other) => samePath(other, path))) {
        throw new Error("This file is already open in another plan. Choose a different filename.");
      }
      const expectedRevision = samePath(current?.path, path) ? current?.revision
        : await invoke<string>("plan_file_revision", { path });
      revision = await invoke<string>("save_plan_text", { path, text, expectedRevision: expectedRevision ?? null });
    } else await writeTextFile(path, text);
    return savedFile(path, revision);
  }

  const mimeType = extension === "htm" ? "text/html;charset=utf-8" : extension === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8";
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = defaultName;
  anchor.click();
  URL.revokeObjectURL(url);
  return { name: defaultName };
}

export async function copyPng(blob: Blob): Promise<boolean> {
  if (isTauriRuntime()) {
    const image = await Image.fromBytes(await blob.arrayBuffer());
    try {
      await writeImage(image);
      return true;
    } finally {
      await image.close();
    }
  }

  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
    throw new Error("Image clipboard is not available in this browser");
  }
  await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
  return true;
}

export async function saveDefaultPlanText(defaultName: string, text: string): Promise<SavedTextFile | null> {
  if (!isTauriRuntime()) {
    return saveText(defaultName, text, "txt");
  }
  const safeName = defaultName
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/\.+$/g, "")
    .trim() || "plan.txt";
  const result = await invoke<{ path: string; revision: string }>("save_default_plan", { fileName: safeName, text });
  return savedFile(result.path, result.revision);
}

export async function writeExistingText(path: string, text: string, expectedRevision?: string): Promise<SavedTextFile | null> {
  if (!isTauriRuntime()) {
    return null;
  }
  const revision = await invoke<string>("save_plan_text", { path, text, expectedRevision: expectedRevision ?? null });
  return savedFile(path, revision);
}

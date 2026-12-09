import * as tus from "tus-js-client";
import { supabase } from "@/lib/supabase";

export const MAX_CHAT_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MiB (10,485,760 bytes)
export const MAX_CAPTION_CODE_POINTS = 2000;
export const TUS_CHUNK_SIZE = 6 * 1024 * 1024; // 6 MiB

export const ALLOWED_CHAT_ATTACHMENT_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);

export type AttachmentKind = "image" | "pdf";

export interface AttachmentView {
  id: string;
  kind: AttachmentKind;
  file_name: string;
  content_type: "image/jpeg" | "image/png" | "image/webp" | "application/pdf";
  file_size: number;
  storage_path: string;
  width: number | null;
  height: number | null;
  blurhash: string | null;
}

export interface MessageView {
  id: string;
  conversation_id: string;
  message_order: string;
  sender_id: string | null;
  request_id: string | null;
  created_at: string;
  message_type: "text" | "attachment";
  body: string;
  caption: string | null;
  attachments: AttachmentView[];
}

export type AttachmentUploadStage =
  | "reserving"
  | "uploading"
  | "verifying"
  | "publishing"
  | "completed"
  | "failed";

export function sanitizeDisplayFilename(name: string): string {
  const cleaned = (name || "file")
    .replace(/[/\\]/g, "_")
    .replace(/[\x00-\x1F\x7F]/g, "")
    .trim();
  if (!cleaned) return "attachment";
  return Array.from(cleaned).slice(0, 180).join("");
}

export function validateChatAttachmentFile(file: File): {
  valid: boolean;
  error?: string;
} {
  if (!file) {
    return { valid: false, error: "Please select a file." };
  }
  if (!ALLOWED_CHAT_ATTACHMENT_TYPES.has(file.type)) {
    return {
      valid: false,
      error: "Only JPEG, PNG, static WebP images, or unencrypted PDFs are supported.",
    };
  }
  if (file.size < 1 || file.size > MAX_CHAT_ATTACHMENT_BYTES) {
    return {
      valid: false,
      error: "File size must be between 1 byte and 10 MB.",
    };
  }
  return { valid: true };
}

export function validateCaption(caption: string): {
  valid: boolean;
  error?: string;
} {
  if (Array.from(caption || "").length > MAX_CAPTION_CODE_POINTS) {
    return {
      valid: false,
      error: "Captions can contain up to 2,000 characters.",
    };
  }
  return { valid: true };
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getTusEndpoint(): string {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
  try {
    const host = new URL(supabaseUrl).hostname;
    const projectRef = host.split(".")[0];
    return `https://${projectRef}.storage.supabase.co/storage/v1/upload/resumable`;
  } catch {
    return `${supabaseUrl}/storage/v1/upload/resumable`;
  }
}

export async function sendChatAttachment(params: {
  conversationId: string;
  file: File;
  caption?: string;
  attachmentId?: string;
  messageId?: string;
  signal?: AbortSignal;
  onProgress?: (stage: AttachmentUploadStage, percent: number) => void;
}): Promise<{ data?: MessageView; error?: string; attachmentId: string; messageId: string }> {
  const {
    conversationId,
    file,
    caption = "",
    signal,
    onProgress,
  } = params;

  const attachmentId = params.attachmentId || crypto.randomUUID();
  const messageId = params.messageId || crypto.randomUUID();

  const fileCheck = validateChatAttachmentFile(file);
  if (!fileCheck.valid) {
    return { error: fileCheck.error, attachmentId, messageId };
  }

  const captionCheck = validateCaption(caption);
  if (!captionCheck.valid) {
    return { error: captionCheck.error, attachmentId, messageId };
  }

  const displayName = sanitizeDisplayFilename(file.name);
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const supabasePublicKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;

  try {
    // Step A: Reserve attachment
    onProgress?.("reserving", 0);
    const { data: reservation, error: reserveError } = await supabase.rpc(
      "chat_reserve_attachment",
      {
        p_conversation_id: conversationId,
        p_attachment_id: attachmentId,
        p_file_name: displayName,
        p_content_type: file.type,
        p_file_size: file.size,
      }
    );

    if (reserveError) {
      throw new Error(reserveError.message || "Failed to reserve attachment.");
    }
    if (!reservation?.storage_path) {
      throw new Error("Invalid attachment reservation response.");
    }

    if (signal?.aborted) throw new Error("Upload cancelled.");

    // Step B: Upload bytes via browser TUS client
    onProgress?.("uploading", 0);
    const { data: authData, error: authError } = await supabase.auth.getSession();
    if (authError || !authData.session) {
      throw new Error("Sign in again to continue.");
    }

    await new Promise<void>((resolve, reject) => {
      const upload = new tus.Upload(file, {
        endpoint: getTusEndpoint(),
        retryDelays: [0, 2000, 5000],
        chunkSize: TUS_CHUNK_SIZE,
        storeFingerprintForResuming: false,
        uploadDataDuringCreation: true,
        removeFingerprintOnSuccess: true,
        headers: {
          Authorization: `Bearer ${authData.session!.access_token}`,
          apikey: supabasePublicKey,
          "x-upsert": "false",
        },
        metadata: {
          bucketName: "chat-attachments",
          objectName: reservation.storage_path,
          contentType: file.type,
          cacheControl: "0",
        },
        onError: (err) => {
          reject(err);
        },
        onProgress: (bytesUploaded, bytesTotal) => {
          const pct = bytesTotal > 0 ? Math.round((bytesUploaded / bytesTotal) * 100) : 0;
          onProgress?.("uploading", pct);
        },
        onSuccess: () => {
          resolve();
        },
      });

      if (signal) {
        signal.addEventListener(
          "abort",
          () => {
            upload.abort(true);
            reject(new Error("Upload cancelled."));
          },
          { once: true }
        );
      }

      upload.start();
    });

    if (signal?.aborted) throw new Error("Upload cancelled.");

    // Step C: Verify uploaded file
    onProgress?.("verifying", 100);
    const { data: verifyAuth, error: verifyAuthError } = await supabase.auth.getSession();
    if (verifyAuthError || !verifyAuth.session) {
      throw new Error("Sign in again to continue.");
    }

    const verifyResponse = await fetch(
      `${supabaseUrl}/functions/v1/verify-chat-attachment`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${verifyAuth.session.access_token}`,
          apikey: supabasePublicKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ attachmentId }),
        signal,
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
      }
    );

    const verifyResult = await verifyResponse.json();
    if (
      !verifyResponse.ok ||
      verifyResult.id !== attachmentId ||
      verifyResult.status !== "verified"
    ) {
      throw new Error(verifyResult.error || "CHAT_ATTACHMENT_REJECTED");
    }

    // Step D: Publish atomically
    onProgress?.("publishing", 100);
    const { data: message, error: sendError } = await supabase.rpc(
      "chat_send_attachment",
      {
        p_conversation_id: conversationId,
        p_message_id: messageId,
        p_attachment_id: attachmentId,
        p_caption: caption,
      }
    );

    if (sendError) {
      throw new Error(sendError.message || "Failed to publish attachment.");
    }

    onProgress?.("completed", 100);
    return { data: message as MessageView, attachmentId, messageId };
  } catch (err: any) {
    onProgress?.("failed", 0);
    return {
      error: mapChatAttachmentError(err?.message),
      attachmentId,
      messageId,
    };
  }
}

export async function cancelChatAttachment(attachmentId: string): Promise<void> {
  try {
    await supabase.rpc("chat_cancel_attachment", {
      p_attachment_id: attachmentId,
    });
  } catch (err) {
    console.warn("[cancelChatAttachment] notice:", err);
  }
}

export async function downloadPrivateChatAttachment(
  storagePath: string
): Promise<string | null> {
  try {
    const { data: blob, error } = await supabase.storage
      .from("chat-attachments")
      .download(storagePath);
    if (error || !blob) return null;
    return URL.createObjectURL(blob);
  } catch {
    return null;
  }
}

function mapChatAttachmentError(rawMessage?: string): string {
  const msg = rawMessage || "";
  if (msg.includes("CHAT_ATTACHMENT_REJECTED")) {
    return "This file could not be verified. Please choose another supported photo or unencrypted PDF.";
  }
  if (msg.includes("CHAT_ATTACHMENT_NOT_UPLOADED")) {
    return "Upload was incomplete. Please retry.";
  }
  if (msg.includes("CHAT_RETRY_MISMATCH")) {
    return "Retry mismatch. Please select the file again.";
  }
  if (msg.includes("Upload cancelled")) {
    return "Upload cancelled.";
  }
  return msg || "Failed to send attachment. Please try again.";
}

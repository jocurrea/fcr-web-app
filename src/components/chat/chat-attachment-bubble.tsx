"use client";

import { useEffect, useState } from "react";
import { FileText, Download, ExternalLink, Loader2, AlertCircle } from "lucide-react";
import {
  AttachmentView,
  downloadPrivateChatAttachment,
  formatFileSize,
} from "@/lib/api/chat-attachments";

interface ChatAttachmentBubbleProps {
  attachment: AttachmentView;
  isMine: boolean;
}

export function ChatAttachmentBubble({
  attachment,
  isMine,
}: ChatAttachmentBubbleProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let isMounted = true;
    let currentUrl: string | null = null;

    async function load() {
      setIsLoading(true);
      setLoadError(false);
      const url = await downloadPrivateChatAttachment(attachment.storage_path);
      if (!isMounted) {
        if (url) URL.revokeObjectURL(url);
        return;
      }
      if (url) {
        currentUrl = url;
        setObjectUrl(url);
      } else {
        setLoadError(true);
      }
      setIsLoading(false);
    }

    if (attachment.storage_path) {
      load();
    } else {
      setIsLoading(false);
      setLoadError(true);
    }

    return () => {
      isMounted = false;
      if (currentUrl) {
        URL.revokeObjectURL(currentUrl);
      }
    };
  }, [attachment.storage_path]);

  if (attachment.kind === "image") {
    return (
      <div className="relative overflow-hidden rounded-xl bg-black/5 min-w-[180px] max-w-[280px]">
        {isLoading ? (
          <div className="w-[240px] h-[180px] flex items-center justify-center bg-gray-100 animate-pulse">
            <Loader2 className="w-5 h-5 animate-spin text-gray-400" />
          </div>
        ) : loadError || !objectUrl ? (
          <div className="w-[240px] h-[120px] flex flex-col items-center justify-center gap-1.5 bg-gray-100 text-gray-500 text-xs p-3">
            <AlertCircle className="w-5 h-5 text-gray-400" />
            <span>Image unavailable</span>
          </div>
        ) : (
          <a
            href={objectUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="block"
          >
            <img
              src={objectUrl}
              alt={attachment.file_name || "Attachment"}
              className="w-full max-h-[320px] object-cover rounded-xl"
            />
          </a>
        )}
      </div>
    );
  }

  // PDF attachment
  return (
    <div
      className={`flex items-center gap-3 p-2.5 rounded-xl border min-w-[220px] max-w-[280px] ${
        isMine
          ? "bg-white/15 border-white/25 text-white"
          : "bg-gray-50 border-gray-200 text-gray-900"
      }`}
    >
      <div
        className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${
          isMine ? "bg-white/20 text-white" : "bg-red-50 text-red-600"
        }`}
      >
        <FileText className="w-5 h-5" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-xs font-semibold truncate">{attachment.file_name}</p>
        <p
          className={`text-[11px] ${
            isMine ? "text-blue-100" : "text-gray-500"
          }`}
        >
          PDF &bull; {formatFileSize(attachment.file_size)}
        </p>
      </div>
      {isLoading ? (
        <Loader2 className="w-4 h-4 animate-spin shrink-0 opacity-70" />
      ) : objectUrl ? (
        <div className="flex items-center gap-1 shrink-0">
          <a
            href={objectUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Open PDF"
            className={`p-1.5 rounded-lg transition-colors ${
              isMine ? "hover:bg-white/20" : "hover:bg-gray-200"
            }`}
          >
            <ExternalLink className="w-4 h-4" />
          </a>
          <a
            href={objectUrl}
            download={attachment.file_name}
            title="Download PDF"
            className={`p-1.5 rounded-lg transition-colors ${
              isMine ? "hover:bg-white/20" : "hover:bg-gray-200"
            }`}
          >
            <Download className="w-4 h-4" />
          </a>
        </div>
      ) : null}
    </div>
  );
}

"use client";

import React from "react";
import {
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Presentation,
} from "lucide-react";
import { getFileCategory } from "@/lib/vault/formatters";

interface FileIconProps {
  extension: string;
  mimeType: string;
  className?: string;
}

const SPREADSHEET_EXTS = new Set(["xls", "xlsx", "xlsm", "xlsb", "ods"]);
const PRESENTATION_EXTS = new Set(["ppt", "pptx", "odp"]);

export function FileIcon({
  extension,
  mimeType,
  className = "w-5 h-5",
}: FileIconProps) {
  const category = getFileCategory(extension, mimeType);
  const ext = extension.toLowerCase().replace(/^\./, "");

  switch (category) {
    case "image":
      return <FileImage className={`${className} text-sky-400`} />;
    case "video":
      return <FileVideo className={`${className} text-violet-400`} />;
    case "audio":
      return <FileAudio className={`${className} text-pink-400`} />;
    case "pdf":
      return <FileText className={`${className} text-red-400`} />;
    case "code":
      return <FileCode2 className={`${className} text-emerald-400`} />;
    case "archive":
      return <FileArchive className={`${className} text-amber-400`} />;
    case "document":
      if (SPREADSHEET_EXTS.has(ext)) {
        return <FileSpreadsheet className={`${className} text-emerald-400`} />;
      }
      if (PRESENTATION_EXTS.has(ext)) {
        return <Presentation className={`${className} text-orange-400`} />;
      }
      return <FileText className={`${className} text-blue-400`} />;
    default:
      return <File className={`${className} text-slate-400`} />;
  }
}

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { NextResponse } from "next/server";
import { classifyError } from "@/lib/errors";
import { toFriendlyApiErrorResponse } from "@/lib/server/api-error";
import { isSameOriginMutation } from "@/lib/server/csrf";
import {
  uploadRepoFileFromDisk,
  uploadRepoFiles,
} from "@/lib/server/hf-client";
import { getHfSession } from "@/lib/server/session";
import { UUID_REGEX } from "@/lib/vault/types";

function sanitizeCommitTitle(raw: string | null, blobId: string): string {
  if (raw && raw.trim().length > 0 && raw.trim().length <= 120) {
    return raw.trim();
  }
  return `CloudFace: upload encrypted blob ${blobId}`;
}

export async function POST(request: Request) {
  if (!isSameOriginMutation(request)) {
    return NextResponse.json(
      { error: "Solicitud rechazada por validación de origen (CSRF)." },
      { status: 403 }
    );
  }

  const session = await getHfSession();
  if (!session) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  const contentType = request.headers.get("content-type") ?? "";
  let tmpFilePath: string | null = null;

  try {
    if (contentType.includes("application/octet-stream")) {
      const blobId = request.headers.get("x-blob-id")?.trim() ?? "";
      if (!UUID_REGEX.test(blobId)) {
        return NextResponse.json({ error: "blobId inválido" }, { status: 400 });
      }
      if (!request.body) {
        return NextResponse.json(
          { error: "Archivo cifrado faltante o vacío" },
          { status: 400 }
        );
      }

      const commitTitle = sanitizeCommitTitle(
        request.headers.get("x-commit-title"),
        blobId
      );
      const tmpDir =
        process.env.CLOUDFACE_TMP_DIR || path.join(os.tmpdir(), "cloudface-tmp");
      await fs.promises.mkdir(tmpDir, { recursive: true });
      tmpFilePath = path.join(
        tmpDir,
        `cloudface-blob-${blobId}-${crypto.randomUUID()}.enc`
      );

      const nodeStream = Readable.fromWeb(
        request.body as unknown as import("node:stream/web").ReadableStream
      );
      await pipeline(nodeStream, fs.createWriteStream(tmpFilePath));

      const stat = await fs.promises.stat(tmpFilePath);
      if (stat.size === 0) {
        return NextResponse.json(
          { error: "Archivo cifrado faltante o vacío" },
          { status: 400 }
        );
      }

      const rawContentLength = request.headers.get("content-length");
      if (rawContentLength !== null && /^\d+$/.test(rawContentLength.trim())) {
        const expectedSize = Number(rawContentLength.trim());
        if (Number.isSafeInteger(expectedSize) && expectedSize > 0 && stat.size !== expectedSize) {
          return NextResponse.json(
            { error: "La carga del archivo cifrado quedó incompleta." },
            { status: 400 }
          );
        }
      }

      const streamProgress =
        request.headers.get("x-stream-progress") === "1";

      if (streamProgress) {
        const diskPath = tmpFilePath;
        tmpFilePath = null;
        const encoder = new TextEncoder();

        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            let lastSentPct = -1;
            const sendLine = (payload: unknown) => {
              try {
                controller.enqueue(
                  encoder.encode(`${JSON.stringify(payload)}\n`)
                );
              } catch {
                // Stream already closed/cancelled
              }
            };

            try {
              sendLine({ type: "progress", progress: 0 });
              await uploadRepoFileFromDisk(
                session.token,
                session.repoId,
                `blobs/${blobId}.enc`,
                diskPath,
                commitTitle,
                {
                  abortSignal: request.signal,
                  onProgress: (progress) => {
                    const roundedPct = Math.round(progress * 100);
                    if (roundedPct !== lastSentPct) {
                      lastSentPct = roundedPct;
                      sendLine({ type: "progress", progress });
                    }
                  },
                }
              );
              sendLine({ type: "done", ok: true, blobId });
            } catch (err: unknown) {
              const classified = classifyError(
                err,
                "Error al subir el archivo cifrado."
              );
              sendLine({
                type: "error",
                error: classified.message,
                code: classified.code,
              });
            } finally {
              await fs.promises.unlink(diskPath).catch(() => {});
              try {
                controller.close();
              } catch {
                // Already closed
              }
            }
          },
          async cancel() {
            await fs.promises.unlink(diskPath).catch(() => {});
          },
        });

        return new Response(stream, {
          status: 200,
          headers: {
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
          },
        });
      }

      await uploadRepoFileFromDisk(
        session.token,
        session.repoId,
        `blobs/${blobId}.enc`,
        tmpFilePath,
        commitTitle
      );

      return NextResponse.json({ ok: true, blobId });
    }

    // Backwards-compatible FormData upload path
    const formData = await request.formData();
    const blobId = formData.get("blobId");
    const file = formData.get("file");
    const rawCommitTitle = formData.get("commitTitle");

    if (typeof blobId !== "string" || !UUID_REGEX.test(blobId)) {
      return NextResponse.json({ error: "blobId inválido" }, { status: 400 });
    }
    if (!(file instanceof Blob) || file.size === 0) {
      return NextResponse.json(
        { error: "Archivo cifrado faltante o vacío" },
        { status: 400 }
      );
    }

    const commitTitle = sanitizeCommitTitle(
      typeof rawCommitTitle === "string" ? rawCommitTitle : null,
      blobId
    );
    await uploadRepoFiles(
      session.token,
      session.repoId,
      [{ path: `blobs/${blobId}.enc`, content: file }],
      commitTitle
    );

    return NextResponse.json({ ok: true, blobId });
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(err, "Error al subir el archivo cifrado.");
  } finally {
    if (tmpFilePath) {
      await fs.promises.unlink(tmpFilePath).catch(() => {});
    }
  }
}

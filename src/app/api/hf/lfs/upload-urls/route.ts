import { NextResponse } from "next/server";
import { z } from "zod";
import { toFriendlyApiErrorResponse } from "@/lib/server/api-error";
import { isSameOriginMutation } from "@/lib/server/csrf";
import { requestLfsUploadUrls } from "@/lib/server/hf-client";
import { getHfSession } from "@/lib/server/session";
import { SHA256_HEX_REGEX, UUID_REGEX } from "@/lib/vault/types";

const MAX_LFS_PART_BYTES = 1024 * 1024 * 1024; // 1 GiB safety cap per part

const UploadUrlsSchema = z.object({
  parts: z
    .array(
      z.object({
        blobId: z.string().regex(UUID_REGEX),
        sha256: z.string().regex(SHA256_HEX_REGEX),
        size: z.number().int().positive().max(MAX_LFS_PART_BYTES),
      })
    )
    .min(1)
    .max(16),
});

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

  try {
    const body = await request.json();
    const parsed = UploadUrlsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Parámetros de subida LFS inválidos." },
        { status: 400 }
      );
    }

    const targets = await requestLfsUploadUrls(
      session.token,
      session.repoId,
      parsed.data.parts.map((p) => ({ oid: p.sha256, size: p.size }))
    );

    return NextResponse.json({ targets });
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(
      err,
      "Error al solicitar URLs de subida directa."
    );
  }
}

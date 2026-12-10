import { NextResponse } from "next/server";
import { z } from "zod";
import { toFriendlyApiErrorResponse } from "@/lib/server/api-error";
import { isSameOriginMutation } from "@/lib/server/csrf";
import { commitLfsFiles } from "@/lib/server/hf-client";
import { getHfSession } from "@/lib/server/session";
import { SHA256_HEX_REGEX, UUID_REGEX } from "@/lib/vault/types";

const CommitLfsSchema = z.object({
  files: z
    .array(
      z.object({
        blobId: z.string().regex(UUID_REGEX),
        sha256: z.string().regex(SHA256_HEX_REGEX),
        size: z.number().int().positive(),
      })
    )
    .min(1)
    .max(1000),
  commitTitle: z.string().trim().min(1).max(120).optional(),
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
    const parsed = CommitLfsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Datos de confirmación LFS inválidos." },
        { status: 400 }
      );
    }

    const commitTitle =
      parsed.data.commitTitle ??
      `CloudFace: commit ${parsed.data.files.length} encrypted blob(s)`;

    const result = await commitLfsFiles(
      session.token,
      session.repoId,
      parsed.data.files.map((f) => ({
        path: `blobs/${f.blobId}.enc`,
        oid: f.sha256,
        size: f.size,
      })),
      commitTitle
    );

    return NextResponse.json({ ok: true, commitOid: result.commitOid });
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(
      err,
      "Error al confirmar los archivos en Hugging Face."
    );
  }
}

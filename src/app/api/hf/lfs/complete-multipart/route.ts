import { NextResponse } from "next/server";
import { z } from "zod";
import { toFriendlyApiErrorResponse } from "@/lib/server/api-error";
import { isSameOriginMutation } from "@/lib/server/csrf";
import { completeLfsMultipartUpload } from "@/lib/server/hf-client";
import { getHfSession } from "@/lib/server/session";
import { SHA256_HEX_REGEX } from "@/lib/vault/types";

const CompleteMultipartSchema = z.object({
  oid: z.string().regex(SHA256_HEX_REGEX),
  completeUrl: z.string().url(),
  parts: z
    .array(
      z.object({
        partNumber: z.number().int().positive(),
        etag: z.string().min(1).max(256),
      })
    )
    .min(1)
    .max(10_000),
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
    const parsed = CompleteMultipartSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Parámetros de finalización multiparte inválidos." },
        { status: 400 }
      );
    }

    await completeLfsMultipartUpload(
      parsed.data.completeUrl,
      parsed.data.oid,
      parsed.data.parts
    );

    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(
      err,
      "Error al completar la subida multiparte."
    );
  }
}

import { NextResponse } from "next/server";
import { z } from "zod";
import { toFriendlyApiErrorResponse } from "@/lib/server/api-error";
import { isSameOriginMutation } from "@/lib/server/csrf";
import {
  requestLfsDownloadUrls,
  resolveLegacyBlobDownloadUrl,
} from "@/lib/server/hf-client";
import { getHfSession } from "@/lib/server/session";
import { SHA256_HEX_REGEX, UUID_REGEX } from "@/lib/vault/types";

const DownloadUrlsSchema = z.union([
  z.object({
    objects: z
      .array(
        z.object({
          blobId: z.string().regex(UUID_REGEX),
          oid: z.string().regex(SHA256_HEX_REGEX),
          size: z.number().int().positive(),
        })
      )
      .min(1)
      .max(32),
  }),
  z.object({
    legacyBlobId: z.string().regex(UUID_REGEX),
  }),
]);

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
    const parsed = DownloadUrlsSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Parámetros de descarga LFS inválidos." },
        { status: 400 }
      );
    }

    if ("legacyBlobId" in parsed.data) {
      const resolved = await resolveLegacyBlobDownloadUrl(
        session.token,
        session.repoId,
        parsed.data.legacyBlobId
      );
      return NextResponse.json(resolved);
    }

    const urls = await requestLfsDownloadUrls(
      session.token,
      session.repoId,
      parsed.data.objects.map((o) => ({ oid: o.oid, size: o.size }))
    );

    const byOid = new Map(urls.map((u) => [u.oid, u.downloadUrl]));
    return NextResponse.json({
      items: parsed.data.objects.map((o) => ({
        blobId: o.blobId,
        oid: o.oid,
        downloadUrl: byOid.get(o.oid) ?? null,
      })),
    });
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(
      err,
      "Error al obtener URLs de descarga directa."
    );
  }
}

import { NextResponse } from "next/server";
import { z } from "zod";
import { toFriendlyApiErrorResponse } from "@/lib/server/api-error";
import {
  downloadRepoFile,
  getRepoFileEtag,
  uploadRepoFiles,
  validateOwnedRepoId,
} from "@/lib/server/hf-client";
import { getHfSession } from "@/lib/server/session";
import { VaultMetaSchema } from "@/lib/vault/types";

const PutVaultSchema = z.object({
  meta: VaultMetaSchema.optional(),
  vaultEncBase64: z.string().min(16),
  commitTitle: z.string().max(120).optional(),
  repoId: z.string().max(160).optional(),
});

export async function GET(request: Request) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  const searchParams = new URL(request.url).searchParams;
  const part = searchParams.get("part");
  const requestedRepoId = searchParams.get("repoId");

  let targetRepoId = session.repoId;
  if (requestedRepoId) {
    try {
      targetRepoId = validateOwnedRepoId(session.username, requestedRepoId);
    } catch (err: unknown) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : "Repositorio inválido" },
        { status: 400 }
      );
    }
  }

  try {
    if (part === "meta") {
      const metaBlob = await downloadRepoFile(
        session.token,
        targetRepoId,
        "vault.meta.json"
      );

      if (!metaBlob) {
        return NextResponse.json(
          { exists: false },
          { headers: { "Cache-Control": "no-store" } }
        );
      }

      const metaJson = JSON.parse(await metaBlob.text());
      const parsedMeta = VaultMetaSchema.safeParse(metaJson);
      if (!parsedMeta.success) {
        return NextResponse.json(
          { error: "Metadatos de bóveda corruptos en el repositorio." },
          { status: 500 }
        );
      }

      return NextResponse.json(
        { exists: true, meta: parsedMeta.data },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (part === "etag") {
      const etag = await getRepoFileEtag(
        session.token,
        targetRepoId,
        "vault.enc"
      ).catch(() => null);
      return NextResponse.json(
        { etag },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    if (part === "enc") {
      const ifNoneMatch = request.headers.get("if-none-match")?.trim();
      if (ifNoneMatch) {
        const remoteEtag = await getRepoFileEtag(
          session.token,
          targetRepoId,
          "vault.enc"
        ).catch(() => null);
        if (remoteEtag && remoteEtag === ifNoneMatch) {
          return new NextResponse(null, {
            status: 304,
            headers: {
              ETag: remoteEtag,
              "Cache-Control": "no-store",
            },
          });
        }
      }

      const [encBlob, remoteEtag] = await Promise.all([
        downloadRepoFile(session.token, targetRepoId, "vault.enc"),
        getRepoFileEtag(session.token, targetRepoId, "vault.enc").catch(
          () => null
        ),
      ]);

      if (!encBlob) {
        return NextResponse.json(
          { error: "No se encontró el índice cifrado vault.enc en el repositorio." },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }

      const headers = new Headers();
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Cache-Control", "no-store");
      if (remoteEtag) {
        headers.set("ETag", remoteEtag);
      }
      if (encBlob.size > 0) {
        headers.set("Content-Length", String(encBlob.size));
      }

      return new NextResponse(encBlob.stream(), { status: 200, headers });
    }

    const [metaBlob, encBlob] = await Promise.all([
      downloadRepoFile(session.token, targetRepoId, "vault.meta.json"),
      downloadRepoFile(session.token, targetRepoId, "vault.enc"),
    ]);

    if (!metaBlob || !encBlob) {
      return NextResponse.json(
        { exists: false },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const metaJson = JSON.parse(await metaBlob.text());
    const parsedMeta = VaultMetaSchema.safeParse(metaJson);
    if (!parsedMeta.success) {
      return NextResponse.json(
        { error: "Metadatos de bóveda corruptos en el repositorio." },
        { status: 500 }
      );
    }

    const encBuffer = Buffer.from(await encBlob.arrayBuffer());
    return NextResponse.json(
      {
        exists: true,
        meta: parsedMeta.data,
        vaultEncBase64: encBuffer.toString("base64"),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(err, "Error al leer la bóveda.");
  }
}

export async function PUT(request: Request) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  try {
    const contentType = request.headers.get("content-type") ?? "";
    let encBlobToUpload: Blob;
    let parsedMeta: z.infer<typeof VaultMetaSchema> | undefined;
    let commitTitle: string | undefined;
    let targetRepoId = session.repoId;

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const rawEnc = formData.get("vaultEnc");
      const rawMeta = formData.get("meta");
      const rawTitle = formData.get("commitTitle");
      const rawRepoId = formData.get("repoId");

      if (typeof rawRepoId === "string" && rawRepoId.trim().length > 0) {
        targetRepoId = validateOwnedRepoId(session.username, rawRepoId);
      }

      if (!(rawEnc instanceof Blob) || rawEnc.size < 12) {
        return NextResponse.json(
          { error: "Formato de bóveda inválido" },
          { status: 400 }
        );
      }

      if (typeof rawMeta === "string" && rawMeta.length > 0) {
        const metaParsed = VaultMetaSchema.safeParse(JSON.parse(rawMeta));
        if (!metaParsed.success) {
          return NextResponse.json(
            { error: "Metadatos de bóveda inválidos" },
            { status: 400 }
          );
        }
        parsedMeta = metaParsed.data;
      }

      if (typeof rawTitle === "string" && rawTitle.length <= 120) {
        commitTitle = rawTitle;
      }

      encBlobToUpload = rawEnc;
    } else {
      const body = await request.json();
      const parsed = PutVaultSchema.safeParse(body);
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Formato de bóveda inválido" },
          { status: 400 }
        );
      }

      if (parsed.data.repoId) {
        targetRepoId = validateOwnedRepoId(
          session.username,
          parsed.data.repoId
        );
      }
      parsedMeta = parsed.data.meta;
      commitTitle = parsed.data.commitTitle;
      const encBytes = Buffer.from(parsed.data.vaultEncBase64, "base64");
      encBlobToUpload = new Blob([encBytes], {
        type: "application/octet-stream",
      });
    }

    const files: Array<{ path: string; content: Blob }> = [
      {
        path: "vault.enc",
        content: encBlobToUpload,
      },
    ];

    if (parsedMeta) {
      files.push({
        path: "vault.meta.json",
        content: new Blob([JSON.stringify(parsedMeta, null, 2)], {
          type: "application/json",
        }),
      });
    }

    await uploadRepoFiles(
      session.token,
      targetRepoId,
      files,
      commitTitle ?? "CloudFace: sync encrypted vault"
    );

    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(err, "Error al guardar la bóveda.");
  }
}

import { NextResponse } from "next/server";
import { z } from "zod";
import { downloadRepoFile, uploadRepoFiles } from "@/lib/server/hf-client";
import { getHfSession } from "@/lib/server/session";
import { VaultMetaSchema } from "@/lib/vault/types";

const PutVaultSchema = z.object({
  meta: VaultMetaSchema.optional(),
  vaultEncBase64: z.string().min(16),
  commitTitle: z.string().max(120).optional(),
});

export async function GET(request: Request) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  const part = new URL(request.url).searchParams.get("part");

  try {
    if (part === "meta") {
      const metaBlob = await downloadRepoFile(
        session.token,
        session.repoId,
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

    if (part === "enc") {
      const encBlob = await downloadRepoFile(
        session.token,
        session.repoId,
        "vault.enc"
      );

      if (!encBlob) {
        return NextResponse.json(
          { error: "No se encontró el índice cifrado vault.enc en el repositorio." },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }

      const headers = new Headers();
      headers.set("Content-Type", "application/octet-stream");
      headers.set("Cache-Control", "no-store");
      if (encBlob.size > 0) {
        headers.set("Content-Length", String(encBlob.size));
      }

      return new NextResponse(encBlob.stream(), { status: 200, headers });
    }

    const [metaBlob, encBlob] = await Promise.all([
      downloadRepoFile(session.token, session.repoId, "vault.meta.json"),
      downloadRepoFile(session.token, session.repoId, "vault.enc"),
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
    const message =
      err instanceof Error ? err.message : "Error al leer la bóveda";
    return NextResponse.json({ error: message }, { status: 500 });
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

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      const rawEnc = formData.get("vaultEnc");
      const rawMeta = formData.get("meta");
      const rawTitle = formData.get("commitTitle");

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
      session.repoId,
      files,
      commitTitle ?? "CloudFace: sync encrypted vault"
    );

    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Error al guardar la bóveda";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

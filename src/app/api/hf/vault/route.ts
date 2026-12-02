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

export async function GET() {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  try {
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
    const body = await request.json();
    const parsed = PutVaultSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Formato de bóveda inválido" },
        { status: 400 }
      );
    }

    const { meta, vaultEncBase64, commitTitle } = parsed.data;
    const encBytes = Buffer.from(vaultEncBase64, "base64");

    const files: Array<{ path: string; content: Blob }> = [
      {
        path: "vault.enc",
        content: new Blob([encBytes], { type: "application/octet-stream" }),
      },
    ];

    if (meta) {
      files.push({
        path: "vault.meta.json",
        content: new Blob([JSON.stringify(meta, null, 2)], {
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

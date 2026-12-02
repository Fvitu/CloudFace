import { NextResponse } from "next/server";
import { uploadRepoFiles } from "@/lib/server/hf-client";
import { getHfSession } from "@/lib/server/session";
import { UUID_REGEX } from "@/lib/vault/types";

export async function POST(request: Request) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  try {
    const formData = await request.formData();
    const blobId = formData.get("blobId");
    const file = formData.get("file");

    if (typeof blobId !== "string" || !UUID_REGEX.test(blobId)) {
      return NextResponse.json({ error: "blobId inválido" }, { status: 400 });
    }

    if (!(file instanceof Blob) || file.size === 0) {
      return NextResponse.json(
        { error: "Archivo cifrado faltante o vacío" },
        { status: 400 }
      );
    }

    const targetPath = `blobs/${blobId}.enc`;
    await uploadRepoFiles(
      session.token,
      session.repoId,
      [{ path: targetPath, content: file }],
      `CloudFace: upload encrypted blob ${blobId}`
    );

    return NextResponse.json({ ok: true, blobId });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Error al subir el archivo cifrado";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

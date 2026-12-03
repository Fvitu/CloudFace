import { NextResponse } from "next/server";
import { deleteRepoFiles, downloadRepoFile } from "@/lib/server/hf-client";
import { getHfSession } from "@/lib/server/session";
import { UUID_REGEX } from "@/lib/vault/types";

type RouteContext = {
  params: Promise<{ blobId: string }>;
};

export async function GET(_request: Request, context: RouteContext) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  const { blobId } = await context.params;
  if (!UUID_REGEX.test(blobId)) {
    return NextResponse.json({ error: "blobId inválido" }, { status: 400 });
  }

  try {
    const blob = await downloadRepoFile(
      session.token,
      session.repoId,
      `blobs/${blobId}.enc`
    );

    if (!blob) {
      return NextResponse.json(
        { error: "Archivo no encontrado en el repositorio" },
        { status: 404 }
      );
    }

    const headers = new Headers();
    headers.set("Content-Type", "application/octet-stream");
    headers.set("Cache-Control", "no-store");
    headers.set("Content-Length", String(blob.size));

    return new NextResponse(blob.stream(), { status: 200, headers });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Error al descargar el archivo";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  const { blobId } = await context.params;
  if (!UUID_REGEX.test(blobId)) {
    return NextResponse.json({ error: "blobId inválido" }, { status: 400 });
  }

  const rawCommitTitle = new URL(request.url).searchParams.get("commitTitle");
  const commitTitle =
    rawCommitTitle &&
    rawCommitTitle.trim().length > 0 &&
    rawCommitTitle.trim().length <= 120
      ? rawCommitTitle.trim()
      : `CloudFace: delete encrypted blob ${blobId}`;

  try {
    await deleteRepoFiles(
      session.token,
      session.repoId,
      [`blobs/${blobId}.enc`],
      commitTitle
    );
    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Error al eliminar el archivo";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

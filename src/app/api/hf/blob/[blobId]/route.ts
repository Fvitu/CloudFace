import { NextResponse } from "next/server";
import { toFriendlyApiErrorResponse } from "@/lib/server/api-error";
import {
  deleteRepoFiles,
  downloadRepoFileStreamWithPermit,
} from "@/lib/server/hf-client";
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
    const download = await downloadRepoFileStreamWithPermit(
      session.token,
      session.repoId,
      `blobs/${blobId}.enc`
    );

    if (!download) {
      return NextResponse.json(
        { error: "Archivo no encontrado en el repositorio" },
        { status: 404 }
      );
    }

    const headers = new Headers();
    headers.set("Content-Type", "application/octet-stream");
    headers.set("Cache-Control", "no-store");
    headers.set("Content-Length", String(download.size));

    return new NextResponse(download.stream, { status: 200, headers });
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(err, "Error al descargar el archivo.");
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
    return toFriendlyApiErrorResponse(err, "Error al eliminar el archivo.");
  }
}

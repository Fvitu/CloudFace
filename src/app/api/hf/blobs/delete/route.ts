import { NextResponse } from "next/server";
import { z } from "zod";
import { deleteRepoFiles } from "@/lib/server/hf-client";
import { getHfSession } from "@/lib/server/session";
import { UUID_REGEX } from "@/lib/vault/types";

const BatchDeleteSchema = z.object({
  blobIds: z.array(z.string().regex(UUID_REGEX)).min(1).max(200),
  commitTitle: z.string().trim().min(1).max(120).optional(),
});

export async function POST(request: Request) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json({ error: "No autenticado" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const parsed = BatchDeleteSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "IDs inválidos" }, { status: 400 });
    }

    const paths = parsed.data.blobIds.map((id) => `blobs/${id}.enc`);
    await deleteRepoFiles(
      session.token,
      session.repoId,
      paths,
      parsed.data.commitTitle ??
        `CloudFace: delete ${paths.length} encrypted blob(s)`
    );

    return NextResponse.json({ ok: true, deleted: paths.length });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : "Error al eliminar archivos";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

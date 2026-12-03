import { NextResponse } from "next/server";
import { repoExists } from "@huggingface/hub";
import { z } from "zod";
import { toFriendlyApiErrorResponse } from "@/lib/server/api-error";
import { fetchRepoMeta, validateOwnedRepoId } from "@/lib/server/hf-client";
import { getHfSession, setHfSessionCookie } from "@/lib/server/session";

const SwitchSchema = z.object({
  repoId: z.string().min(1, "Repositorio requerido").max(160),
});

export async function POST(request: Request) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json(
      { error: "Sesión de Hugging Face no conectada." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const body = await request.json();
    const parsed = SwitchSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Datos inválidos" },
        { status: 400 }
      );
    }

    const repoId = validateOwnedRepoId(session.username, parsed.data.repoId);
    const exists = await repoExists({
      repo: { type: "dataset", name: repoId },
      accessToken: session.token,
    });

    if (!exists) {
      return NextResponse.json(
        { error: `El dataset ${repoId} no existe o no es accesible.` },
        { status: 404 }
      );
    }

    const meta = await fetchRepoMeta(session.token, "datasets", repoId).catch(
      () => null
    );

    await setHfSessionCookie({
      token: session.token,
      username: session.username,
      repoId,
      iat: session.iat,
    });

    return NextResponse.json(
      {
        connected: true,
        username: session.username,
        repoId,
        repoPrivate: meta?.private ?? true,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(err, "No se pudo cambiar de dataset.", {
      defaultStatus: 400,
    });
  }
}

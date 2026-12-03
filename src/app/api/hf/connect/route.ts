import { NextResponse } from "next/server";
import { z } from "zod";
import { toFriendlyApiErrorResponse } from "@/lib/server/api-error";
import { verifyAndPrepareRepo } from "@/lib/server/hf-client";
import { setHfSessionCookie } from "@/lib/server/session";

const ConnectSchema = z.object({
  token: z.string().min(10, "Token inválido"),
  repoName: z.string().min(1, "Nombre de repositorio requerido").max(96),
  visibility: z.enum(["private", "public"]).optional(),
});

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const parsed = ConnectSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Datos inválidos" },
        { status: 400 }
      );
    }

    const { token, repoName, visibility } = parsed.data;
    const { username, repoId, isNewRepo, isPrivate } =
      await verifyAndPrepareRepo(token, repoName, {
        isPrivate: visibility !== "public",
      });

    await setHfSessionCookie({
      token: token.trim(),
      username,
      repoId,
      iat: Date.now(),
    });

    return NextResponse.json({
      connected: true,
      username,
      repoId,
      isNewRepo,
      repoPrivate: isPrivate,
    });
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(
      err,
      "No se pudo conectar con Hugging Face.",
      { defaultStatus: 400 }
    );
  }
}

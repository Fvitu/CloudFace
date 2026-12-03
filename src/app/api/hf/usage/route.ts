import { NextResponse } from "next/server";
import { getHfApiUsage } from "@/lib/server/hf-client";
import { getHfSession } from "@/lib/server/session";

export async function GET(request: Request) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json(
      { error: "Sesión de Hugging Face no conectada." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const requestedRepoId = new URL(request.url).searchParams.get("repoId");
    const targetRepoId = requestedRepoId?.trim() || session.repoId;
    const usage = await getHfApiUsage(
      session.token,
      session.username,
      targetRepoId
    );
    return NextResponse.json(usage, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : "No se pudo consultar el uso de API de Hugging Face.";
    return NextResponse.json(
      { error: message },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}

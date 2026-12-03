import { NextResponse } from "next/server";
import { toFriendlyApiErrorResponse } from "@/lib/server/api-error";
import { getHfSession } from "@/lib/server/session";
import { getHfAccountStorage } from "@/lib/server/hf-client";

export async function GET() {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json(
      { error: "Sesión de Hugging Face no conectada." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const storage = await getHfAccountStorage(
      session.token,
      session.username,
      session.repoId
    );
    return NextResponse.json(storage, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err: unknown) {
    return toFriendlyApiErrorResponse(
      err,
      "No se pudo obtener el almacenamiento de Hugging Face.",
      { defaultStatus: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}

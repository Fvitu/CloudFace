import { NextResponse } from "next/server";
import { getHfSession } from "@/lib/server/session";

export async function GET() {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json(
      { connected: false },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
  return NextResponse.json(
    {
      connected: true,
      username: session.username,
      repoId: session.repoId,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

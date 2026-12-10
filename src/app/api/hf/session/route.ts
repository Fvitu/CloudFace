import { NextResponse } from "next/server";
import { isHfOAuthConfigured } from "@/lib/server/oauth";
import { getHfSession } from "@/lib/server/session";

export async function GET() {
  const oauthEnabled = isHfOAuthConfigured();
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json(
      { connected: false, oauthEnabled },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
  return NextResponse.json(
    {
      connected: true,
      username: session.username,
      repoId: session.repoId,
      oauthEnabled,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

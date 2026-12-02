import { NextResponse } from "next/server";
import { clearHfSessionCookie } from "@/lib/server/session";

export async function POST() {
  await clearHfSessionCookie();
  return NextResponse.json({ connected: false });
}

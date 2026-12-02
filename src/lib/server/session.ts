import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cookies } from "next/headers";
import { z } from "zod";

const COOKIE_NAME = "cloudface_hf_session";
const KEY_FILE = path.join(process.cwd(), ".cloudface.session.key");

const SessionPayloadSchema = z.object({
  token: z.string().min(10),
  username: z.string().min(1),
  repoId: z.string().min(3),
  iat: z.number(),
});

export type HfSessionPayload = z.infer<typeof SessionPayloadSchema>;

let cachedKey: Buffer | null = null;

function getSessionKey(): Buffer {
  if (cachedKey) return cachedKey;

  const envSecret = process.env.CLOUDFACE_SESSION_SECRET;
  if (envSecret && envSecret.length >= 16) {
    cachedKey = crypto.createHash("sha256").update(envSecret).digest();
    return cachedKey;
  }

  try {
    if (fs.existsSync(KEY_FILE)) {
      const hex = fs.readFileSync(KEY_FILE, "utf8").trim();
      if (hex.length === 64) {
        cachedKey = Buffer.from(hex, "hex");
        return cachedKey;
      }
    }
    const generated = crypto.randomBytes(32);
    fs.writeFileSync(KEY_FILE, generated.toString("hex"), { mode: 0o600 });
    cachedKey = generated;
    return cachedKey;
  } catch {
    // Fallback to ephemeral in-memory key if filesystem is read-only
    cachedKey = crypto.randomBytes(32);
    return cachedKey;
  }
}

export function sealSession(payload: HfSessionPayload): string {
  const key = getSessionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const json = JSON.stringify(payload);
  const encrypted = Buffer.concat([
    cipher.update(json, "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64url");
}

export function unsealSession(sealed: string): HfSessionPayload | null {
  try {
    const buf = Buffer.from(sealed, "base64url");
    if (buf.length < 29) return null;
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const encrypted = buf.subarray(28);
    const key = getSessionKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([
      decipher.update(encrypted),
      decipher.final(),
    ]).toString("utf8");
    const parsed = SessionPayloadSchema.safeParse(JSON.parse(decrypted));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function getHfSession(): Promise<HfSessionPayload | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(COOKIE_NAME)?.value;
  if (!raw) return null;
  return unsealSession(raw);
}

export async function setHfSessionCookie(payload: HfSessionPayload): Promise<void> {
  const cookieStore = await cookies();
  const sealed = sealSession(payload);
  cookieStore.set(COOKIE_NAME, sealed, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 30, // 30 days
  });
}

export async function clearHfSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(COOKIE_NAME);
}

import { NextResponse } from "next/server";
import { z } from "zod";
import {
  createUserDataset,
  deleteUserDataset,
  listCloudFaceDatasets,
  renameUserDataset,
  updateDatasetVisibility,
} from "@/lib/server/hf-client";
import { getHfSession, setHfSessionCookie } from "@/lib/server/session";

const CreateDatasetSchema = z.object({
  name: z.string().min(1, "Nombre de dataset requerido").max(96),
  visibility: z.enum(["private", "public"]).default("private"),
});

const DeleteDatasetSchema = z.object({
  repoId: z.string().min(1, "Repositorio requerido").max(160),
});

const PatchDatasetSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("rename"),
    repoId: z.string().min(1, "Repositorio requerido").max(160),
    newName: z.string().min(1, "Nuevo nombre requerido").max(96),
  }),
  z.object({
    action: z.literal("visibility"),
    repoId: z.string().min(1, "Repositorio requerido").max(160),
    visibility: z.enum(["private", "public"]),
  }),
]);

export async function GET() {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json(
      { error: "Sesión de Hugging Face no conectada." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const datasets = await listCloudFaceDatasets(
      session.token,
      session.username
    );
    return NextResponse.json(
      {
        datasets,
        activeRepoId: session.repoId,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : "No se pudieron listar los datasets de Hugging Face.";
    return NextResponse.json(
      { error: message },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}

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
    const parsed = CreateDatasetSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Datos inválidos" },
        { status: 400 }
      );
    }

    const { name, visibility } = parsed.data;
    const dataset = await createUserDataset(
      session.token,
      session.username,
      name,
      visibility === "private"
    );

    return NextResponse.json(
      { dataset },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : "No se pudo crear el dataset en Hugging Face.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json(
      { error: "Sesión de Hugging Face no conectada." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const body = await request.json();
    const parsed = DeleteDatasetSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Datos inválidos" },
        { status: 400 }
      );
    }

    const deletedRepoId = await deleteUserDataset(
      session.token,
      session.username,
      parsed.data.repoId
    );

    return NextResponse.json(
      { ok: true, repoId: deletedRepoId },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : "No se pudo eliminar el dataset en Hugging Face.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  const session = await getHfSession();
  if (!session) {
    return NextResponse.json(
      { error: "Sesión de Hugging Face no conectada." },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const body = await request.json();
    const parsed = PatchDatasetSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Datos inválidos" },
        { status: 400 }
      );
    }

    if (parsed.data.action === "rename") {
      const result = await renameUserDataset(
        session.token,
        session.username,
        parsed.data.repoId,
        parsed.data.newName
      );

      if (result.fromRepoId === session.repoId) {
        await setHfSessionCookie({
          token: session.token,
          username: session.username,
          repoId: result.toRepoId,
          iat: session.iat,
        });
      }

      return NextResponse.json(
        { ok: true, ...result },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const result = await updateDatasetVisibility(
      session.token,
      session.username,
      parsed.data.repoId,
      parsed.data.visibility === "private"
    );

    return NextResponse.json(
      { ok: true, ...result },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : "No se pudo actualizar el dataset en Hugging Face.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

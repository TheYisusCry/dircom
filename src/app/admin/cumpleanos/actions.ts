"use server";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { UUID_PATTERN } from "@/lib/auth/validation";
import { officeDateTimeToIso } from "@/lib/dates";
import { CELEBRATION_IMAGE_BUCKET, celebrationImagePath, celebrationImageUrl } from "@/lib/celebrations/image-config";
import { normalizeCelebrationImage } from "@/lib/celebrations/normalize-image";
import type { ActionState } from "@/types/database";

const ok = (message: string): ActionState => ({ status: "success", message });
const fail = (message: string): ActionState => ({ status: "error", message });

async function removeImage(path: string | null) {
  if (!path) return;
  try {
    const result = await createAdminClient().storage.from(CELEBRATION_IMAGE_BUCKET).remove([path]);
    if (result.error) console.warn("No se pudo limpiar una imagen de celebración.");
  } catch {
    console.warn("No se pudo limpiar una imagen de celebración.");
  }
}

export async function saveCelebration(
  _prevState: ActionState,
  form: FormData,
): Promise<ActionState> {
  await requireAdmin();
  try {
    const id = form.get("id") ? String(form.get("id")) : undefined;
    const employeeId = String(form.get("employee_id") ?? "").trim();
    const title = String(form.get("title") ?? "").trim();
    const invitation = String(form.get("invitation") ?? "").trim();
    const startsAt = String(form.get("starts_at") ?? "").trim();
    const location = String(form.get("location") ?? "").trim();
    const file = form.get("image");

    if (id && !UUID_PATTERN.test(id)) return fail("Identificador de celebración inválido.");
    if (!UUID_PATTERN.test(employeeId)) return fail("Selecciona un empleado válido.");
    if (title.length < 3 || title.length > 100)
      return fail("El título debe tener entre 3 y 100 caracteres.");
    if (invitation.length < 5 || invitation.length > 1500)
      return fail("La invitación debe tener entre 5 y 1500 caracteres.");
    const isoStartsAt = officeDateTimeToIso(startsAt);
    if (!isoStartsAt)
      return fail("Ingresa una fecha y hora de celebración válida.");
    if (location.length < 3 || location.length > 150)
      return fail("El lugar debe tener entre 3 y 150 caracteres.");
    if (file !== null && !(file instanceof File))
      return fail("Selecciona un archivo de imagen válido.");

    const admin = createAdminClient();
    const image = await normalizeCelebrationImage(file);
    let previousImageUrl: string | null = null;
    if (id) {
      const previous = await admin.from("birthday_celebrations").select("image_url").eq("id", id).single();
      if (previous.error || !previous.data) return fail("No se encontró la celebración que deseas editar.");
      previousImageUrl = previous.data.image_url;
    }

    // Verify employee exists and is active
    const empCheck = await admin
      .from("profiles")
      .select("id, is_active")
      .eq("id", employeeId)
      .single();

    if (empCheck.error || !empCheck.data?.is_active) {
      return fail("El empleado seleccionado no existe o está inactivo.");
    }

    const celebrationId = id ?? randomUUID();
    const version = image ? randomUUID() : null;
    const uploadedPath = version ? `${celebrationId}/${version}.webp` : null;
    const imageUrl = version ? celebrationImageUrl(celebrationId, version) : null;
    if (image && uploadedPath) {
      const upload = await admin.storage.from(CELEBRATION_IMAGE_BUCKET).upload(uploadedPath, image, {
        contentType: "image/webp", cacheControl: "0", upsert: false,
      });
      if (upload.error) return fail("No se pudo subir la imagen. Intenta de nuevo.");
    }

    const values = { employee_id: employeeId, title, invitation, starts_at: isoStartsAt, location };
    try {
      if (id) {
        let query = admin.from("birthday_celebrations").update({
          ...values,
          ...(imageUrl ? { image_url: imageUrl } : {}),
          updated_at: new Date().toISOString(),
        }).eq("id", id);
        if (imageUrl) {
          // Avoid overwriting another editor's newer image.
          query = previousImageUrl === null
            ? query.is("image_url", null)
            : query.eq("image_url", previousImageUrl);
        }
        const result = await query.select("id").single();
        if (result.error) throw new Error("No se guardaron los cambios. Actualiza la página e inténtalo de nuevo.");
      } else {
        const result = await admin.from("birthday_celebrations").insert({
          ...values, id: celebrationId, image_url: imageUrl,
        });
        if (result.error) throw new Error("No se pudo guardar la celebración. Intenta de nuevo.");
      }
    } catch (error) {
      await removeImage(uploadedPath);
      throw error;
    }
    if (imageUrl) await removeImage(celebrationImagePath(celebrationId, previousImageUrl));

    revalidatePath("/");
    revalidatePath("/admin/cumpleanos");
    return ok(id ? "Celebración actualizada con éxito." : "Celebración programada con éxito.");
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Error inesperado al guardar la celebración.";
    return fail(msg);
  }
}

export async function deleteCelebration(
  _prevState: ActionState,
  form: FormData,
): Promise<ActionState> {
  await requireAdmin();
  try {
    const id = String(form.get("id") ?? "").trim();
    if (!UUID_PATTERN.test(id)) return fail("Celebración inválida.");

    const admin = createAdminClient();
    const result = await admin
      .from("birthday_celebrations")
      .delete()
      .eq("id", id)
      .select("image_url")
      .single();

    if (result.error) throw result.error;
    await removeImage(celebrationImagePath(id, result.data.image_url));

    revalidatePath("/");
    revalidatePath("/admin/cumpleanos");
    return ok("Celebración eliminada correctamente.");
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Error al eliminar la celebración.";
    return fail(msg);
  }
}

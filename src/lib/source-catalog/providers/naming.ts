/**
 * Dataset filename construction shared by the open-data providers.
 *
 * A provider-minted CSV's name becomes `uploaded_file.name`, which surfaces
 * both as `list_datasets`' `name` and as the `file_id` slug the model echoes
 * into `inspect_dataset` / `query_dataset` calls — and that call's args are
 * shown verbatim in downstream chat clients. A bare provider id
 * (`kolada-g2kpi113774.csv`) is meaningless to a reader, so name the file
 * after the provider's own human-readable title and keep the stable id as a
 * suffix so the name still references the dataset uniquely.
 */
import { slugifyName } from "@/lib/mcp/tools/session-files/file-ref";

/** Matches `slugifyName`'s SLUG_MAX so the constructed name never gets tail-trimmed. */
const NAME_MAX = 80;

/**
 * Legible, collision-free dataset filename. The provider's own title leads so a
 * reader can verify which dataset a tool call hit; the stable provider id is kept
 * as a suffix to guarantee a unique name within a knowledge space. Falls back to
 * the id alone when no title is available, and drops a redundant id tail when the
 * title already encodes it (e.g. a subject whose text slugs to its own id).
 *
 * A long title is budgeted so the id suffix always survives — letting
 * `slugifyName` cap the whole string would truncate the id off the end and break
 * the unique-reference guarantee.
 */
export function datasetFileName(provider: string, id: string, title?: string): string {
  const providerSlug = slugifyName(provider);
  const idSlug = slugifyName(id);
  const titleSlug = title ? slugifyName(title) : "";

  if (!titleSlug || titleSlug.includes(idSlug)) {
    return slugifyName(`${providerSlug}-${titleSlug || idSlug}.csv`);
  }

  // Reserve room for `{provider}-{title}-{id}.csv` so the id is never trimmed.
  const reserved = providerSlug.length + idSlug.length + "--.csv".length;
  const room = Math.max(0, NAME_MAX - reserved);
  const trimmedTitle = titleSlug.slice(0, room).replace(/-+$/g, "");
  const base = trimmedTitle ? `${trimmedTitle}-${idSlug}` : idSlug;
  return `${providerSlug}-${base}.csv`;
}

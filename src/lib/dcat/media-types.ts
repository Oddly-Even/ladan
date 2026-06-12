/**
 * IANA media type → EU NAL file-type IRI (the controlled vocabulary
 * dataportal.se expects in dcterms:format). text/markdown has no NAL term —
 * TXT is the closest. Unknown types fall back to OCTET.
 */
const NAL_FILE_TYPE_BASE = "http://publications.europa.eu/resource/authority/file-type/";

const NAL_BY_MEDIA_TYPE: Record<string, string> = {
  "text/csv": "CSV",
  "text/markdown": "TXT",
  "text/plain": "TXT",
  "text/html": "HTML",
  "text/xml": "XML",
  "application/xml": "XML",
  "application/json": "JSON",
  "application/ld+json": "JSON_LD",
  "application/pdf": "PDF",
  "application/zip": "ZIP",
  "application/rdf+xml": "RDF_XML",
  "text/turtle": "RDF_TURTLE",
  "application/trig": "RDF_TRIG",
  "application/msword": "DOC",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
  "application/vnd.ms-excel": "XLS",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "XLSX",
  "application/vnd.ms-powerpoint": "PPT",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PPTX",
  "application/vnd.oasis.opendocument.text": "ODT",
  "application/vnd.oasis.opendocument.spreadsheet": "ODS",
};

export function nalFileTypeIri(mediaType: string): string {
  const key = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  return NAL_FILE_TYPE_BASE + (NAL_BY_MEDIA_TYPE[key] ?? "OCTET");
}

/** IANA media-type IRI for dcat:mediaType. */
export function ianaMediaTypeIri(mediaType: string): string {
  const key = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  return `https://www.iana.org/assignments/media-types/${key}`;
}

const MEDIA_TYPE_BY_NAL: Record<string, string> = Object.fromEntries(
  // Last media type listed per NAL code wins on the way back (TXT → text/plain).
  Object.entries(NAL_BY_MEDIA_TYPE).map(([mediaType, code]) => [code, mediaType]),
);

/**
 * Best-effort media type from a `dcat:mediaType` / `dcterms:format` object
 * IRI (IANA IRI, NAL file-type IRI) or a plain literal like "text/csv".
 * Null when unrecognized.
 */
export function mediaTypeFromFormat(value: string): string | null {
  const v = value.trim();
  const iana = /^https?:\/\/www\.iana\.org\/assignments\/media-types\/(.+)$/i.exec(v);
  if (iana?.[1]) return iana[1].toLowerCase();
  if (v.startsWith(NAL_FILE_TYPE_BASE)) {
    return MEDIA_TYPE_BY_NAL[v.slice(NAL_FILE_TYPE_BASE.length)] ?? null;
  }
  if (/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(v)) return v.toLowerCase();
  return null;
}

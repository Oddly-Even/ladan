/**
 * Localized default *titles* for the management ops — the management-plane
 * sibling of `tool-titles.ts` (which is keyed by tool KIND; management ops all
 * share the `management_op` kind, so their titles key on the op NAME).
 *
 * A tool's `title` is the human-readable label chat hosts display on tool-call
 * cards, so a Swedish deployment shows "Lista datakällor för dataset" instead
 * of "List dataset sources". Titles only — op descriptions stay English (the
 * tool-selection signal the LLM reads). The deployment picks the locale via
 * `MCP_DEFAULT_LOCALE` (`ToolContext.locale`); the registry's English `title`
 * is the fallback.
 *
 * When adding a registry entry, add its Swedish title here — the completeness
 * unit test (`management-titles.test.ts`) fails the build otherwise.
 */
import type { AppLocale } from "@/i18n/routing";

/** Swedish titles, keyed by `ManagementOp.name`. Formal-plain, du-form. */
const SV_MANAGEMENT_TITLES: Record<string, string> = {
  // collections
  list_collections: "Lista kunskapsytor",
  create_collection: "Skapa kunskapsyta",
  update_collection: "Uppdatera kunskapsyta",
  delete_collection: "Ta bort kunskapsyta",
  set_collection_tags: "Tagga kunskapsyta",
  suggest_space_setup: "Föreslå kunskapsyta",
  apply_space_setup: "Skapa kunskapsyta från förslag",
  // mcp-servers
  list_mcp_servers: "Lista MCP-servrar",
  list_mcp_templates: "Lista MCP-mallar",
  get_mcp_server: "Hämta MCP-server",
  update_mcp_server: "Uppdatera MCP-server",
  set_mcp_server_dcat: "Ställ in DCAT-publicering för MCP-server",
  create_server_from_template: "Skapa MCP-server från mall",
  update_server_parameters: "Uppdatera mallserverns parametrar",
  update_server_template: "Byt MCP-serverns mall",
  delete_mcp_server: "Ta bort MCP-server",
  // openwebui
  list_openwebui_connections: "Lista OpenWebUI-anslutningar",
  create_openwebui_connection: "Skapa OpenWebUI-anslutning",
  update_openwebui_connection: "Uppdatera OpenWebUI-anslutning",
  delete_openwebui_connection: "Ta bort OpenWebUI-anslutning",
  test_openwebui_connection: "Testa OpenWebUI-anslutning",
  list_openwebui_base_models: "Lista OpenWebUI-basmodeller",
  setup_openwebui_connection: "Konfigurera OpenWebUI-anslutning",
  update_openwebui_provisioning: "Uppdatera OpenWebUI-provisionering",
  get_openwebui_content: "Hämta kurerat OpenWebUI-innehåll",
  update_openwebui_content: "Uppdatera kurerat OpenWebUI-innehåll",
  get_recipes: "Hämta promptrecept",
  update_recipes: "Uppdatera promptrecept",
  get_goal_examples: "Hämta exempel i Bygg-guiden",
  update_goal_examples: "Uppdatera exempel i Bygg-guiden",
  unpair_openwebui_connection: "Riv ned OpenWebUI-konfiguration",
  // eneo
  list_eneo_connections: "Lista Eneo-anslutningar",
  create_eneo_connection: "Skapa Eneo-anslutning",
  update_eneo_connection: "Uppdatera Eneo-anslutning",
  delete_eneo_connection: "Ta bort Eneo-anslutning",
  // api-keys
  list_api_keys: "Lista API-nycklar",
  get_api_key: "Hämta API-nyckel",
  create_api_key: "Skapa API-nyckel",
  duplicate_grant: "Duplicera åtkomst",
  update_api_key: "Uppdatera API-nyckel",
  set_api_key_scope: "Ställ in API-nyckelns omfång",
  add_api_key_collections: "Lägg till kunskapsytor i åtkomst",
  set_api_key_grouping: "Ställ in API-nyckelns gruppering",
  set_api_key_tags: "Tagga API-nyckel",
  get_api_key_data_sources: "Hämta API-nyckelns push-källåtkomst",
  set_api_key_data_sources: "Ställ in API-nyckelns push-källåtkomst",
  rotate_api_key: "Rotera API-nyckel",
  revoke_api_key: "Återkalla API-nyckel",
  delete_api_key: "Ta bort API-nyckel",
  provision_grant_to_target: "Koppla åtkomst till ett chattverktyg",
  unprovision_grant_from_target: "Koppla bort åtkomst från målet",
  get_grant_target_binding: "Hämta åtkomstens kopplingsmål",
  get_provision_drift: "Kontrollera om en kopplad åtkomst är inaktuell",
  sync_grant_provisioning: "Synka en kopplad åtkomst till målet",
  list_provisionable_spaces: "Lista Eneo-spaces att koppla till",
  list_provisionable_assistants: "Lista assistenter i en Eneo-space",
  // providers
  list_provider_credentials: "Lista leverantörsuppgifter",
  create_provider_credential: "Skapa leverantörsuppgift",
  update_provider_credential: "Uppdatera leverantörsuppgift",
  delete_provider_credential: "Ta bort leverantörsuppgift",
  model_availability: "Modelltillgänglighet",
  list_embedding_models: "Lista embedding-modeller",
  create_embedding_model: "Skapa embedding-modell",
  update_embedding_model: "Uppdatera embedding-modell",
  delete_embedding_model: "Ta bort embedding-modell",
  set_default_embedding_model: "Ställ in standardmodell för embedding",
  check_standby_model_catalog: "Kontrollera standby-modellkatalog",
  set_embedding_model_standby: "Ställ in standby-leverantör för embedding-modell",
  swap_embedding_model_provider: "Byt leverantör för embedding-modell",
  list_completion_models: "Lista språkmodeller",
  create_completion_model: "Skapa språkmodell",
  update_completion_model: "Uppdatera språkmodell",
  delete_completion_model: "Ta bort språkmodell",
  set_default_completion_model: "Ställ in standardspråkmodell",
  set_helper_default_completion_model: "Ställ in standardspråkmodell för hjälpfunktioner",
  list_completion_endpoints: "Lista completion-endpoints",
  get_completion_endpoint: "Hämta completion-endpoint",
  create_completion_endpoint: "Skapa completion-endpoint",
  update_completion_endpoint: "Uppdatera completion-endpoint",
  delete_completion_endpoint: "Ta bort completion-endpoint",
  list_rerank_models: "Lista rerank-modeller",
  create_rerank_model: "Skapa rerank-modell",
  update_rerank_model: "Uppdatera rerank-modell",
  delete_rerank_model: "Ta bort rerank-modell",
  set_default_rerank_model: "Ställ in standardmodell för rerank",
  list_transcription_models: "Lista transkriberingsmodeller",
  create_transcription_model: "Skapa transkriberingsmodell",
  update_transcription_model: "Uppdatera transkriberingsmodell",
  delete_transcription_model: "Ta bort transkriberingsmodell",
  set_default_transcription_model: "Ställ in standardmodell för transkribering",
  set_transcription_model_standby: "Ställ in standby-leverantör för transkriberingsmodell",
  swap_transcription_model_provider: "Byt leverantör för transkriberingsmodell",
  list_model_migrations: "Lista modellmigreringar",
  get_model_migration_progress: "Hämta migreringsstatus",
  start_model_migration: "Starta modellmigrering",
  rollback_model_migration: "Rulla tillbaka modellmigrering",
  cleanup_model_migration: "Städa upp modellmigrering",
  discard_model_migration: "Förkasta modellmigrering",
  // sources
  list_sources: "Lista källor",
  list_linkable_sources: "Lista länkbara källor",
  search_municipalities: "Sök kommuner (e-tjänsteportaler)",
  list_feed_templates: "Lista flödesmallar",
  list_source_catalog: "Lista källkatalogen",
  create_source: "Skapa källa",
  create_orphan_source: "Skapa fristående källa",
  import_crawl_sources: "Massimportera webbkällor",
  create_sub_scope: "Skapa underomfång",
  create_push_source: "Skapa push-källa",
  install_catalog_source: "Installera källa från katalogen",
  update_dataset_source: "Uppdatera datasetkälla",
  create_dataset_source: "Skapa datasetkälla",
  create_curated_source: "Skapa kurerad källa",
  upsert_curated_doc: "Spara kurerat dokument",
  rename_curated_doc: "Byt namn på kurerat dokument",
  delete_curated_doc: "Ta bort kurerat dokument",
  delete_curated_source: "Ta bort kurerad källa",
  list_curated_sources: "Lista kurerade källor",
  list_dataset_sources: "Lista datasetkällor",
  trigger_dataset_pull: "Starta datasethämtning",
  set_dataset_cadence: "Ställ in datasetkällans intervall",
  set_dataset_source_paused: "Pausa eller återuppta datasetkälla",
  delete_dataset_source: "Ta bort datasetkälla",
  capture_document: "Fånga in dokument",
  link_existing_source: "Länka befintlig källa",
  link_source_to_collections: "Länka källa till kunskapsytor",
  update_source: "Uppdatera källa",
  set_source_tags: "Tagga källa",
  delete_source: "Ta bort källa",
  list_documents_with_pii: "Lista dokument med personuppgifter",
  delete_crawled_page: "Ta bort genomsökt sida",
  delete_source_standalone: "Ta bort källa (fristående)",
  pause_source: "Pausa källa",
  resume_source: "Återuppta källa",
  list_push_sources: "Lista push-källor",
  get_push_source: "Hämta push-källa",
  list_push_documents: "Lista push-dokument",
  set_push_source_paused: "Pausa eller återuppta push-källa",
  get_push_source_progress: "Hämta push-källans förlopp",
  retry_failed_push_documents: "Försök igen med misslyckade push-dokument",
  delete_push_source: "Ta bort push-källa",
  sync_robots: "Synka robots.txt",
  trigger_run: "Starta crawl-körning",
  list_runs: "Lista körningar",
  list_runs_with_counts: "Lista körningar med antal",
  live_runs: "Pågående körningar",
  list_run_pages: "Lista körningens sidor",
  cancel_run: "Avbryt körning",
  // files
  list_files: "Lista filer",
  get_file_preview: "Hämta filförhandsvisning",
  delete_file: "Ta bort fil",
  reingest_file: "Indexera om fil",
  bulk_delete_files: "Ta bort flera filer",
  // users
  list_users: "Lista användare",
  get_user: "Hämta användare",
  create_user: "Skapa användare",
  update_user: "Uppdatera användare",
  reset_user_password: "Återställ användarens lösenord",
  set_user_role: "Ställ in användarroll",
  disable_user: "Inaktivera användare",
  enable_user: "Aktivera användare",
  delete_user: "Ta bort användare",
  // evaluations
  create_eval_set: "Skapa utvärderingsset",
  update_eval_set: "Uppdatera utvärderingsset",
  delete_eval_set: "Ta bort utvärderingsset",
  upsert_eval_question: "Lägg till eller uppdatera utvärderingsfråga",
  delete_eval_question: "Ta bort utvärderingsfråga",
  preview_eval_search: "Förhandsgranska utvärderingssökning",
  latest_eval_run: "Senaste utvärderingskörning",
  list_eval_arm_options: "Lista utvärderingsarmar",
  list_eval_grant_options: "Lista åtkomstval för utvärdering",
  start_eval_run: "Starta utvärderingskörning",
  cancel_eval_run: "Avbryt utvärderingskörning",
  // insights
  list_gaps: "Lista kunskapsluckor",
  update_gap_status: "Uppdatera kunskapsluckans status",
  suggest_gap_remediation: "Föreslå åtgärder för kunskapslucka",
  apply_gap_remediation: "Tillämpa åtgärder för kunskapslucka",
  // health
  list_queue_health: "Lista köhälsa",
  retry_failed_queue_jobs: "Kör om misslyckade köjobb",
  remask_pii: "Kör om maskning av personuppgifter",
  backfill_pii: "Komplettera personuppgiftsskanningen",
  // compliance
  list_pii_identifiers: "Lista personuppgiftsidentifierare",
  list_pii_identifier_documents: "Lista dokument med en identifierare",
  list_pii_safe_values: "Lista godkända PII-värden",
  add_pii_safe_value: "Lägg till godkänt PII-värde",
  remove_pii_safe_value: "Ta bort godkänt PII-värde",
  // cost-caps
  list_cost_caps: "Lista kostnadstak",
  set_cost_cap: "Ställ in kostnadstak",
  delete_cost_cap: "Ta bort kostnadstak",
  list_feature_settings: "Lista funktionsinställningar",
  set_feature_setting: "Ställ in funktion",
};

/**
 * The localized title for a management op, or `undefined` to fall back to the
 * registry's English `title` (also the `en` rendering — the registry titles
 * ARE the English catalog, so only `sv` lives here).
 */
export function managementOpTitle(opName: string, locale: AppLocale): string | undefined {
  return locale === "sv" ? SV_MANAGEMENT_TITLES[opName] : undefined;
}

/** Exported for the completeness test only. */
export const SV_MANAGEMENT_TITLE_KEYS: ReadonlySet<string> = new Set(
  Object.keys(SV_MANAGEMENT_TITLES),
);

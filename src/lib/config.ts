import { z } from "zod";

const ConfigSchema = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  APP_ENCRYPTION_KEY: z
    .string()
    .min(1, "APP_ENCRYPTION_KEY is required (32 raw bytes, base64-encoded)")
    .refine(
      (v) => {
        try {
          return Buffer.from(v, "base64").length === 32;
        } catch {
          return false;
        }
      },
      { message: "APP_ENCRYPTION_KEY must decode to exactly 32 bytes" },
    ),
  ADMIN_SECRET: z.string().min(16, "ADMIN_SECRET should be at least 16 chars"),
  PUBLIC_BASE_URL: z.string().url().default("http://localhost:3001"),
});

export type Config = z.infer<typeof ConfigSchema>;

let cached: Config | null = null;

export function loadConfig(): Config {
  if (cached) return cached;
  cached = ConfigSchema.parse(process.env);
  return cached;
}

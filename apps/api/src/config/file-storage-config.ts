/**
 * WHAT: which store live uploaded files go to (storage phase C,
 * docs/superpowers/specs/2026-12-18-storage-phase-c-design.md): this server's disk (the default), an
 * S3-compatible bucket, or an Azure Blob container. Pure: env.ts runs `fileStorageConfigProblem` at
 * boot, services/file-store/file-store.ts reads `fileStorageConfigOf` once.
 *
 * PLATFORM-LEVEL AND ENV-ONLY on purpose: one bucket for every workspace, each under its own
 * `<orgId>/` prefix. A tenant never sees or sets these; bring-your-own bucket is phase D.
 *
 * Messages name variables only, never a value: a bucket name or credential must not reach a log.
 */

export type FileStorageDriver = "local" | "s3" | "azure";

export const FILE_STORAGE_DRIVERS: readonly FileStorageDriver[] = ["local", "s3", "azure"];

export interface S3FileStorageConfig {
  driver: "s3";
  bucket: string;
  region: string;
  endpoint: string | null;
  forcePathStyle: boolean;
  /** Both or neither: unset falls through to the SDK's own chain (an instance or pod role). */
  credentials: { accessKeyId: string; secretAccessKey: string } | null;
}

export interface AzureFileStorageConfig {
  driver: "azure";
  container: string;
  connectionString: string | null;
  accountName: string | null;
  accountKey: string | null;
  /** Blob service URL; null = https://<accountName>.blob.core.windows.net. */
  endpoint: string | null;
}

export type FileStorageConfig = { driver: "local" } | S3FileStorageConfig | AzureFileStorageConfig;

/** The env.ts fields this reads (already trimmed strings; "" = unset). */
export interface FileStorageEnv {
  STORAGE_DRIVER: FileStorageDriver;
  STORAGE_S3_BUCKET: string;
  STORAGE_S3_REGION: string;
  STORAGE_S3_ENDPOINT: string;
  STORAGE_S3_FORCE_PATH_STYLE: boolean;
  STORAGE_S3_ACCESS_KEY_ID: string;
  STORAGE_S3_SECRET_ACCESS_KEY: string;
  STORAGE_AZURE_CONTAINER: string;
  STORAGE_AZURE_CONNECTION_STRING: string;
  STORAGE_AZURE_ACCOUNT_NAME: string;
  STORAGE_AZURE_ACCOUNT_KEY: string;
  STORAGE_AZURE_ENDPOINT: string;
}

/** null when the chosen driver is fully configured; else one sentence naming the missing variables. */
export function fileStorageConfigProblem(env: FileStorageEnv): string | null {
  if (env.STORAGE_DRIVER === "s3") {
    if (!env.STORAGE_S3_BUCKET) return "STORAGE_DRIVER=s3 needs STORAGE_S3_BUCKET.";
    if (Boolean(env.STORAGE_S3_ACCESS_KEY_ID) !== Boolean(env.STORAGE_S3_SECRET_ACCESS_KEY)) {
      return "Set both STORAGE_S3_ACCESS_KEY_ID and STORAGE_S3_SECRET_ACCESS_KEY, or neither (to use the SDK's own credential chain).";
    }
    return null;
  }
  if (env.STORAGE_DRIVER === "azure") {
    if (!env.STORAGE_AZURE_CONTAINER) return "STORAGE_DRIVER=azure needs STORAGE_AZURE_CONTAINER.";
    if (!env.STORAGE_AZURE_CONNECTION_STRING && !(env.STORAGE_AZURE_ACCOUNT_NAME && env.STORAGE_AZURE_ACCOUNT_KEY)) {
      return "STORAGE_DRIVER=azure needs STORAGE_AZURE_CONNECTION_STRING, or STORAGE_AZURE_ACCOUNT_NAME and STORAGE_AZURE_ACCOUNT_KEY.";
    }
  }
  return null;
}

const orNull = (value: string): string | null => (value ? value : null);

/** The resolved config. Call only after fileStorageConfigProblem returned null (env.ts guarantees it). */
export function fileStorageConfigOf(env: FileStorageEnv): FileStorageConfig {
  if (env.STORAGE_DRIVER === "s3") {
    return {
      driver: "s3",
      bucket: env.STORAGE_S3_BUCKET,
      region: env.STORAGE_S3_REGION || "us-east-1",
      endpoint: orNull(env.STORAGE_S3_ENDPOINT),
      forcePathStyle: env.STORAGE_S3_FORCE_PATH_STYLE,
      credentials:
        env.STORAGE_S3_ACCESS_KEY_ID && env.STORAGE_S3_SECRET_ACCESS_KEY
          ? { accessKeyId: env.STORAGE_S3_ACCESS_KEY_ID, secretAccessKey: env.STORAGE_S3_SECRET_ACCESS_KEY }
          : null
    };
  }
  if (env.STORAGE_DRIVER === "azure") {
    return {
      driver: "azure",
      container: env.STORAGE_AZURE_CONTAINER,
      connectionString: orNull(env.STORAGE_AZURE_CONNECTION_STRING),
      accountName: orNull(env.STORAGE_AZURE_ACCOUNT_NAME),
      accountKey: orNull(env.STORAGE_AZURE_ACCOUNT_KEY),
      endpoint: orNull(env.STORAGE_AZURE_ENDPOINT)
    };
  }
  return { driver: "local" };
}

/** What the console shows: what kind of store, never where or with what. */
export function fileStorageLabel(config: FileStorageConfig): string {
  if (config.driver === "s3") return config.endpoint ? "S3-compatible bucket (custom endpoint)" : "Amazon S3 bucket";
  if (config.driver === "azure") return "Azure Blob Storage container";
  return "This server's disk";
}

/**
 * Upload limits, port, and paths. One module owns the numbers the app and pages share.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TRUE = new Set(["1", "true", "yes", "on"]);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function repoRoot() {
  return path.resolve(__dirname, "..");
}

export class Settings {
  constructor({ host, port, debug, maxUploadBytes, maxContentLength, dataDir }) {
    this.host = host;
    this.port = port;
    this.debug = debug;
    this.maxUploadBytes = maxUploadBytes;
    this.maxContentLength = maxContentLength;
    this.dataDir = dataDir;
  }

  get uploadFolder() {
    return path.join(this.dataDir, "uploads");
  }

  get textFile() {
    return path.join(this.dataDir, "texts.json");
  }

  get md5CacheFile() {
    return path.join(this.dataDir, "md5_cache.json");
  }

  get categoriesFile() {
    return path.join(this.dataDir, "categories.json");
  }

  get maxUploadMb() {
    return Math.floor(this.maxUploadBytes / (1024 * 1024));
  }
}

export async function loadSettings({
  environ = process.env,
  config = null,
  dataDir = null,
} = {}) {
  const values = {
    host: "0.0.0.0",
    port: 9527,
    debug: false,
    max_upload_mb: 1024,
    max_content_length: 100_000,
    data_dir: "data",
  };

  const fileValues = config === null ? await readConfigFile() : config;
  for (const [key, value] of Object.entries(fileValues)) {
    if (value !== null && value !== undefined) {
      values[key] = value;
    }
  }

  if ("QUICKSHARE_HOST" in environ) {
    values.host = String(environ.QUICKSHARE_HOST).trim();
  }
  if ("QUICKSHARE_PORT" in environ) {
    values.port = positiveInt(environ.QUICKSHARE_PORT, "QUICKSHARE_PORT");
  }
  if ("QUICKSHARE_DEBUG" in environ) {
    values.debug = TRUE.has(String(environ.QUICKSHARE_DEBUG).trim().toLowerCase());
  }
  if ("QUICKSHARE_MAX_UPLOAD_MB" in environ) {
    values.max_upload_mb = positiveInt(
      environ.QUICKSHARE_MAX_UPLOAD_MB,
      "QUICKSHARE_MAX_UPLOAD_MB",
    );
  }
  if ("QUICKSHARE_MAX_CONTENT_LENGTH" in environ) {
    values.max_content_length = positiveInt(
      environ.QUICKSHARE_MAX_CONTENT_LENGTH,
      "QUICKSHARE_MAX_CONTENT_LENGTH",
    );
  }
  if ("QUICKSHARE_DATA_DIR" in environ && String(environ.QUICKSHARE_DATA_DIR).trim()) {
    values.data_dir = String(environ.QUICKSHARE_DATA_DIR).trim();
  }

  const port = Number(values.port);
  const maxUploadMb = Number(values.max_upload_mb);
  if (port < 1 || port > 65535) {
    throw new Error(`端口无效: ${port}`);
  }
  if (maxUploadMb < 1) {
    throw new Error(`上传上限无效: ${maxUploadMb}`);
  }

  return new Settings({
    host: String(values.host),
    port,
    debug: asBool(values.debug),
    maxUploadBytes: maxUploadMb * 1024 * 1024,
    maxContentLength: Number(values.max_content_length),
    dataDir: resolveDataDir(dataDir !== null ? dataDir : values.data_dir),
  });
}

function resolveDataDir(raw) {
  const resolved = path.isAbsolute(raw) ? raw : path.join(repoRoot(), raw);
  return path.resolve(resolved);
}

async function readConfigFile() {
  const configPath = path.join(repoRoot(), "config.js");
  if (!fs.existsSync(configPath)) {
    return {};
  }
  const module = await import(pathToFileURL(configPath).href);
  return {
    host: module.HOST ?? null,
    port: module.PORT ?? null,
    debug: module.DEBUG ?? null,
    max_upload_mb: module.MAX_UPLOAD_MB ?? null,
    max_content_length: module.MAX_CONTENT_LENGTH ?? null,
    data_dir: module.DATA_DIR ?? null,
  };
}

function positiveInt(raw, name) {
  const value = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(value) || value < 1) {
    throw new Error(`${name} 必须是正整数`);
  }
  return value;
}

function asBool(value) {
  if (typeof value === "string") {
    return TRUE.has(value.trim().toLowerCase());
  }
  return Boolean(value);
}

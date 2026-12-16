/**
 * File share: stored files, display names, categories, and MD5 live in one module.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";

export const UNCATEGORIZED = "未分类";
const METADATA_NAME = ".file_metadata.json";
const SAFE_SUFFIX = /^\.[A-Za-z0-9]{1,10}$/;

export class FileShareError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "FileShareError";
    this.message = message;
    this.status = status;
  }
}

export class SharedFile {
  constructor({ name, originalName, size, sizeHuman, modified, md5, category }) {
    this.name = name;
    this.originalName = originalName;
    this.size = size;
    this.sizeHuman = sizeHuman;
    this.modified = modified;
    this.md5 = md5;
    this.category = category;
  }

  asDict() {
    return {
      name: this.name,
      original_name: this.originalName,
      size: this.size,
      size_human: this.sizeHuman,
      modified: this.modified,
      md5: this.md5,
      category: this.category,
    };
  }
}

export class Category {
  constructor({ id, name, created, updated = "" }) {
    this.id = id;
    this.name = name;
    this.created = created;
    this.updated = updated;
  }

  asDict() {
    const data = { id: this.id, name: this.name, created: this.created };
    if (this.updated) {
      data.updated = this.updated;
    }
    return data;
  }
}

export class AddResult {
  constructor(uploaded, failed) {
    this.uploaded = uploaded;
    this.failed = failed;
  }

  get ok() {
    return this.uploaded.length > 0;
  }
}

class AsyncLock {
  constructor() {
    this._chain = Promise.resolve();
  }

  async run(fn) {
    let release;
    const wait = new Promise((resolve) => {
      release = resolve;
    });
    const previous = this._chain;
    this._chain = previous.then(() => wait);
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export class FileShare {
  constructor(uploadDir, md5Path, categoriesPath, maxBytes) {
    this.uploadDir = uploadDir;
    this.md5Path = md5Path;
    this.categoriesPath = categoriesPath;
    this.maxBytes = maxBytes;
    this._lock = new AsyncLock();
    fs.mkdirSync(this.uploadDir, { recursive: true });
  }

  listFiles() {
    return this._lock.run(async () => {
      const files = [];
      if (!fs.existsSync(this.uploadDir)) {
        return files;
      }
      for (const entry of await fsp.readdir(this.uploadDir, { withFileTypes: true })) {
        if (!entry.isFile() || entry.name.startsWith(".")) {
          continue;
        }
        files.push(await this._describe(path.join(this.uploadDir, entry.name)));
      }
      files.sort((a, b) => (a.modified < b.modified ? 1 : a.modified > b.modified ? -1 : 0));
      return files;
    });
  }

  add(incoming, category = UNCATEGORIZED) {
    category = (category || "").trim() || UNCATEGORIZED;
    return this._lock.run(async () => {
      const uploaded = [];
      const failed = [];
      for (let index = 0; index < incoming.length; index += 1) {
        const item = incoming[index];
        const filename = item.filename || item.originalName || "";
        const stream = item.stream;
        if (!filename) {
          failed.push({ filename: filename || "", error: "没有选择文件" });
          continue;
        }
        try {
          const stored = await this._store(filename, stream, category, index);
          uploaded.push({ filename: stored, original_name: filename });
        } catch (err) {
          if (err instanceof FileShareError) {
            failed.push({ filename, error: err.message });
          } else {
            failed.push({ filename, error: "保存失败" });
          }
        }
      }
      return new AddResult(uploaded, failed);
    });
  }

  remove(name) {
    return this._lock.run(async () => {
      const filePath = this._safePath(name);
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        throw new FileShareError("文件不存在", 404);
      }
      await fsp.unlink(filePath);
      const metadata = this._readJson(this._metadataPath(), {});
      delete metadata[name];
      this._writeJson(this._metadataPath(), metadata);
      const cache = this._readJson(this.md5Path, {});
      delete cache[name];
      this._writeJson(this.md5Path, cache);
    });
  }

  removeAll() {
    return this._lock.run(async () => {
      if (fs.existsSync(this.uploadDir)) {
        for (const entry of await fsp.readdir(this.uploadDir, { withFileTypes: true })) {
          if (entry.isFile() && !entry.name.startsWith(".")) {
            await fsp.unlink(path.join(this.uploadDir, entry.name));
          }
        }
      }
      this._writeJson(this._metadataPath(), {});
      this._writeJson(this.md5Path, {});
    });
  }

  open(name) {
    return this._lock.run(async () => {
      const filePath = this._safePath(name);
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        throw new FileShareError("文件不存在", 404);
      }
      const described = await this._describe(filePath);
      return { path: filePath, originalName: described.originalName };
    });
  }

  setCategory(name, category) {
    category = (category || "").trim();
    if (!category) {
      throw new FileShareError("分类不能为空");
    }
    return this._lock.run(async () => {
      const filePath = this._safePath(name);
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        throw new FileShareError("文件不存在", 404);
      }
      const metadata = this._readJson(this._metadataPath(), {});
      const entry = metadata[name] || {};
      entry.category = category;
      metadata[name] = entry;
      this._writeJson(this._metadataPath(), metadata);
    });
  }

  checksum(name) {
    return this._lock.run(async () => {
      const filePath = this._safePath(name);
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        throw new FileShareError("文件不存在", 404);
      }
      const digest = await md5File(filePath);
      const cache = this._readJson(this.md5Path, {});
      cache[name] = digest;
      this._writeJson(this.md5Path, cache);
      return digest;
    });
  }

  checksumAll() {
    return this._lock.run(async () => {
      const cache = this._readJson(this.md5Path, {});
      let count = 0;
      if (fs.existsSync(this.uploadDir)) {
        for (const entry of await fsp.readdir(this.uploadDir, { withFileTypes: true })) {
          if (!entry.isFile() || entry.name.startsWith(".")) {
            continue;
          }
          cache[entry.name] = await md5File(path.join(this.uploadDir, entry.name));
          count += 1;
        }
      }
      this._writeJson(this.md5Path, cache);
      return count;
    });
  }

  listCategories() {
    return this._lock.run(async () => {
      return this._readJson(this.categoriesPath, []).map(categoryFrom);
    });
  }

  createCategory(name) {
    name = (name || "").trim();
    if (!name) {
      throw new FileShareError("分类名称不能为空");
    }
    if (name === UNCATEGORIZED) {
      throw new FileShareError("不能使用系统默认分类名");
    }
    return this._lock.run(async () => {
      const categories = this._readJson(this.categoriesPath, []);
      if (categories.some((item) => item.name === name)) {
        throw new FileShareError("分类已存在");
      }
      const category = new Category({
        id: crypto.randomBytes(4).toString("hex"),
        name,
        created: now(),
      });
      categories.push(category.asDict());
      this._writeJson(this.categoriesPath, categories);
      return category;
    });
  }

  renameCategory(categoryId, name) {
    name = (name || "").trim();
    if (!name) {
      throw new FileShareError("分类名称不能为空");
    }
    if (name === UNCATEGORIZED) {
      throw new FileShareError("不能使用系统默认分类名");
    }
    return this._lock.run(async () => {
      const categories = this._readJson(this.categoriesPath, []);
      const current = categories.find((item) => item.id === categoryId);
      if (!current) {
        throw new FileShareError("分类不存在", 404);
      }
      if (categories.some((item) => item.name === name && item.id !== categoryId)) {
        throw new FileShareError("分类名称已存在");
      }
      const oldName = current.name;
      current.name = name;
      current.updated = now();
      const metadata = this._readJson(this._metadataPath(), {});
      for (const entry of Object.values(metadata)) {
        if (entry && typeof entry === "object" && entry.category === oldName) {
          entry.category = name;
        }
      }
      this._writeJson(this._metadataPath(), metadata);
      this._writeJson(this.categoriesPath, categories);
      return categoryFrom(current);
    });
  }

  deleteCategory(categoryId) {
    return this._lock.run(async () => {
      const categories = this._readJson(this.categoriesPath, []);
      const current = categories.find((item) => item.id === categoryId);
      if (!current) {
        throw new FileShareError("分类不存在", 404);
      }
      const metadata = this._readJson(this._metadataPath(), {});
      const inUse = [];
      for (const [fileName, entry] of Object.entries(metadata)) {
        if (
          entry &&
          typeof entry === "object" &&
          entry.category === current.name &&
          fs.existsSync(this._safePath(fileName)) &&
          fs.statSync(this._safePath(fileName)).isFile()
        ) {
          inUse.push(fileName);
        }
      }
      if (inUse.length) {
        throw new FileShareError(`无法删除分类，还有 ${inUse.length} 个文件使用此分类`);
      }
      this._writeJson(
        this.categoriesPath,
        categories.filter((item) => item.id !== categoryId),
      );
    });
  }

  async _store(originalName, stream, category, index) {
    let stored = storedName(originalName, timeNs() + BigInt(index));
    let filePath = this._safePath(stored);
    while (fs.existsSync(filePath)) {
      stored = storedName(originalName, timeNs());
      filePath = this._safePath(stored);
    }

    const digest = crypto.createHash("md5");
    let written = 0;
    const limit = this.maxBytes;
    const limiter = new Transform({
      transform(chunk, _encoding, callback) {
        written += chunk.length;
        if (written > limit) {
          callback(new FileShareError(`文件过大，最大支持 ${formatSize(limit)}`));
          return;
        }
        digest.update(chunk);
        callback(null, chunk);
      },
    });

    try {
      await pipeline(stream, limiter, createWriteStream(filePath));
    } catch (err) {
      if (fs.existsSync(filePath)) {
        await fsp.unlink(filePath).catch(() => {});
      }
      if (err instanceof FileShareError) {
        throw err;
      }
      throw new FileShareError("保存失败");
    }

    const metadata = this._readJson(this._metadataPath(), {});
    metadata[stored] = {
      category,
      original_name: originalName,
      upload_time: now(),
    };
    this._writeJson(this._metadataPath(), metadata);
    const cache = this._readJson(this.md5Path, {});
    cache[stored] = digest.digest("hex");
    this._writeJson(this.md5Path, cache);
    return stored;
  }

  async _describe(filePath) {
    const metadata = this._readJson(this._metadataPath(), {});
    let entry = metadata[path.basename(filePath)] || {};
    if (typeof entry !== "object" || entry === null) {
      entry = {};
    }
    const cache = this._readJson(this.md5Path, {});
    const stat = await fsp.stat(filePath);
    const original = entry.original_name || legacyDisplayName(path.basename(filePath));
    return new SharedFile({
      name: path.basename(filePath),
      originalName: String(original),
      size: stat.size,
      sizeHuman: formatSize(stat.size),
      modified: formatDate(stat.mtime),
      md5: String(cache[path.basename(filePath)] || ""),
      category: String(entry.category || UNCATEGORIZED),
    });
  }

  _safePath(name) {
    if (
      !name ||
      name !== path.basename(name) ||
      name.startsWith(".") ||
      name.includes("/") ||
      name.includes("\\")
    ) {
      throw new FileShareError("文件不存在", 404);
    }
    const resolved = path.resolve(this.uploadDir, name);
    const root = path.resolve(this.uploadDir);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      throw new FileShareError("文件不存在", 404);
    }
    return resolved;
  }

  _metadataPath() {
    return path.join(this.uploadDir, METADATA_NAME);
  }

  _readJson(filePath, fallback) {
    if (!fs.existsSync(filePath)) {
      return fallback;
    }
    try {
      const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (Array.isArray(fallback) && !Array.isArray(data)) {
        return fallback;
      }
      if (
        fallback &&
        typeof fallback === "object" &&
        !Array.isArray(fallback) &&
        (typeof data !== "object" || data === null || Array.isArray(data))
      ) {
        return fallback;
      }
      return data;
    } catch {
      return fallback;
    }
  }

  _writeJson(filePath, value) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const temporary = `${filePath}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    fs.renameSync(temporary, filePath);
  }
}

export function formatSize(size) {
  let value = Number(size);
  for (const unit of ["B", "KB", "MB", "GB"]) {
    if (value < 1024) {
      return `${value.toFixed(1)} ${unit}`;
    }
    value /= 1024;
  }
  return `${value.toFixed(1)} TB`;
}

function storedName(original, stamp) {
  const suffix = path.extname(original);
  const safeSuffix = SAFE_SUFFIX.test(suffix) ? suffix : "";
  const cleaned = secureFilename(original);
  let stem;
  let ext;
  if (!cleaned || cleaned === safeSuffix || cleaned === safeSuffix.replace(/^\./, "")) {
    stem = "file";
    ext = safeSuffix;
  } else {
    ext = path.extname(cleaned);
    stem = path.basename(cleaned, ext);
    if (!ext) {
      ext = safeSuffix;
    }
    if (!stem) {
      stem = "file";
    }
  }
  return `${stem}_${stamp}${ext}`;
}

function legacyDisplayName(filename) {
  const ext = path.extname(filename);
  const name = path.basename(filename, ext);
  if (!name.includes("_")) {
    return filename;
  }
  const idx = name.lastIndexOf("_");
  const stem = name.slice(0, idx);
  const maybeStamp = name.slice(idx + 1);
  if (stem && /^\d{10,}$/.test(maybeStamp)) {
    return stem + ext;
  }
  return filename;
}

async function md5File(filePath) {
  const hash = crypto.createHash("md5");
  await pipeline(
    createReadStream(filePath),
    new Transform({
      transform(chunk, _encoding, callback) {
        hash.update(chunk);
        callback();
      },
    }),
  );
  return hash.digest("hex");
}

function categoryFrom(raw) {
  return new Category({
    id: String(raw.id || ""),
    name: String(raw.name || ""),
    created: String(raw.created || ""),
    updated: String(raw.updated || "") || "",
  });
}

function now() {
  return formatDate(new Date());
}

function formatDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function timeNs() {
  return BigInt(Date.now()) * 1_000_000n + (process.hrtime.bigint() % 1_000_000n);
}

/** Rough port of Werkzeug secure_filename: keep ASCII-safe basename pieces. */
export function secureFilename(name) {
  let value = String(name).replace(/\\/g, "/").split("/").pop() || "";
  value = value.normalize("NFKD").replace(/[^\x00-\x7F]/g, "");
  value = value.replace(/[^A-Za-z0-9_.-]+/g, "_");
  value = value.replace(/^[._]+/, "");
  return value;
}

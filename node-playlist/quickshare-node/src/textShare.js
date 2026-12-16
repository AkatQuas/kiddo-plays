/**
 * Text share: create, edit, and delete short notes. Edit keeps the same id.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export class TextShareError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = "TextShareError";
    this.message = message;
    this.status = status;
  }
}

export class SharedText {
  constructor({ id, content, created, updated = "" }) {
    this.id = id;
    this.content = content;
    this.created = created;
    this.updated = updated;
  }

  asDict() {
    const data = {
      id: this.id,
      content: this.content,
      created: this.created,
    };
    if (this.updated) {
      data.updated = this.updated;
    }
    return data;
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

export class TextShare {
  constructor(filePath, maxContentLength = 100_000) {
    this.path = filePath;
    this.maxContentLength = maxContentLength;
    this._lock = new AsyncLock();
  }

  listTexts() {
    return this._lock.run(async () => {
      const items = this._load().map(textFrom);
      items.sort((a, b) => {
        const left = a.updated || a.created;
        const right = b.updated || b.created;
        return left < right ? 1 : left > right ? -1 : 0;
      });
      return items;
    });
  }

  create(content) {
    content = this._validate(content);
    const text = new SharedText({
      id: crypto.randomBytes(4).toString("hex"),
      content,
      created: now(),
    });
    return this._lock.run(async () => {
      const items = this._load();
      items.push(text.asDict());
      this._save(items);
      return text;
    });
  }

  get(textId) {
    return this._lock.run(async () => {
      for (const raw of this._load()) {
        if (raw.id === textId) {
          return textFrom(raw);
        }
      }
      throw new TextShareError("文本不存在", 404);
    });
  }

  update(textId, content) {
    content = this._validate(content);
    return this._lock.run(async () => {
      const items = this._load();
      for (const raw of items) {
        if (raw.id === textId) {
          delete raw.title;
          raw.content = content;
          raw.updated = now();
          this._save(items);
          return textFrom(raw);
        }
      }
      throw new TextShareError("文本不存在", 404);
    });
  }

  delete(textId) {
    return this._lock.run(async () => {
      const items = this._load();
      const kept = items.filter((raw) => raw.id !== textId);
      if (kept.length === items.length) {
        throw new TextShareError("文本不存在", 404);
      }
      this._save(kept);
    });
  }

  clear() {
    return this._lock.run(async () => {
      this._save([]);
    });
  }

  _validate(content) {
    if (typeof content !== "string") {
      throw new TextShareError("缺少内容");
    }
    content = content.trim();
    if (!content) {
      throw new TextShareError("缺少内容");
    }
    if (content.length > this.maxContentLength) {
      throw new TextShareError(`内容不能超过 ${this.maxContentLength} 个字符`);
    }
    return content;
  }

  _load() {
    if (!fs.existsSync(this.path)) {
      return [];
    }
    try {
      const data = JSON.parse(fs.readFileSync(this.path, "utf8"));
      return Array.isArray(data) ? data : [];
    } catch {
      return [];
    }
  }

  _save(items) {
    fs.mkdirSync(path.dirname(this.path), { recursive: true });
    const temporary = `${this.path}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(items, null, 2)}\n`, "utf8");
    fs.renameSync(temporary, this.path);
  }
}

function textFrom(raw) {
  return new SharedText({
    id: String(raw.id || ""),
    content: String(raw.content || ""),
    created: String(raw.created || ""),
    updated: String(raw.updated || "") || "",
  });
}

function now() {
  const date = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

/**
 * HTTP adapter for file share and text share on the local network.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createReadStream } from "node:fs";
import { fileURLToPath } from "node:url";
import express from "express";
import multer from "multer";

import { FileShare, FileShareError } from "./fileShare.js";
import { discoverLanIp } from "./lan.js";
import { loadSettings } from "./settings.js";
import { TextShare, TextShareError } from "./textShare.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

export async function createApp(settings = null) {
  settings = settings || (await loadSettings());
  const app = express();
  app.set("settings", settings);

  const fileShare = new FileShare(
    settings.uploadFolder,
    settings.md5CacheFile,
    settings.categoriesFile,
    settings.maxUploadBytes,
  );
  const textShare = new TextShare(settings.textFile, settings.maxContentLength);
  app.set("fileShare", fileShare);
  app.set("textShare", textShare);

  app.set("view engine", "ejs");
  app.set("views", path.join(ROOT, "views"));
  app.locals.max_upload_mb = settings.maxUploadMb;
  app.locals.server_port = settings.port;

  app.use("/static", express.static(path.join(ROOT, "public")));
  app.use(express.json({ limit: Math.max(settings.maxContentLength * 4, 1_000_000) }));

  const uploadDir = path.join(os.tmpdir(), "quickshare-uploads");
  fs.mkdirSync(uploadDir, { recursive: true });
  const upload = multer({
    dest: uploadDir,
    limits: { fileSize: settings.maxUploadBytes },
  });

  app.get("/", async (_req, res, next) => {
    try {
      const files = (await fileShare.listFiles()).map((item) => item.asDict());
      const texts = (await textShare.listTexts()).map((item) => item.asDict());
      res.render("index", { files, texts });
    } catch (err) {
      next(err);
    }
  });

  app.get("/files", (_req, res) => res.redirect("/#files"));
  app.get("/texts", (_req, res) => res.redirect("/#texts"));

  app.post("/api/upload", upload.array("file"), async (req, res, next) => {
    try {
      const incoming = req.files || [];
      if (!incoming.length || incoming.every((item) => !decodeFilename(item.originalname))) {
        return res.status(400).json({ error: "没有选择文件" });
      }
      const streams = incoming.map((item) => ({
        filename: decodeFilename(item.originalname),
        stream: createReadStream(item.path),
      }));
      try {
        const result = await fileShare.add(streams, req.body?.category || "未分类");
        if (!result.ok) {
          return res.json({
            success: false,
            error: "所有文件上传失败",
            failed_files: result.failed,
          });
        }
        let message = `成功上传 ${result.uploaded.length} 个文件`;
        if (result.failed.length) {
          message += `，${result.failed.length} 个文件上传失败`;
        }
        return res.json({
          success: true,
          uploaded_files: result.uploaded,
          failed_files: result.failed,
          message,
        });
      } finally {
        await Promise.all(
          incoming.map((item) =>
            fs.promises.unlink(item.path).catch(() => {}),
          ),
        );
      }
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/files", async (_req, res, next) => {
    try {
      const files = await fileShare.listFiles();
      res.json(files.map((item) => item.asDict()));
    } catch (err) {
      next(err);
    }
  });

  app.get("/download/:filename", async (req, res, next) => {
    try {
      const { path: filePath, originalName } = await fileShare.open(req.params.filename);
      res.download(filePath, originalName);
    } catch (err) {
      next(err);
    }
  });

  app.get("/delete/:filename", async (req, res, next) => {
    try {
      await fileShare.remove(req.params.filename);
      res.json({ success: true, message: "文件已删除" });
    } catch (err) {
      next(err);
    }
  });

  app.delete("/api/files/clear", async (_req, res, next) => {
    try {
      await fileShare.removeAll();
      res.json({ success: true, message: "所有文件已删除" });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/files/calculate-md5", async (_req, res, next) => {
    try {
      const count = await fileShare.checksumAll();
      res.json({
        success: true,
        message: `已为 ${count} 个文件计算MD5值`,
        updated_count: count,
      });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/files/:filename/md5", async (req, res, next) => {
    try {
      const digest = await fileShare.checksum(req.params.filename);
      res.json({
        success: true,
        message: "MD5值计算成功",
        filename: req.params.filename,
        md5: digest,
      });
    } catch (err) {
      next(err);
    }
  });

  app.put("/api/files/:filename/category", async (req, res, next) => {
    try {
      await fileShare.setCategory(req.params.filename, req.body?.category || "");
      res.json({ success: true, message: "文件分类更新成功" });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/categories", async (_req, res, next) => {
    try {
      const categories = await fileShare.listCategories();
      res.json(categories.map((item) => item.asDict()));
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/categories", async (req, res, next) => {
    try {
      const category = await fileShare.createCategory(req.body?.name || "");
      res.json({ success: true, category: category.asDict(), message: "分类创建成功" });
    } catch (err) {
      next(err);
    }
  });

  app.put("/api/categories/:categoryId", async (req, res, next) => {
    try {
      const category = await fileShare.renameCategory(
        req.params.categoryId,
        req.body?.name || "",
      );
      res.json({ success: true, category: category.asDict(), message: "分类更新成功" });
    } catch (err) {
      next(err);
    }
  });

  app.delete("/api/categories/:categoryId", async (req, res, next) => {
    try {
      await fileShare.deleteCategory(req.params.categoryId);
      res.json({ success: true, message: "分类删除成功" });
    } catch (err) {
      next(err);
    }
  });

  app.post("/api/text", async (req, res, next) => {
    try {
      const text = await textShare.create(req.body?.content || "");
      res.json({ success: true, text: text.asDict(), message: "文本保存成功" });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/text/:textId", async (req, res, next) => {
    try {
      const text = await textShare.get(req.params.textId);
      res.json(text.asDict());
    } catch (err) {
      next(err);
    }
  });

  app.put("/api/text/:textId", async (req, res, next) => {
    try {
      const text = await textShare.update(req.params.textId, req.body?.content || "");
      res.json({ success: true, text: text.asDict(), message: "文本更新成功" });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/texts", async (_req, res, next) => {
    try {
      const texts = await textShare.listTexts();
      res.json(texts.map((item) => item.asDict()));
    } catch (err) {
      next(err);
    }
  });

  app.delete("/api/text/:textId", async (req, res, next) => {
    try {
      await textShare.delete(req.params.textId);
      res.json({ success: true, message: "文本删除成功" });
    } catch (err) {
      next(err);
    }
  });

  app.delete("/api/texts/clear", async (_req, res, next) => {
    try {
      await textShare.clear();
      res.json({ success: true, message: "所有文本已删除" });
    } catch (err) {
      next(err);
    }
  });

  app.get("/api/network-info", async (req, res, next) => {
    try {
      res.json({
        hostname: os.hostname(),
        ip: await discoverLanIp(),
        port: settings.port,
        visitor_ip: visitorIp(req),
      });
    } catch (err) {
      next(err);
    }
  });

  app.use((err, _req, res, _next) => {
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        const limit = `${settings.maxUploadMb}MB`;
        return res.status(413).json({
          error: "文件或内容过大",
          message: `文件大小不能超过 ${limit}`,
          max_size: limit,
        });
      }
      return res.status(400).json({ error: err.message });
    }
    if (err instanceof FileShareError || err instanceof TextShareError) {
      return res.status(err.status).json({ error: err.message });
    }
    if (err?.type === "entity.too.large" || err?.status === 413) {
      const limit = `${settings.maxUploadMb}MB`;
      return res.status(413).json({
        error: "文件或内容过大",
        message: `文件大小不能超过 ${limit}`,
        max_size: limit,
      });
    }
    if (settings.debug) {
      console.error(err);
    }
    res.status(500).json({ error: "服务器错误" });
  });

  return app;
}

function decodeFilename(name) {
  if (!name) {
    return "";
  }
  try {
    return Buffer.from(name, "latin1").toString("utf8");
  } catch {
    return name;
  }
}

function visitorIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (forwarded) {
    return String(forwarded).split(",")[0].trim();
  }
  const realIp = req.headers["x-real-ip"];
  if (realIp) {
    return String(realIp).trim();
  }
  return req.socket?.remoteAddress || "";
}

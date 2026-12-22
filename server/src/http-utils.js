export class AppError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function fail(status, code, message, details = undefined) {
  throw new AppError(status, code, message, details);
}

export function sendJson(res, status, data, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": body.length,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  res.end(body);
}

export function sendError(res, err) {
  if (err instanceof AppError) {
    sendJson(res, err.status, {
      error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) },
    });
    return;
  }
  console.error("[http] unexpected error:", err);
  sendJson(res, 500, { error: { code: "INTERNAL_ERROR", message: "服务器开小差了，请稍后重试" } });
}

export function readJsonBody(req, limit = 9 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        reject(new AppError(413, "PAYLOAD_TOO_LARGE", "上传内容过大"));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      if (chunks.length === 0) return resolve({});
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) return resolve({});
      try {
        const value = JSON.parse(text);
        if (value === null || typeof value !== "object" || Array.isArray(value)) {
          return reject(new AppError(400, "INVALID_JSON", "请求体必须是 JSON 对象"));
        }
        resolve(value);
      } catch {
        reject(new AppError(400, "INVALID_JSON", "请求体不是合法的 JSON"));
      }
    });
    req.on("error", (err) => {
      if (!done) reject(err);
    });
  });
}

export function getBearerToken(req) {
  const header = req.headers?.authorization || "";
  const match = /^Bearer\s+([A-Fa-f0-9]{32,128})$/.exec(header.trim());
  return match ? match[1] : null;
}

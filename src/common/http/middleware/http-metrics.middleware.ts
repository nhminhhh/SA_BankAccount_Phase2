import type { NextFunction, Request, Response } from "express";
import type { MetricsService } from "@src/common/observability/metrics.service";

/** Đường dẫn hạ tầng, không đo để không làm nhiễu số liệu nghiệp vụ. */
export const UNMEASURED_PATHS: ReadonlySet<string> = new Set([
  "/metrics",
  "/health/live",
  "/health/ready",
]);

function pathOf(req: Request): string {
  const url = req.originalUrl ?? req.url ?? "";
  const queryStart = url.indexOf("?");
  return queryStart === -1 ? url : url.slice(0, queryStart);
}

/**
 * Lấy route TEMPLATE (VD: /api/v1/accounts/:accountId) từ Express sau khi router đã match.
 * Request không khớp route nào (404) gom chung nhãn "unmatched" để tránh bùng nổ nhãn
 * khi bị quét URL ngẫu nhiên.
 */
export function resolveRouteLabel(req: Request): string {
  const routePath: unknown = (req as Request & { route?: { path?: unknown } })
    .route?.path;
  if (typeof routePath !== "string") return "unmatched";
  return `${req.baseUrl ?? ""}${routePath}` || "/";
}

/**
 * Middleware đo thời gian và đếm mọi HTTP request (kể cả request lỗi 4xx/5xx),
 * ghi nhận khi response đã gửi xong (sự kiện `finish`).
 */
export function createHttpMetricsMiddleware(metrics: MetricsService) {
  return function httpMetricsMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    if (UNMEASURED_PATHS.has(pathOf(req))) {
      next();
      return;
    }
    const start = process.hrtime.bigint();
    res.on("finish", () => {
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      metrics.observeHttpRequest(
        req.method,
        resolveRouteLabel(req),
        res.statusCode,
        seconds,
      );
    });
    next();
  };
}

import {
  CallHandler,
  ExecutionContext,
  HttpException,
  Injectable,
  Logger,
  NestInterceptor,
} from "@nestjs/common";
import { Observable } from "rxjs";
import { tap } from "rxjs/operators";
import { Response } from "express";
import { AppError } from "@src/common/domain/errors";
import {
  RequestWithId,
  UNMEASURED_PATHS,
  resolveRouteLabel,
} from "@src/common/http/middleware";

/** Bản ghi access log có cấu trúc — 1 object / request, không phải chuỗi text tự format. */
export interface HttpAccessLog {
  event: "http_request";
  requestId: string;
  method: string;
  path: string;
  route: string;
  statusCode: number;
  durationMs: number;
  outcome: "success" | "client_error" | "server_error";
  errorCode?: string;
}

function statusOf(error: unknown): number {
  if (error instanceof AppError) return error.httpStatus;
  if (error instanceof HttpException) return error.getStatus();
  return 500;
}

function errorCodeOf(error: unknown): string {
  if (error instanceof AppError) return error.errorCode;
  if (error instanceof HttpException) return "HTTP_ERROR";
  return "INTERNAL_ERROR";
}

function outcomeOf(statusCode: number): HttpAccessLog["outcome"] {
  if (statusCode >= 500) return "server_error";
  if (statusCode >= 400) return "client_error";
  return "success";
}

function stripQuery(url: string): string {
  const queryStart = url.indexOf("?");
  return queryStart === -1 ? url : url.slice(0, queryStart);
}

/**
 * HttpLoggingInterceptor — ghi 1 bản ghi access log có cấu trúc cho MỌI request
 * (thành công lẫn lỗi), gồm requestId, method, path, route template, statusCode, durationMs.
 *
 * - Log object (không tự JSON.stringify) để LoggerService redact và in ra JSON 1 dòng
 *   khi LOG_FORMAT=json (mặc định ở production).
 * - path KHÔNG gồm query string để tránh lọt dữ liệu tuỳ ý vào log.
 * - Chi tiết lỗi (details, stack) vẫn do GlobalExceptionFilter ghi; ở đây chỉ ghi
 *   errorCode để thống kê, nên interceptor không nuốt hay đổi lỗi (rethrow nguyên vẹn).
 * - Bỏ qua /metrics và /health/* (scrape/healthcheck định kỳ) để log không bị nhiễu.
 */
@Injectable()
export class HttpLoggingInterceptor implements NestInterceptor {
  private readonly logger = new Logger("HTTP");

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const ctx = context.switchToHttp();
    const req = ctx.getRequest<RequestWithId>();
    const res = ctx.getResponse<Response>();

    const method = req?.method ?? "UNKNOWN";
    const path = stripQuery(req?.originalUrl ?? req?.url ?? "");
    const requestId = req?.requestId ?? "unknown";
    const startTime = process.hrtime.bigint();

    if (UNMEASURED_PATHS.has(path)) {
      return next.handle();
    }

    const elapsedMs = () =>
      Math.round(Number(process.hrtime.bigint() - startTime) / 1e4) / 100;

    const build = (statusCode: number, errorCode?: string): HttpAccessLog => ({
      event: "http_request",
      requestId,
      method,
      path,
      route: req ? resolveRouteLabel(req) : "unmatched",
      statusCode,
      durationMs: elapsedMs(),
      outcome: outcomeOf(statusCode),
      ...(errorCode === undefined ? {} : { errorCode }),
    });

    return next.handle().pipe(
      tap({
        next: () => {
          this.logger.log(build(res?.statusCode ?? 200));
        },
        error: (error: unknown) => {
          const statusCode = statusOf(error);
          const entry = build(statusCode, errorCodeOf(error));
          if (statusCode >= 500) this.logger.error(entry);
          else this.logger.warn(entry);
        },
      }),
    );
  }
}

import 'reflect-metadata';
import { CallHandler, ExecutionContext, HttpException } from "@nestjs/common";
import { of, throwError, lastValueFrom } from "rxjs";
import { HttpLoggingInterceptor } from "@src/common/http/interceptors/http-logging.interceptor";
import { ValidationError } from "@src/common/domain/errors";

describe("HttpLoggingInterceptor (structured JSON access log)", () => {
  let interceptor: HttpLoggingInterceptor;
  let logSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  function buildContext(options?: {
    requestId?: string;
    method?: string;
    originalUrl?: string;
    url?: string;
    statusCode?: number;
    routePath?: string;
  }): ExecutionContext {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          requestId: options?.requestId,
          method: options?.method ?? "POST",
          originalUrl: options?.originalUrl,
          url: options?.url ?? "/api/v1/auth/login",
          baseUrl: "",
          route: options?.routePath === undefined ? undefined : { path: options.routePath },
        }),
        getResponse: () => ({ statusCode: options?.statusCode ?? 200 }),
      }),
    } as unknown as ExecutionContext;
  }

  const handler = (value: unknown): CallHandler => ({ handle: () => of(value) });
  const failing = (error: unknown): CallHandler => ({ handle: () => throwError(() => error) });

  beforeEach(() => {
    interceptor = new HttpLoggingInterceptor();
    const logger = (interceptor as any).logger;
    logSpy = jest.spyOn(logger, "log").mockImplementation(() => {});
    warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => {});
    errorSpy = jest.spyOn(logger, "error").mockImplementation(() => {});
  });

  afterEach(() => jest.restoreAllMocks());

  it("log 1 object có cấu trúc khi thành công (không phải chuỗi text)", async () => {
    await lastValueFrom(interceptor.intercept(buildContext({
      requestId: "req-123",
      method: "GET",
      originalUrl: "/api/v1/accounts/abc?status=ACTIVE&cursor=secret",
      statusCode: 200,
      routePath: "/api/v1/accounts/:accountId",
    }), handler({ id: "1" })));

    expect(logSpy).toHaveBeenCalledTimes(1);
    const entry = logSpy.mock.calls[0][0];
    expect(entry).toEqual({
      event: "http_request",
      requestId: "req-123",
      method: "GET",
      path: "/api/v1/accounts/abc",
      route: "/api/v1/accounts/:accountId",
      statusCode: 200,
      durationMs: expect.any(Number),
      outcome: "success",
    });
    expect(entry.durationMs).toBeGreaterThanOrEqual(0);
    // Query string không lọt vào log.
    expect(JSON.stringify(entry)).not.toContain("secret");
  });

  it("fallback requestId 'unknown', dùng req.url khi thiếu originalUrl, route 'unmatched'", async () => {
    await lastValueFrom(interceptor.intercept(buildContext({ statusCode: 201 }), handler([])));
    expect(logSpy.mock.calls[0][0]).toMatchObject({
      requestId: "unknown",
      method: "POST",
      path: "/api/v1/auth/login",
      route: "unmatched",
      statusCode: 201,
    });
  });

  it("lỗi nghiệp vụ 4xx → warn kèm errorCode; lỗi được ném lại nguyên vẹn", async () => {
    const error = new ValidationError([{ field: "x", reason: "y" }]);
    await expect(
      lastValueFrom(interceptor.intercept(buildContext({ requestId: "r1" }), failing(error))),
    ).rejects.toBe(error);
    expect(warnSpy).toHaveBeenCalledWith(expect.objectContaining({
      requestId: "r1", statusCode: 400, outcome: "client_error", errorCode: "VALIDATION_ERROR",
    }));
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("HttpException → dùng status của exception, errorCode HTTP_ERROR", async () => {
    await expect(lastValueFrom(interceptor.intercept(buildContext(), failing(new HttpException("nf", 404))))).rejects.toBeDefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404, errorCode: "HTTP_ERROR" }));
  });

  it("lỗi lạ → error level, 500 INTERNAL_ERROR, không log message/stack gốc", async () => {
    await expect(lastValueFrom(interceptor.intercept(buildContext(), failing(new Error("db password=123"))))).rejects.toBeDefined();
    const entry = errorSpy.mock.calls[0][0];
    expect(entry).toMatchObject({ statusCode: 500, outcome: "server_error", errorCode: "INTERNAL_ERROR" });
    expect(JSON.stringify(entry)).not.toContain("password");
  });

  it.each(["/metrics", "/health/live", "/health/ready"])("không log route hạ tầng %s", async (path) => {
    await lastValueFrom(interceptor.intercept(buildContext({ method: "GET", originalUrl: path }), handler({})));
    expect(logSpy).not.toHaveBeenCalled();
  });
});

import { AppError, type ErrorDetail } from "@src/common/domain/errors/app.error";

/** 503 — instance chưa/không còn sẵn sàng nhận traffic (readiness probe thất bại). */
export class ServiceUnavailableError extends AppError {
  readonly errorCode = "SERVICE_UNAVAILABLE";
  readonly httpStatus = 503;

  constructor(details: ErrorDetail[]) {
    super("Service is not ready to accept traffic", details);
  }
}

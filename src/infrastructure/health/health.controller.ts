import { Controller, Get } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { Public } from "@src/common/security/decorators/public.decorator";
import { HealthService } from "./health.service";

/**
 * GET /health/live  — liveness (không chạm DB).
 * GET /health/ready — readiness (SELECT 1); 503 SERVICE_UNAVAILABLE khi DB lỗi hoặc đang shutdown.
 *
 * Nằm NGOÀI global prefix /api/v1 (route hạ tầng), @Public vì probe không có JWT,
 * không đưa vào Swagger (không phải API nghiệp vụ).
 */
@ApiExcludeController()
@Public()
@Controller("health")
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get("live")
  live() {
    return this.health.live();
  }

  @Get("ready")
  ready() {
    return this.health.ready();
  }
}

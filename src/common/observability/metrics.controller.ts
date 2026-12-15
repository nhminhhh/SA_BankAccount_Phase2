import { Controller, Get, Res } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import type { Response } from "express";
import { Public } from "@src/common/security/decorators/public.decorator";
import { MetricsService } from "./metrics.service";

/**
 * GET /metrics — Prometheus text exposition format.
 *
 * - Nằm NGOÀI global prefix /api/v1 (cấu hình exclude trong main.ts), là route hạ tầng.
 * - @Public: Prometheus scrape không có JWT. Endpoint chỉ chứa số liệu tổng hợp (không có
 *   dữ liệu khách hàng); ở môi trường thật API Gateway KHÔNG được route /metrics ra Internet.
 * - Dùng @Res() để trả text/plain nguyên bản, không bị ResponseEnvelopeInterceptor bọc JSON.
 */
@ApiExcludeController()
@Public()
@Controller("metrics")
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Get()
  async scrape(@Res() res: Response): Promise<void> {
    const body = await this.metrics.render();
    res.setHeader("Content-Type", this.metrics.contentType);
    res.setHeader("Cache-Control", "no-store");
    res.status(200).send(body);
  }
}

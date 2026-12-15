import { NestFactory } from "@nestjs/core";
import { ConfigService } from "@nestjs/config";
import { AppModule } from "./app.module";
import {
  createHttpMetricsMiddleware,
  requestIdMiddleware,
  securityHeadersMiddleware,
} from "@src/common/http/middleware";
import { GlobalExceptionFilter } from "@src/common/http/filters";
import {
  ResponseEnvelopeInterceptor,
  HttpLoggingInterceptor,
} from "@src/common/http/interceptors";
import { createGlobalValidationPipe } from "@src/common/http/pipes";
import { LoggerService, MetricsService } from "@src/common/observability";
import { setupSwagger } from "@src/common/http/swagger/swagger.config";

async function bootstrap() {
  // bufferLogs: true để log trong lúc khởi động (trước khi LoggerService sẵn sàng)
  // không bị mất, rồi flush lại khi useLogger() được gọi.
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(app.get(LoggerService));

  const configService = app.get(ConfigService);
  const corsOrigins = configService.get<string>("app.corsOrigins") ?? "";
  const nodeEnv = configService.get<string>("app.nodeEnv") ?? "development";
  const swaggerEnabled =
    configService.get<boolean>("app.swaggerEnabled") ?? true;

  // Trust the first reverse-proxy hop (Nginx API Gateway) so req.ip reflects the real client IP.
  const httpAdapter = app.getHttpAdapter();
  const instance = httpAdapter.getInstance?.();
  if (typeof instance?.set === "function") {
    instance.set("trust proxy", 1);
  }

  // Route hạ tầng (health probe, Prometheus scrape) nằm ngoài /api/v1.
  app.setGlobalPrefix("api/v1", {
    exclude: ["health/live", "health/ready", "metrics"],
  });

  app.use(securityHeadersMiddleware);
  app.use(requestIdMiddleware);
  app.use(createHttpMetricsMiddleware(app.get(MetricsService)));

  const parsedOrigins = corsOrigins
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  app.enableCors({
    origin: parsedOrigins.length > 0 ? parsedOrigins : nodeEnv !== "production",
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key", "X-Request-Id"],
  });
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalInterceptors(
    new HttpLoggingInterceptor(),
    new ResponseEnvelopeInterceptor(),
  );
  app.useGlobalPipes(createGlobalValidationPipe());
  app.enableShutdownHooks();

  if (swaggerEnabled) {
    setupSwagger(app);
  }

  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();

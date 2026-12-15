import { successResponse, errorResponse } from '@src/common/http/swagger/response.schemas';
import {
  userResponseSchema,
  loginResponseSchema,
  refreshResponseSchema,
} from './dto/auth-response.schema';
// src/modules/identity/presentation/http/auth.controller.ts
import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { Public, RateLimit } from "@src/common/security/decorators";
import { RegisterDto } from "./dto/register.dto";
import { LoginDto } from "./dto/login.dto";
import { RefreshTokenDto } from "./dto/refresh-token.dto";
import { RegisterUserUseCase } from "../../application/use-cases/register-user.use-case";
import { LoginUseCase } from "../../application/use-cases/login.use-case";
import { RefreshTokenUseCase } from "../../application/use-cases/refresh-token.use-case";
import { LogoutUseCase } from "../../application/use-cases/logout.use-case";

@ApiTags('Identity')
@ApiResponse(errorResponse(400, 'VALIDATION_ERROR: dữ liệu đầu vào không hợp lệ.'))
@ApiResponse(errorResponse(500, 'INTERNAL_ERROR: lỗi nội bộ hệ thống.'))
@Controller("auth")
export class AuthController {
  constructor(
    private readonly registerUserUseCase: RegisterUserUseCase,
    private readonly loginUseCase: LoginUseCase,
    private readonly refreshTokenUseCase: RefreshTokenUseCase,
    private readonly logoutUseCase: LogoutUseCase,
  ) {}

  @ApiOperation({ summary: "Dang ky user moi" })
  @ApiResponse(successResponse(201, "Tao user thanh cong", userResponseSchema))
  @ApiResponse(errorResponse(400, "VALIDATION_ERROR: Du lieu khong hop le"))
  @ApiResponse(errorResponse(409, "EMAIL_EXISTS: Email da ton tai"))
  @Public() // BAT BUOC - thieu dong nay se bi AccessTokenGuard chan 401
  @RateLimit({ max: 10, windowMs: 60_000, scope: "auth" })
  @Post("register")
  @HttpCode(HttpStatus.CREATED)
  register(@Body() dto: RegisterDto) {
    // Controller CHI goi use case - khong query DB, khong kiem tra logic,
    // khong tu ky JWT o day.
    return this.registerUserUseCase.execute(dto);
  }

  @ApiOperation({ summary: "Dang nhap, nhan JWT access token va refresh token" })
  @ApiResponse(successResponse(200, "Dang nhap thanh cong", loginResponseSchema))
  @ApiResponse(errorResponse(401, "INVALID_CREDENTIALS: Email hoac mat khau khong dung"))
  @Public()
  @RateLimit({ max: 20, windowMs: 60_000, scope: "auth" })
  @Post("login")
  @HttpCode(HttpStatus.OK)
  login(@Body() dto: LoginDto) {
    return this.loginUseCase.execute(dto);
  }

  @ApiOperation({ summary: "Cap lai access token bang refresh token (rotation)" })
  @ApiResponse(successResponse(200, "Cap lai token thanh cong", refreshResponseSchema))
  @ApiResponse(errorResponse(401, "INVALID_REFRESH_TOKEN: Refresh token khong hop le hoac da het han"))
  @Public()
  @RateLimit({ max: 30, windowMs: 60_000, scope: "auth" })
  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  refresh(@Body() dto: RefreshTokenDto) {
    return this.refreshTokenUseCase.execute(dto);
  }

  @ApiOperation({ summary: "Dang xuat, thu hoi refresh token" })
  @ApiResponse(successResponse(204, "Dang xuat thanh cong"))
  @Public()
  @RateLimit({ max: 30, windowMs: 60_000, scope: "auth" })
  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Body() dto: RefreshTokenDto): Promise<void> {
    await this.logoutUseCase.execute(dto);
  }
}

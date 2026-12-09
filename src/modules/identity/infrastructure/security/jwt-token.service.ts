import { Inject, Injectable } from "@nestjs/common";
import { ConfigType } from "@nestjs/config";
import * as jwt from "jsonwebtoken";
import {
  AccessTokenPayload,
  RefreshTokenPayload,
  TokenServicePort,
} from "@src/common/security/ports";
import { UnauthorizedError } from "@src/common/domain/errors";
import { jwtConfig } from "@src/common/config";

/**
 * Implementation THAT cua TokenServicePort (interface o common/).
 * Day la file bat buoc xong SOM NHAT trong ca du an - AccessTokenGuard (dung cho
 * MOI route protected cua ca 3 module) phu thuoc vao no qua DI token TOKEN_SERVICE.
 */
@Injectable()
export class JwtTokenService implements TokenServicePort {
  constructor(
    @Inject(jwtConfig.KEY)
    private readonly config: ConfigType<typeof jwtConfig>,
  ) {}

  async signAccessToken(userId: string): Promise<string> {
    return jwt.sign(
      { sub: userId, type: "access" },
      this.config.accessSecret as string,
      {
        expiresIn: this.config.accessTtl,
        algorithm: "HS256",
      } as jwt.SignOptions,
    );
  }

  async verifyAccessToken(token: string): Promise<AccessTokenPayload> {
    try {
      const payload = jwt.verify(token, this.config.accessSecret as string) as {
        sub: string;
        type?: string;
      };
      if (payload.type === "refresh") {
        throw new UnauthorizedError("INVALID_TOKEN");
      }
      return { sub: payload.sub };
    } catch {
      // KHONG phan biet "het han" vs "sai chu ky" ra response - cung 1 loi 401 chung
      throw new UnauthorizedError("INVALID_TOKEN");
    }
  }

  async signRefreshToken(userId: string, jti: string): Promise<string> {
    return jwt.sign(
      { sub: userId, jti, type: "refresh" },
      this.config.refreshSecret as string,
      {
        expiresIn: this.config.refreshTtl,
        algorithm: "HS256",
      } as jwt.SignOptions,
    );
  }

  async verifyRefreshToken(token: string): Promise<RefreshTokenPayload> {
    try {
      const payload = jwt.verify(
        token,
        this.config.refreshSecret as string,
      ) as {
        sub: string;
        jti?: string;
        type?: string;
        exp?: number;
      };
      if (payload.type !== "refresh" || !payload.jti) {
        throw new UnauthorizedError("INVALID_REFRESH_TOKEN");
      }
      return { sub: payload.sub, jti: payload.jti, exp: payload.exp };
    } catch {
      throw new UnauthorizedError("INVALID_REFRESH_TOKEN");
    }
  }
}

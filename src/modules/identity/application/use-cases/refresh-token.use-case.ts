import { randomUUID } from "crypto";
import { UnauthorizedError } from "@src/common/domain/errors";
import type { TokenServicePort } from "@src/common/security/ports";
import type { RefreshTokenRepositoryPort } from "@src/modules/identity/application/ports";
import {
  hashRefreshToken,
  resolveRefreshTokenExpiry,
} from "@src/modules/identity/application/utils/refresh-token.util";

export interface RefreshTokenCommand {
  refreshToken: string;
}

export class RefreshTokenUseCase {
  constructor(
    private readonly refreshTokenRepository: RefreshTokenRepositoryPort,
    private readonly tokenService: TokenServicePort,
  ) {}

  async execute(command: RefreshTokenCommand) {
    if (!this.tokenService.verifyRefreshToken || !this.tokenService.signRefreshToken) {
      throw new UnauthorizedError("INVALID_REFRESH_TOKEN");
    }

    const payload = await this.tokenService.verifyRefreshToken(
      command.refreshToken,
    );
    const tokenHash = hashRefreshToken(command.refreshToken);
    const existing = await this.refreshTokenRepository.findByTokenHash(tokenHash);

    if (!existing) {
      throw new UnauthorizedError("INVALID_REFRESH_TOKEN");
    }

    const now = new Date();
    if (existing.revokedAt !== null) {
      // Reuse detection: revoke all active sessions for this user immediately.
      await this.refreshTokenRepository.revokeAllForUser(existing.userId, now);
      throw new UnauthorizedError("REFRESH_TOKEN_REUSED");
    }

    if (existing.expiresAt <= now) {
      throw new UnauthorizedError("INVALID_REFRESH_TOKEN");
    }

    await this.refreshTokenRepository.revokeById(existing.id, now);

    const newAccessToken = await this.tokenService.signAccessToken(payload.sub);
    const newJti = randomUUID();
    const newRefreshToken = await this.tokenService.signRefreshToken(
      payload.sub,
      newJti,
    );

    await this.refreshTokenRepository.create({
      userId: payload.sub,
      tokenHash: hashRefreshToken(newRefreshToken),
      expiresAt: resolveRefreshTokenExpiry(newRefreshToken),
    });

    return {
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
    };
  }
}

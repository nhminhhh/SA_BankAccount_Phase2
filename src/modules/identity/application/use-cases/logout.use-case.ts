import type { RefreshTokenRepositoryPort } from "@src/modules/identity/application/ports";
import { hashRefreshToken } from "@src/modules/identity/application/utils/refresh-token.util";

export interface LogoutCommand {
  refreshToken: string;
}

export class LogoutUseCase {
  constructor(
    private readonly refreshTokenRepository: RefreshTokenRepositoryPort,
  ) {}

  async execute(command: LogoutCommand): Promise<void> {
    const tokenHash = hashRefreshToken(command.refreshToken);
    const existing = await this.refreshTokenRepository.findByTokenHash(tokenHash);
    if (existing && existing.revokedAt === null) {
      await this.refreshTokenRepository.revokeById(existing.id, new Date());
    }
  }
}

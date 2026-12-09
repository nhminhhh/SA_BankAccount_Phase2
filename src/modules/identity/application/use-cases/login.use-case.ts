import { randomUUID } from "crypto";
import type { TokenServicePort } from "@src/common/security/ports";
import type {
  UserRepositoryPort,
  PasswordHasherPort,
  RefreshTokenRepositoryPort,
} from "@src/modules/identity/application/ports";
import { InvalidCredentialsError } from "@src/modules/identity/domain/errors";
import {
  hashRefreshToken,
  resolveRefreshTokenExpiry,
} from "@src/modules/identity/application/utils/refresh-token.util";

export interface LoginCommand {
  email: string;
  password: string;
}

const FALLBACK_DUMMY_HASH =
  "$2b$12$CwTycUXWue0Thq9StjUM0uJ8i6ByfLwqOAn9d.Xz3.dK5xj5v5x5e";

export class LoginUseCase {
  constructor(
    private readonly userRepository: UserRepositoryPort,
    private readonly passwordHasher: PasswordHasherPort,
    private readonly tokenService: TokenServicePort,
    private readonly refreshTokenRepository?: RefreshTokenRepositoryPort,
  ) {}

  async execute(dto: LoginCommand) {
    const normalizedEmail = dto.email.trim().toLowerCase();
    const user = await this.userRepository.findByEmail(normalizedEmail);

    const dummyHash =
      this.passwordHasher.getDummyHash?.() ?? FALLBACK_DUMMY_HASH;

    // QUAN TRONG: du user co ton tai hay khong, van phai throw DUNG 1 loai loi
    // giong het nhau - khong re nhanh som de tranh tiet lo "email nay co ton tai
    // trong he thong khong" qua noi dung/hanh vi loi.
    const isPasswordValid = user
      ? await this.passwordHasher.compare(dto.password, user.passwordHash)
      : await this.passwordHasher.compare(dto.password, dummyHash);

    if (!user || !isPasswordValid) {
      throw new InvalidCredentialsError();
    }

    const accessToken = await this.tokenService.signAccessToken(user.id);

    if (this.refreshTokenRepository && this.tokenService.signRefreshToken) {
      const jti = randomUUID();
      const refreshToken = await this.tokenService.signRefreshToken(user.id, jti);
      await this.refreshTokenRepository.create({
        userId: user.id,
        tokenHash: hashRefreshToken(refreshToken),
        expiresAt: resolveRefreshTokenExpiry(refreshToken),
      });

      return {
        accessToken,
        refreshToken,
        user: user.toSafeObject(),
      };
    }

    return {
      accessToken,
      user: user.toSafeObject(),
    };
  }
}

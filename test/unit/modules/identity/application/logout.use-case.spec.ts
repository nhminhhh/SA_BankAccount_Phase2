import { LogoutUseCase } from '@src/modules/identity/application/use-cases/logout.use-case';
import { RefreshTokenRepositoryPort } from '@src/modules/identity/application/ports/refresh-token.repository.port';
import { hashRefreshToken } from '@src/modules/identity/application/utils/refresh-token.util';

describe('LogoutUseCase', () => {
  let useCase: LogoutUseCase;
  let mockRepo: jest.Mocked<RefreshTokenRepositoryPort>;

  beforeEach(() => {
    mockRepo = {
      create: jest.fn(),
      findByTokenHash: jest.fn(),
      revokeById: jest.fn(),
      revokeAllForUser: jest.fn(),
    };
    useCase = new LogoutUseCase(mockRepo);
  });

  it('revoke refresh token khi token tồn tại và chưa bị thu hồi', async () => {
    const raw = 'active.refresh.token';
    mockRepo.findByTokenHash.mockResolvedValue({
      id: 'rt-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken(raw),
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null,
      createdAt: new Date(),
    });

    await useCase.execute({ refreshToken: raw });

    expect(mockRepo.revokeById).toHaveBeenCalledWith('rt-1', expect.any(Date));
  });

  it('idempotent: không lỗi khi token không tồn tại hoặc đã bị revoke', async () => {
    mockRepo.findByTokenHash.mockResolvedValue(null);

    await expect(
      useCase.execute({ refreshToken: 'unknown.token' }),
    ).resolves.toBeUndefined();
    expect(mockRepo.revokeById).not.toHaveBeenCalled();
  });
});

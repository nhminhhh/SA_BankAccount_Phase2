import { RefreshTokenUseCase } from '@src/modules/identity/application/use-cases/refresh-token.use-case';
import { RefreshTokenRepositoryPort } from '@src/modules/identity/application/ports/refresh-token.repository.port';
import { TokenServicePort } from '@src/common/security/ports/token-service.port';
import { UnauthorizedError } from '@src/common/domain/errors';
import { hashRefreshToken } from '@src/modules/identity/application/utils/refresh-token.util';

describe('RefreshTokenUseCase', () => {
  let useCase: RefreshTokenUseCase;
  let mockRepo: jest.Mocked<RefreshTokenRepositoryPort>;
  let verifyRefreshMock: jest.Mock;
  let signRefreshMock: jest.Mock;
  let signAccessMock: jest.Mock;

  beforeEach(() => {
    mockRepo = {
      create: jest.fn(),
      findByTokenHash: jest.fn(),
      revokeById: jest.fn(),
      revokeAllForUser: jest.fn(),
    };
    verifyRefreshMock = jest.fn();
    signRefreshMock = jest.fn();
    signAccessMock = jest.fn();

    const mockTokens: TokenServicePort = {
      signAccessToken: signAccessMock,
      verifyAccessToken: jest.fn(),
      signRefreshToken: signRefreshMock,
      verifyRefreshToken: verifyRefreshMock,
    };
    useCase = new RefreshTokenUseCase(mockRepo, mockTokens);
  });

  it('rotate refresh token và cấp cặp token mới khi hợp lệ', async () => {
    const raw = 'valid.refresh.token';
    verifyRefreshMock.mockResolvedValue({ sub: 'user-1', jti: 'jti-1' });
    mockRepo.findByTokenHash.mockResolvedValue({
      id: 'rt-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken(raw),
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null,
      createdAt: new Date(),
    });
    signAccessMock.mockResolvedValue('new.access.token');
    signRefreshMock.mockResolvedValue('new.refresh.token');

    const result = await useCase.execute({ refreshToken: raw });

    expect(mockRepo.revokeById).toHaveBeenCalledWith('rt-1', expect.any(Date));
    expect(mockRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        tokenHash: hashRefreshToken('new.refresh.token'),
      }),
    );
    expect(result).toEqual({
      accessToken: 'new.access.token',
      refreshToken: 'new.refresh.token',
    });
  });

  it('thu hồi toàn bộ token của user nếu phát hiện refresh token đã bị revoke được dùng lại', async () => {
    const raw = 'reused.refresh.token';
    verifyRefreshMock.mockResolvedValue({ sub: 'user-1', jti: 'jti-1' });
    mockRepo.findByTokenHash.mockResolvedValue({
      id: 'rt-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken(raw),
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: new Date(Date.now() - 10_000),
      createdAt: new Date(),
    });

    await expect(useCase.execute({ refreshToken: raw })).rejects.toThrow(
      UnauthorizedError,
    );
    expect(mockRepo.revokeAllForUser).toHaveBeenCalledWith(
      'user-1',
      expect.any(Date),
    );
    expect(mockRepo.create).not.toHaveBeenCalled();
  });

  it('ném UnauthorizedError khi refresh token hết hạn', async () => {
    const raw = 'expired.refresh.token';
    verifyRefreshMock.mockResolvedValue({ sub: 'user-1', jti: 'jti-1' });
    mockRepo.findByTokenHash.mockResolvedValue({
      id: 'rt-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken(raw),
      expiresAt: new Date(Date.now() - 1_000),
      revokedAt: null,
      createdAt: new Date(),
    });

    await expect(useCase.execute({ refreshToken: raw })).rejects.toThrow(
      UnauthorizedError,
    );
  });

  it('thu hồi toàn bộ phiên nếu revokeIfActive trả false do race condition song song', async () => {
    const raw = 'concurrent.refresh.token';
    verifyRefreshMock.mockResolvedValue({ sub: 'user-1', jti: 'jti-1' });
    mockRepo.findByTokenHash.mockResolvedValue({
      id: 'rt-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken(raw),
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: null,
      createdAt: new Date(),
    });
    mockRepo.revokeIfActive = jest.fn().mockResolvedValue(false);

    await expect(useCase.execute({ refreshToken: raw })).rejects.toThrow(
      UnauthorizedError,
    );
    expect(mockRepo.revokeIfActive).toHaveBeenCalledWith(
      'rt-1',
      expect.any(Date),
    );
    expect(mockRepo.revokeAllForUser).toHaveBeenCalledWith(
      'user-1',
      expect.any(Date),
    );
    expect(mockRepo.create).not.toHaveBeenCalled();
  });
});

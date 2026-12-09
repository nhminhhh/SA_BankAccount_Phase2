export interface AccessTokenPayload {
  sub: string; // userId
}

export interface RefreshTokenPayload {
  sub: string;
  jti: string;
  exp?: number;
}

export const TOKEN_SERVICE = Symbol("TOKEN_SERVICE");

export interface TokenServicePort {
  signAccessToken(userId: string): Promise<string>;
  verifyAccessToken(token: string): Promise<AccessTokenPayload>;
  signRefreshToken?(userId: string, jti: string): Promise<string>;
  verifyRefreshToken?(token: string): Promise<RefreshTokenPayload>;
}

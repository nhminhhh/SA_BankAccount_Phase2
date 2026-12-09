import { objectSchema, uuidSchema, dateSchema } from '@src/common/http/swagger/response.schemas';

export const userResponseSchema = objectSchema({
  id: uuidSchema,
  email: { type: 'string', format: 'email', example: 'customer@example.com' },
  fullName: { type: 'string', example: 'Nguyen Van A' },
  createAt: dateSchema,
});
export const loginResponseSchema = objectSchema({
  accessToken: { type: 'string', description: 'JWT dùng trong Authorization: Bearer <token>.' },
  refreshToken: { type: 'string', description: 'Refresh token dùng để cấp lại access token mới tại /auth/refresh.' },
  user: userResponseSchema,
});
export const refreshResponseSchema = objectSchema({
  accessToken: { type: 'string', description: 'Access token mới.' },
  refreshToken: { type: 'string', description: 'Refresh token mới (đã rotate).' },
});

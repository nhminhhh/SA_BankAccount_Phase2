import { lastValueFrom, of } from 'rxjs';
import type { CallHandler, ExecutionContext } from '@nestjs/common';
import {
  CursorPaginated,
  Paginated,
  ResponseEnvelopeInterceptor,
} from '@src/common/http/interceptors/response-envelope.interceptor';
import { successResponse } from '@src/common/http/swagger/response.schemas';

const context = {
  switchToHttp: () => ({ getRequest: () => ({ requestId: 'req-1' }) }),
} as unknown as ExecutionContext;
const handler = (value: unknown): CallHandler => ({ handle: () => of(value) });

describe('ResponseEnvelopeInterceptor + CursorPaginated', () => {
  const interceptor = new ResponseEnvelopeInterceptor();

  it('bọc CursorPaginated: data = items, pagination = {limit, nextCursor, hasMore}, KHÔNG có total/page', async () => {
    const body = await lastValueFrom(interceptor.intercept(context, handler(new CursorPaginated([{ id: 1 }], 20, 'abc', true))));
    expect(body).toEqual({
      success: true,
      data: [{ id: 1 }],
      pagination: { limit: 20, nextCursor: 'abc', hasMore: true },
      meta: { requestId: 'req-1' },
    });
  });

  it('trang cuối: nextCursor null, hasMore false', async () => {
    const body = await lastValueFrom(interceptor.intercept(context, handler(new CursorPaginated([], 5, null, false))));
    expect(body).toMatchObject({ data: [], pagination: { limit: 5, nextCursor: null, hasMore: false } });
  });

  it('Paginated (offset) vẫn giữ nguyên format cũ cho GET /accounts', async () => {
    const body = await lastValueFrom(interceptor.intercept(context, handler(new Paginated([1], 1, 20, 1))));
    expect(body).toMatchObject({ pagination: { page: 1, limit: 20, total: 1, totalPages: 1 } });
  });
});

describe('successResponse (Swagger)', () => {
  const item = { type: 'object' as const };

  it("'cursor' → schema pagination có nextCursor/hasMore, không có total", () => {
    const schema = (successResponse(200, 'ok', item, 'cursor') as any).schema;
    expect(schema.required).toContain('pagination');
    expect(Object.keys(schema.properties.pagination.properties)).toEqual(['limit', 'nextCursor', 'hasMore']);
    expect(schema.properties.pagination.properties.nextCursor.nullable).toBe(true);
    expect(schema.properties.data.type).toBe('array');
  });

  it('true (offset) giữ schema page/total như cũ', () => {
    const schema = (successResponse(200, 'ok', item, true) as any).schema;
    expect(Object.keys(schema.properties.pagination.properties)).toEqual(['page', 'limit', 'total', 'totalPages']);
  });

  it('không phân trang → không có pagination', () => {
    const schema = (successResponse(200, 'ok', item) as any).schema;
    expect(schema.properties.pagination).toBeUndefined();
  });
});

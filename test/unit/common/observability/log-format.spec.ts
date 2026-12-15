import { resolveLogFormat } from '@src/common/observability/logger.service';

describe('resolveLogFormat', () => {
  it.each([
    [{ NODE_ENV: 'production' }, 'json'],
    [{ NODE_ENV: 'development' }, 'text'],
    [{ NODE_ENV: 'test' }, 'text'],
    [{}, 'text'],
    [{ NODE_ENV: 'development', LOG_FORMAT: 'json' }, 'json'],
    [{ NODE_ENV: 'production', LOG_FORMAT: 'text' }, 'text'],
    [{ NODE_ENV: 'production', LOG_FORMAT: ' JSON ' }, 'json'],
    [{ NODE_ENV: 'production', LOG_FORMAT: '' }, 'json'],
    [{ NODE_ENV: 'development', LOG_FORMAT: 'xml' }, 'text'],
  ])('%j → %s', (env, expected) => {
    expect(resolveLogFormat(env as NodeJS.ProcessEnv)).toBe(expected);
  });
});

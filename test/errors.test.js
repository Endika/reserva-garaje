import { describe, expect, it } from 'vitest';
import { ConfigMissingError, NetworkError, SessionExpiredError } from '../src/application/errors.js';

describe('application errors', () => {
  it.each([
    ['NetworkError', NetworkError],
    ['SessionExpiredError', SessionExpiredError],
    ['ConfigMissingError', ConfigMissingError],
  ])('%s is an Error named after its class and keeps its message', (name, ErrorClass) => {
    const error = new ErrorClass('boom');
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe(name);
    expect(error.message).toBe('boom');
  });
});

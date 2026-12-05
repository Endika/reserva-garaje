import { describe, expect, it } from 'vitest';
import { ConfigMissingError, InputEndedError, NetworkError, SessionExpiredError } from '../../src/application/errors.js';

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

  it('InputEndedError is an Error named after its class with a fixed message', () => {
    const error = new InputEndedError();
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('InputEndedError');
    expect(error.message).toBe('no more input');
  });
});

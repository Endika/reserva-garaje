export class NetworkError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'NetworkError';
  }
}

export class SessionExpiredError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'SessionExpiredError';
  }
}

export class ConfigMissingError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ConfigMissingError';
  }
}

export class InputEndedError extends Error {
  constructor() {
    super('no more input');
    this.name = 'InputEndedError';
  }
}

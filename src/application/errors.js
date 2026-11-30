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

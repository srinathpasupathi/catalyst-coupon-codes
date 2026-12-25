'use strict';

// An error the caller is allowed to see. Anything else becomes a plain 500 or 503.
class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

module.exports = { AppError };

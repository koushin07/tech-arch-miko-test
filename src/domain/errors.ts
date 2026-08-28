export class InvalidArgumentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidArgumentError'
  }
}

export class ConcurrencyConflictError extends Error {
  constructor(message = 'The monitored service was modified concurrently') {
    super(message)
    this.name = 'ConcurrencyConflictError'
  }
}

export class ConcurrencyRetryExhaustedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConcurrencyRetryExhaustedError'
  }
}

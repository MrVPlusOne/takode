/**
 * Errors of requests to hosts, apart from the link manager so that code which
 * only tells them apart does not load it (and the programs it runs).
 */

/** The host could not be asked: it is offline or the link dropped before it answered. */
export class HostUnavailableError extends Error {
  constructor(hostName: string) {
    super(`Host ${hostName} is offline`);
    this.name = "HostUnavailableError";
  }
}

/** The host did not answer a request in time; it may still have carried it out. */
export class HostTimeoutError extends Error {
  constructor(hostName: string, timeoutMs: number) {
    super(`Host ${hostName} did not answer within ${timeoutMs / 1000}s`);
    this.name = "HostTimeoutError";
  }
}

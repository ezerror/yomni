/** Constructed locally from the support service's explicit prompt decision DTO. */
export class RunHookDeniedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "RunHookDeniedError";
  }
}

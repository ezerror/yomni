import { ServiceError } from "@anypal/plugin-host";

/** Revocable authority for one visible binding; a cached page has no workspace authority. */
export class PanelBinding {
  epoch = 0;
  active = true;
  private controller = new AbortController();
  capture(epoch = this.epoch) {
    this.assert(epoch);
    return { epoch, signal: this.controller.signal };
  }
  assert(epoch: number) {
    if (!this.active || epoch !== this.epoch || this.controller.signal.aborted)
      throw new ServiceError("CANCELLED", "Panel workspace binding revoked");
  }
  suspend() {
    if (!this.active) return;
    this.controller.abort(
      new ServiceError("CANCELLED", "Panel workspace binding revoked"),
    );
    this.epoch++;
    this.active = false;
  }
  resume() {
    if (this.active) return;
    this.controller = new AbortController();
    this.active = true;
  }
}

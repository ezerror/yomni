export class ProcessElapsedClock {
  private anchor = 0;
  private duration = 0;
  private running = false;

  read(duration: number, running: boolean, now: number): number {
    if (duration !== this.duration || running !== this.running) {
      this.anchor = now;
      this.duration = duration;
      this.running = running;
    }
    return Math.max(0, duration + (running ? now - this.anchor : 0));
  }
}

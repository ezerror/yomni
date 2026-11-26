export interface ReviewTarget {
  runId: string;
  path?: string;
  view?: "preview";
}
type Navigation = ReviewTarget & { sequence: number };
type State = {
  panels: number;
  active: boolean;
  navigation?: Navigation;
};

/** One shared renderer module per project; sessions remain explicitly isolated. */
export class ReviewController {
  constructor(private readonly onIdle?: () => void) {}
  private state: State = { panels: 0, active: false };
  private listeners = new Set<() => void>();
  private panels = new Map<symbol, boolean>();
  private sequence = 0;
  private opening?: Promise<unknown>;
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      this.releaseIfIdle();
    };
  };
  private releaseIfIdle() {
    queueMicrotask(() => {
      if (!this.listeners.size && !this.panels.size && !this.opening)
        this.onIdle?.();
    });
  }
  private publish(value: Partial<State>) {
    this.state = { ...this.state, ...value };
    this.listeners.forEach((listener) => listener());
  }
  mount(active: boolean) {
    const token = Symbol();
    this.panels.set(token, active);
    this.updatePanels();
    return {
      setActive: (value: boolean) => {
        if (this.panels.has(token)) {
          this.panels.set(token, value);
          this.updatePanels();
        }
      },
      dispose: () => {
        this.panels.delete(token);
        this.updatePanels();
        this.releaseIfIdle();
      },
    };
  }
  private updatePanels() {
    this.publish({
      panels: this.panels.size,
      active: [...this.panels.values()].some(Boolean),
    });
  }
  consume(sequence: number) {
    if (this.state.navigation?.sequence === sequence)
      this.publish({ navigation: undefined });
  }
  async navigate(target: ReviewTarget, open: () => Promise<unknown>) {
    const sequence = ++this.sequence;
    this.publish({ navigation: { ...target, sequence } });
    if (this.state.active) return;
    try {
      this.opening ??= Promise.resolve()
        .then(open)
        .finally(() => {
          this.opening = undefined;
          this.releaseIfIdle();
        });
      await this.opening;
    } catch (error) {
      this.consume(sequence);
      throw error;
    }
  }
}

const controllers = new Map<string, ReviewController>();
export function reviewController(key: string) {
  let controller = controllers.get(key);
  if (!controller) {
    controller = new ReviewController(() => {
      if (controllers.get(key) === controller) controllers.delete(key);
    });
    controllers.set(key, controller);
  }
  return controller;
}

/** Native layers belong to the requesting page and load declared plugin frontends. */
export interface PlatformOverlaysApi {
  open(input: {
    owner: string;
    frontend: string;
    input?: unknown;
  }): Promise<{ id: string }>;
  layout(
    id: string,
    input: {
      x: number;
      y: number;
      width: number;
      height: number;
      visible: boolean;
      focus?: boolean;
    },
  ): Promise<void>;
  setInput(id: string, input: unknown): Promise<void>;
  close(id: string): Promise<void>;
  onOutsidePointer(listener: (event: { id: string }) => void): () => void;
  onClosed(listener: (event: { id: string }) => void): () => void;
}

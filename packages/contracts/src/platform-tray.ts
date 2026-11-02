export interface PlatformTrayItem {
  readonly id?: string | undefined;
  readonly label?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly checked?: boolean | undefined;
  readonly radio?: boolean | undefined;
  readonly separator?: boolean | undefined;
  readonly submenu?: readonly PlatformTrayItem[] | undefined;
}
export interface PlatformTrayApi {
  set(input: {
    tooltip: string;
    menu: readonly PlatformTrayItem[];
  }): Promise<boolean>;
  clear(): Promise<void>;
  onActivate(listener: () => void): () => void;
  onAction(listener: (event: { id: string }) => void): () => void;
}

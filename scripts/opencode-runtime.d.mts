export function runtimeSettings(env: Record<string, string | undefined>): {
  key: string;
  password: string;
  port: number;
};

export function createShutdown(exit: (code: number) => void): {
  onCleanup(cleanup: () => Promise<void>): void;
  isStopping(): boolean;
  stop(code: number): Promise<void>;
};

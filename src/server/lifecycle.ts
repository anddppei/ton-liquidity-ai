import type { Server } from "node:http";

/**
 * Resolve only after the HTTP listener is bound. A bind failure closes the
 * already-initialized persistence runtime before the original error escapes.
 */
export async function listenWithCleanup(
  server: Server,
  port: number,
  closePersistence: () => Promise<void>,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      void closePersistence().then(
        () => reject(error),
        () => reject(error),
      );
    };
    server.once("listening", onListening);
    server.once("error", onError);
    try {
      server.listen(port);
    } catch (error) {
      server.off("listening", onListening);
      server.off("error", onError);
      void closePersistence().then(() => reject(error), () => reject(error));
    }
  });
}

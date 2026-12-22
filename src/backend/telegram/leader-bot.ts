// The one bot of the cluster, on the replica that leads (calodex_app#4899, E10).
interface Running { stop(): Promise<void> }

/**
 * Starts on `on` and stops on `off`. A stop waits for the turns in flight, and leadership can come
 * back meanwhile: the bot then starts again once the old one is down, never beside it.
 */
export function leaderBot(start: () => Running): { on(): void; off(): Promise<void> } {
  let bot: Running | null = null;
  let wanted = false;
  return {
    on() { wanted = true; bot ??= start(); },
    async off() {
      wanted = false;
      const stopping = bot;
      if (stopping === null) return;
      await stopping.stop();
      if (bot === stopping) bot = wanted ? start() : null;
    },
  };
}

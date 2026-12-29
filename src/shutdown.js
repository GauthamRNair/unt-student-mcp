import { setTimeout as sleep } from "node:timers/promises";

/** Ends the process, and any browser it opened, when the MCP client goes away. */
export function stopWithClient(session) {
  const stop = async () => {
    // Clients force the server to quit about two seconds after closing its input.
    await Promise.race([session.signOut(), sleep(1000)]);
    process.exit(0);
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.stdin.once("end", stop);
}

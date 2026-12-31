// Starts the rig's mail sink or simulated Horizon inside Docker:
//   node docker/serve.mjs mail | sim
// The rig's own entry points listen on loopback. In a container, published
// ports reach a process through the container's network interface, so these
// listen on every interface of the container; docker-compose.yml still
// publishes them on the host's loopback only.
import { relayFromEnv, startMailSink } from '../scripts/rig/mail-sink.mjs';
import { idleCloseMsFromEnv, startSimHorizon } from '../scripts/rig/sim-horizon.mjs';

const ALL_INTERFACES = '0.0.0.0';
const env = process.env;

const SERVERS = {
  mail: () =>
    startMailSink({
      host: ALL_INTERFACES,
      port: Number(env.MAIL_SINK_PORT || 24025),
      dir: env.MAIL_SINK_DIR,
      apiKey: env.RESEND_API_KEY,
      relay: relayFromEnv(env),
    }),
  sim: () =>
    startSimHorizon({
      host: ALL_INTERFACES,
      port: Number(env.SIM_HORIZON_PORT || 24080),
      stateFile: env.SIM_LEDGER_FILE,
      networkPassphrase: env.NETWORK_PASSPHRASE,
      // An empty ledger every 5 seconds, as in the rig; RIG_SIM_IDLE_CLOSES=0 turns it off.
      idleCloseMs: idleCloseMsFromEnv(env),
    }),
};

const which = process.argv[2];
if (!SERVERS[which]) {
  console.error('usage: node docker/serve.mjs mail|sim');
  process.exit(2);
}
const server = await SERVERS[which]();
console.log(`[${which}] listening on ${server.url}`);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await server.close();
    process.exit(0);
  });
}

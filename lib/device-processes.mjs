import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

const tracking = new AsyncLocalStorage();

export function withDeviceProcesses(device, attempt, work) {
  return tracking.run({ device, attempt }, work);
}

/** Whether this code runs inside a reserved Device job (withDeviceProcesses). */
export function deviceReservationActive() {
  return Boolean(tracking.getStore());
}

// The Device records an intent before the parent creates a detached process.
// A crash before the PID arrives therefore leaves the reservation blocked.
export async function beginDeviceProcess() {
  const scope = tracking.getStore();
  if (!scope) return null;
  const token = randomUUID();
  const update = async (action, pid) => scope.device.updateProcess(scope.attempt, JSON.stringify({action, token, pid}));
  await update('begin');
  return {
    launched: pid => update('launched', pid),
    finished: () => update('finished'),
  };
}

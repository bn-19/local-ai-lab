import {accountId, ownerIds, withAccount} from './personal-accounts.mjs';
import {runtimePorts,actorRuntimeURL} from './runtime-ports.mjs';
const localPorts=runtimePorts();
if(process.env.LOCAL_LAB_DEVELOPMENT_PORT_PROFILE)process.env.TERSE_ACTOR_URL=actorRuntimeURL(localPorts);
import { readFile } from "node:fs/promises";
try {
  process.env.TERSE_API_KEY ??= (
    await readFile(".local-lab/actor-secret", "utf8")
  ).trim();
} catch {}
import { createActorStub } from "terse-sdk/actors";
const stub = (name, id, methods) => {
  const raw = createActorStub(
    name,
    id,
    methods.map((name) => ({ name, result: "value" })),
  );
  return Object.fromEntries(
    methods.map((method) => [
      method,
      async (...args) => {
        for (let attempt = 0; ; attempt++) {
          try {
            return await raw[method](...args);
          } catch (e) {
            if (
              attempt >= 20 ||
              !/unavailable|restarting|fetch failed|ECONNREFUSED/i.test(
                e.message,
              )
            )
              throw e;
            await new Promise((r) => setTimeout(r, 500));
          }
        }
      },
    ]),
  );
};
const projectMethods = ['read', 'put', 'admitWelcomeInstall', 'routeJob', 'finishInstantConversation', 'updateTrend', 'forgetConversation', 'eraseAccount', 'workspaceRestore', 'turnFeedback', 'chatPins', 'chatSummary', 'memoryChange', 'archiveChange', 'improvementChange'];
const projects = new Map();
function currentProject() {
  const id = accountId();
  if (!projects.has(id)) projects.set(id, stub('Project', id, projectMethods));
  return projects.get(id);
}
export const project = Object.fromEntries(projectMethods.map(method =>
  [method, (...args) => currentProject()[method](...args)]));
export async function projectSnapshots() {
  return Promise.all(ownerIds().map(ownerId => withAccount(ownerId, async () => ({ ownerId, records: await state() }))));
}
export const device = stub("Device", "local-mac", [
  "read",
  "enqueue",
  "reserve",
  "updateProcess",
  "finish",
  "cancel",
  "reconcile",
  "forgetConversation",
  "forgetAccount",
]);
export const state = async () => JSON.parse(await project.read());
export const save = (key, value, guard) => guard
  ? project.put(key, JSON.stringify(value), JSON.stringify(guard))
  : project.put(key, JSON.stringify(value));

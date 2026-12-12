import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import { statfs } from "node:fs/promises";
import { device } from "./actors.mjs";
import { models, version, catalog } from "./model.mjs";
import { documentReaders } from "./documents.mjs";
import { relayStatus } from "./relay.mjs";
const exec = promisify(execFile);
let machine;
import {recommendModels} from "./model-catalog.mjs";
import {publicTuningTier} from "./tuning-tiers.mjs";
import {starterPick, catalogFit} from "./model-fit.mjs";
// Power source for background improvement (redesign phase 6): "ac",
// "battery" or "unknown". macOS reads pmset; Linux reads power_supply.
// Anything else, or an error, is "unknown" and improvement then waits
// unless the person allows it. Cached for 30 seconds.
// Probes time out after 2 seconds, and callers at the same moment share one.
const PROBE = { timeout: 2000 };
let power = null, powerProbe = null;
export function powerSource(options = {}) {
  const now = options.now ?? Date.now();
  if (power && now - power.checkedAt < 30000) return Promise.resolve(power);
  if (!powerProbe) powerProbe = probePower({ ...options, now }).finally(() => { powerProbe = null; });
  return powerProbe;
}
async function probePower({ platform = os.platform(), now = Date.now(), run = exec, readDir = null, readText = null } = {}) {
  let source = 'unknown';
  try {
    if (platform === 'darwin') {
      const { stdout } = await run('pmset', ['-g', 'batt'], PROBE);
      source = /'AC Power'/.test(stdout) ? 'ac' : /'Battery Power'/.test(stdout) ? 'battery' : 'unknown';
    } else if (platform === 'linux') {
      const fs = await import('node:fs/promises');
      const dir = '/sys/class/power_supply';
      const names = await (readDir || fs.readdir)(dir);
      const read = async (name, file) => String(await (readText || (target => fs.readFile(target, 'utf8')))(dir + '/' + name + '/' + file)).trim();
      let mains = null, battery = false;
      for (const name of names) {
        const type = await read(name, 'type').catch(() => '');
        if (type === 'Mains' || type === 'USB') mains = mains === true || (await read(name, 'online').catch(() => '0')) === '1';
        if (type === 'Battery') battery = true;
      }
      source = mains === true ? 'ac' : battery && mains === false ? 'battery' : 'unknown';
    }
  } catch { source = 'unknown'; }
  power = { source, checkedAt: now };
  return power;
}
// macOS reclaimable bytes (free + inactive + speculative pages), or null.
let vmProbe = null;
export function reclaimableMemoryBytes({ platform = os.platform(), run = exec } = {}) {
  if (platform !== 'darwin') return Promise.resolve(null);
  if (!vmProbe) vmProbe = (async () => {
    try {
      const { stdout } = await run('vm_stat', [], PROBE);
      const page = Number(stdout.match(/page size of (\d+) bytes/)?.[1]);
      const count = label => Number(stdout.match(new RegExp(label + ':\\s+(\\d+)'))?.[1]);
      const bytes = (count('Pages free') + count('Pages inactive') + count('Pages speculative')) * page;
      return page > 0 && Number.isSafeInteger(bytes) ? bytes : null;
    } catch { return null; }
  })().finally(() => { vmProbe = null; });
  return vmProbe;
}
/** Light machine facts for the improvement gate (no runtime probes). */
export async function machineFacts() {
  const disk = await statfs('.local-lab').catch(() => null);
  const memoryBytes = os.totalmem(), availableMemoryBytes = (await reclaimableMemoryBytes()) ?? os.freemem();
  const freeDiskBytes = disk ? disk.bavail * disk.bsize : null;
  return { memoryBytes, availableMemoryBytes, freeDiskBytes,
    memoryGB: Math.round(memoryBytes / 2 ** 30), availableMemoryGB: Math.round(availableMemoryBytes / 2 ** 30 * 10) / 10,
    freeDiskGB: freeDiskBytes === null ? null : Math.round(freeDiskBytes / 1e9), power: await powerSource(),
    platform: os.platform(), arch: os.arch() };
}
export async function health() {
  if (!machine) {
    let chip = os.cpus()[0]?.model ?? "Unknown";
    try {
      const r = await exec("system_profiler", ["SPHardwareDataType", "-json"]);
      const h = JSON.parse(r.stdout).SPHardwareDataType[0];
      chip = h.chip_type ?? chip;
    } catch {}
    const memoryBytes = os.totalmem();
    machine = {
      chip,
      memoryBytes,
      memoryGB: Math.round(memoryBytes / 2 ** 30),
      platform: os.platform(),
      arch: os.arch(),
    };
  }
  const disk = await statfs(".local-lab"),
    runtimes = {
      ollama: { ready: false },
      terse: { ready: false },
      relay: { ...relayStatus },
    };
  let installed = [];
  try {
    installed = await models();
    runtimes.ollama = { ready: true, version: await version() };
  } catch {
    runtimes.ollama.error =
      "Start project Ollama runtime with npm run runtime:ollama";
  }
  try {
    await device.read();
    runtimes.terse.ready = true;
  } catch {
    runtimes.terse.error = "Start Terse with npm run runtime:actors";
  }
  const reclaimable=await reclaimableMemoryBytes();
  const freeMemoryBytes=os.freemem(), availableMemoryBytes=reclaimable??freeMemoryBytes;
  const freeDiskBytes=disk.bavail * disk.bsize;
  const memorySource=reclaimable===null?'OS free memory; conservative fallback':'macOS vm_stat free + inactive + speculative pages; reclaimable estimate, not guaranteed allocation';
  const result={
    status:
      runtimes.ollama.ready && runtimes.terse.ready
        ? "ready"
        : "setup_required",
    machine: {
      ...machine,
      availableMemoryBytes,
      freeDiskBytes,
      freeDiskGB: Math.round(freeDiskBytes / 1e9),
      freeMemoryGB: Math.round(freeMemoryBytes / 2 ** 30 * 10) / 10,
      availableMemoryGB: Math.round(availableMemoryBytes / 2 ** 30 * 10) / 10,
      memoryNote:memorySource,
      power:(await powerSource()).source,
    },
    runtimes,
    features: { reusableTools: true, emailReplies: true, csvTrends: true, taskPlanning: true, generalConversations: true, salesConversations: true, emailConversations: true, imageConversations: true, researchConversations: true, chatFactChecks: true, tripConversations: true, turnFeedback: true, editedReplies: true, modelLifecycle: true, chatPins: true, memory: true, modelImprovement: true, chatAttachments: true, cloudCostMeter: true },
    chatDocumentReaders: await documentReaders(),
    models: installed,
    recommendation: null,
    catalog,
  };
  // What weight tuning this Mac can run (lib/tuning-tiers.mjs), for the app to show.
  result.machine.tuning=publicTuningTier(result.machine);
  result.recommendation=recommendModels({request:"General text task"},result).selected;
  // First-launch suggestion and per-model fit labels (lib/model-fit.mjs), from the same readings.
  result.starter=starterPick(result.machine,catalog,installed);
  result.catalogFit=catalogFit(result.machine,catalog,installed);
  return result;
}

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import { statfsSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { device } from "./actors.mjs";
import { models, version, catalog } from "./model.mjs";
import { documentReaders } from "./documents.mjs";
import { relayStatus } from "./relay.mjs";
const exec = promisify(execFile);
let machine;
import {recommendModels} from "./model-catalog.mjs";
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
// macOS reclaimable memory (free + inactive + speculative pages), or null.
async function readReclaimableMemoryBytes(run) {
  try {
    const { stdout } = await run('vm_stat', [], PROBE);
    const page = Number(stdout.match(/page size of (\d+) bytes/)?.[1] ?? 4096);
    const count = label => Number(stdout.match(new RegExp(label + ':\\s+(\\d+)'))?.[1] ?? 0);
    const bytes = (count('Pages free') + count('Pages inactive') + count('Pages speculative')) * page;
    return Number.isSafeInteger(bytes) && page > 0 ? bytes : null;
  } catch { return null; }
}
let vmProbe = null;
export function reclaimableMemoryGB({ platform = os.platform(), run = exec } = {}) {
  if (platform !== 'darwin') return Promise.resolve(null);
  if (!vmProbe) vmProbe = readReclaimableMemoryBytes(run).then(bytes => bytes === null ? null : bytes / 2 ** 30)
    .finally(() => { vmProbe = null; });
  return vmProbe;
}

/** A new resource sample, including when another health probe is in flight. */
async function freshTrainingResources() {
  const reclaimable = os.platform() === 'darwin' ? await readReclaimableMemoryBytes(exec) : null;
  const availableMemoryBytes = reclaimable ?? os.freemem();
  const disk = await statfs('.local-lab').catch(() => null);
  return { memoryBytes: os.totalmem(), availableMemoryBytes,
    freeDiskBytes: disk ? disk.bavail * disk.bsize : null };
}

export async function checkWeightTuningResources(message) {
  const { memoryBytes, availableMemoryBytes, freeDiskBytes } = await freshTrainingResources();
  if (!(memoryBytes >= 24 * 2 ** 30 && availableMemoryBytes >= 8 * 2 ** 30 && freeDiskBytes >= WEIGHT_TUNING_DISK_GB * 1e9))
    throw Error(message);
}
const WEIGHT_TUNING_DISK_GB = 8;

/** Read the staged run's filesystem immediately before spawning its trainer. */
export function checkWeightTuningDisk(directory, minimumGB = WEIGHT_TUNING_DISK_GB) {
  let disk;
  try {
    disk = statfsSync(directory, { bigint: true });
  } catch {
    throw Error('Could not check free disk space before tuning. Try again.');
  }
  if (disk.bavail * disk.bsize < BigInt(minimumGB * 1e9))
    throw Error(`Tuning needs ${minimumGB} GB of free disk. Free some space and try again.`);
}

/** Light machine facts for the improvement gate (no runtime probes). */
export async function machineFacts() {
  const disk = await statfs('.local-lab').catch(() => null);
  const availableMemoryGB = (await reclaimableMemoryGB()) ?? os.freemem() / 2 ** 30;
  return { memoryGB: Math.round(os.totalmem() / 2 ** 30), availableMemoryGB: Math.round(availableMemoryGB * 10) / 10,
    freeDiskGB: disk ? Math.round((disk.bavail * disk.bsize) / 1e9) : null, power: await powerSource() };
}
export async function health() {
  if (!machine) {
    let chip = os.cpus()[0]?.model ?? "Unknown";
    try {
      const r = await exec("system_profiler", ["SPHardwareDataType", "-json"]);
      const h = JSON.parse(r.stdout).SPHardwareDataType[0];
      chip = h.chip_type ?? chip;
    } catch {}
    machine = {
      chip,
      memoryGB: Math.round(os.totalmem() / 2 ** 30),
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
  const reclaimable=await reclaimableMemoryGB();
  const availableMemoryGB=reclaimable??os.freemem()/2**30;
  const memorySource=reclaimable===null?'OS free memory; conservative fallback':'macOS vm_stat free + inactive + speculative pages; reclaimable estimate, not guaranteed allocation';
  const result={
    status:
      runtimes.ollama.ready && runtimes.terse.ready
        ? "ready"
        : "setup_required",
    machine: {
      ...machine,
      freeDiskGB: Math.round((disk.bavail * disk.bsize) / 1e9),
      freeMemoryGB: Math.round((os.freemem() / 2 ** 30) * 10) / 10,
      availableMemoryGB:Math.round(availableMemoryGB*10)/10,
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
  result.recommendation=recommendModels({request:"General text task"},result).selected;
  // First-launch suggestion and per-model fit labels (lib/model-fit.mjs), from the same readings.
  result.starter=starterPick(result.machine,catalog,installed);
  result.catalogFit=catalogFit(result.machine,catalog,installed);
  return result;
}

import { element as el, number } from './dashboard.js';
import { fitBadge } from './welcome.js';

const fitLabels = new Map([
  ['fits', 'Comfortable fit estimate'],
  ['tight', 'Tight fit estimate'],
  ['too-big', 'Resource limits'],
  ['unsupported', 'Unsupported platform'],
]);
const measurement = value => Number.isFinite(value) ? number(value) + ' GB' : 'Not reported';
const availableMemory = machine => machine.availableMemoryGB ?? machine.freeMemoryGB;
const runtimeLabel = ready => ready === true ? 'Ready' : ready === false ? 'Unavailable' : 'Not reported';

export function setupStatus(candidate, machine, runtime, installed = candidate.installed) {
  if (candidate.compatible === false) return 'Incompatible for this task';
  const files = installed === true ? 'Installed' : installed === false ? 'Not installed' : 'Installation not reported';
  if (runtime?.ready !== true) return files + ' · Ollama ' + runtimeLabel(runtime?.ready).toLowerCase();
  if (candidate.compatible !== true) return files + ' · compatibility not reported';
  if (![machine.memoryGB, availableMemory(machine), machine.freeDiskGB].every(Number.isFinite))
    return files + ' · hardware readings incomplete';
  if (installed === true) return candidate.installed === true
    ? 'Ready at review · installed' : 'Installed · Ollama was ready at review';
  return installed === false ? 'Compatible · download required' : 'Compatible · installation not reported';
}

export function setupDetails(selection, { open = false, selectedInstalled } = {}) {
  const { runtime, catalogSource: source, candidates = [] } = selection;
  const machine = selection.machine ?? {};
  const facts = [
    ['Total memory', measurement(machine.memoryGB)],
    ['Available memory (estimated)', measurement(availableMemory(machine))],
    ['Free disk', measurement(machine.freeDiskGB)],
    ['Ollama', runtimeLabel(runtime?.ready)],
  ];
  const readings = el('dl', {}, facts.flatMap(([label, value]) => [el('dt', {}, label), el('dd', {}, value)]));
  const details = el('details', { class: 'setup-details', open }, el('summary', {}, 'Setup details'),
    el('h3', {}, 'This Mac at review'), readings);
  for (const candidate of candidates) {
    const isSelected = candidate.id === selection.selected?.id && candidate.digest === selection.selected?.digest;
    const installed = isSelected ? selectedInstalled : candidate.installed;
    const blockers = candidate.compatible === false && Array.isArray(candidate.reasons)
      ? [...new Set(candidate.reasons.filter(reason => typeof reason === 'string' && reason.trim()))] : [];
    const label = fitLabels.get(candidate.fit);
    const fit = label ? fitBadge({ fit: candidate.fit, label }) : null;
    details.append(el('section', { class: 'setup-candidate' },
      el('h3', {}, candidate.name || candidate.id),
      el('p', {}, setupStatus(candidate, machine, runtime, installed)),
      blockers.length ? el('ul', {}, blockers.map(reason => el('li', {}, reason))) : null,
      fit ? el('p', {}, fit, !blockers.length && candidate.fitReason ? ' ' + candidate.fitReason : null) : null,
      candidate.tuning ? el('p', {}, candidate.tuning) : null));
  }
  const shared = source?.kind === 'supabase' && source.status === 'synced' && Number.isFinite(source.checkedAt);
  details.append(el('p', {}, shared ? 'Shared catalog · successful read' : 'Built-in catalog'),
    selection.selectionBasis ? el('p', {}, selection.selectionBasis) : null);
  return details;
}

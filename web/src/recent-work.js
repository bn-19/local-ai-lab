import { element as el } from './dashboard.js';
import { conversationTitle } from './conversation.js';

function recentItem(task, tools) {
  const report = task.kind === 'trend' && task.trendResult;
  if (report) {
    return {
      title: report.definition?.metricLabel ? report.definition.metricLabel + ' by month' : task.request || 'Monthly report',
      detail: report.datasetName,
      at: report.completedAt ?? task.createdAt,
      reuse: tools.filter(tool => tool.id === report.reusedToolId ||
        (tool.sourceTaskId === task.id && tool.sourceResultJobId === report.jobId)),
    };
  }
  if (task.kind === 'conversation') {
    const last = task.turns?.at(-1);
    return { title: task.request || last?.request || 'New ' + conversationTitle(task.recipeKind).toLowerCase(), detail: conversationTitle(task.recipeKind),
      at: last?.at ?? task.createdAt };
  }
  const detail = task.documentResult ? 'Document' : task.textResult ? 'Local answer'
    : task.toolResult ? 'Reusable tool' : task.dashboard ? 'Dashboard' : null;
  if (detail) return { title: task.request || detail, detail, at: task.completedAt ?? task.createdAt };
}

export function recentWorkView({ onOpen, onReuse }) {
  const list = el('ul', {});
  const element = el('section', { class: 'recent-work', hidden: true, 'aria-label': 'Recent work' },
    el('h2', {}, 'Recent work'), list);
  let lastKey;
  function update({ tasks = [], trendTools = [] }) {
    const rows = [];
    for (const task of tasks) {
      const item = recentItem(task, trendTools);
      if (item) rows.push({ id: task.id, ...item });
    }
    const recent = rows.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, 3);
    const key = JSON.stringify(recent.map(row => [row.id, row.title, row.detail,
      row.reuse?.map(tool => [tool.id, tool.rangeMode])]));
    if (key === lastKey) return;
    lastKey = key;
    list.replaceChildren(...recent.map(row => {
      const open = el('button', { type: 'button', class: 'recent-work-link', onClick: () => onOpen(row.id) },
        el('strong', {}, row.title), el('small', {}, row.detail));
      const actions = (row.reuse || []).map(tool => {
        const dates = tool.rangeMode === 'file' ? 'Use dates from the new CSV' : 'Use the saved dates';
        return el('button', { type: 'button', class: 'secondary', title: dates, onClick: () => onReuse(tool) },
          row.reuse.length === 1 ? 'Use with a new CSV' : dates);
      });
      return el('li', {}, open, ...actions);
    }));
    element.hidden = !recent.length;
  }
  return { element, update };
}

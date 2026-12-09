import { element as el } from './dashboard.js';

// Only the account-scoped snapshot is searched. Never read another account,
// browser storage, or model memory to construct chat history.
export function chatHistory({ newButton, onOpen }) {
  const search = el('input', { type:'search', placeholder:'Search chats', 'aria-label':'Search chats' });
  const list = el('ul', { class:'chat-history-list', 'aria-label':'Chats' });
  const empty = el('p', { class:'chat-history-empty' }, 'Your chats will appear here.');
  const element = el('nav', { class:'chat-history', 'aria-label':'Chat navigation' },
    newButton, el('label', { class:'sr-only', for:'chat-history-search' }, 'Search chats'), search,
    el('h2', {}, 'Chats'), list, empty, el('p', {class:'chat-history-note'}, 'Saved on this Mac'));
  search.id = 'chat-history-search';
  const nodes = new Map();
  let rows = [], selected = null;
  function render() {
    const query = search.value.trim().toLocaleLowerCase();
    const visible = rows.filter(row => !query || row.search.includes(query));
    const keep = new Set(visible.map(row => row.id));
    for (const [id, node] of nodes) if (!keep.has(id)) { node.remove(); nodes.delete(id); }
    for (let index = 0; index < visible.length; index++) {
      const row = visible[index];
      let node = nodes.get(row.id);
      if (!node) {
        const title = el('span', {class:'chat-history-title'});
        const status = el('small', {class:'chat-history-status'});
        const button = el('button', {type:'button', 'data-chat-id':row.id, onClick:()=>onOpen(row.id)}, title, status);
        node = el('li', {}, button); nodes.set(row.id, node);
      }
      const button = node.firstElementChild;
      const title = button.firstElementChild, status = button.lastElementChild;
      if (title.textContent !== row.title) title.textContent = row.title;
      if (status.textContent !== row.status) status.textContent = row.status;
      button.setAttribute('aria-label', row.title + ' · ' + row.status);
      if (selected === row.id) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
      button.dataset.status = row.state;
      if (list.children[index] !== node) list.insertBefore(node, list.children[index] || null);
    }
    empty.hidden = visible.length > 0;
    empty.textContent = query ? 'No chats match your search.' : 'Your chats will appear here.';
  }
  search.addEventListener('input', render);
  function update(snapshot = {}, current, submissions = []) {
    selected = current;
    const jobs = new Map();
    for (const job of snapshot.jobs || []) if (job.kind === 'conversation-turn') {
      const previous = jobs.get(job.taskId);
      if (!previous || (job.createdAt || 0) >= (previous.createdAt || 0)) jobs.set(job.taskId, job);
    }
    const records = new Map((snapshot.tasks || []).filter(task=>task.kind === 'conversation').map(task=>[task.id,task]));
    for (const item of submissions) if (!records.has(item.id)) records.set(item.id, {
      id:item.id, request:item.payload.request, createdAt:item.createdAt, turns:[],
    });
    rows = [...records.values()].map(task => {
      const submission = submissions.find(item=>item.id === task.id);
      const job = jobs.get(task.id);
      const state = submission?.state || job?.status || task.status || 'ready';
      const status = {sending:'Sending…', unknown:'Check submission', queued:'Queued', running:'Replying…',
        failed:'Failed', cancelled:'Stopped', interrupted:'Interrupted', ready:'Saved'}[state] || 'Saved';
      const title = task.request || task.turns?.[0]?.request || 'New chat';
      const text = (task.turns || []).map(turn=>[turn.request,turn.answer?.text].filter(Boolean).join(' ')).join(' ');
      return {id:task.id, title, status, state, search:(title+' '+text).toLocaleLowerCase(),
        at:Math.max(task.createdAt || 0, task.turns?.at(-1)?.at || 0, job?.createdAt || 0, submission?.createdAt || 0)};
    }).sort((a,b)=>b.at-a.at || a.id.localeCompare(b.id));
    render();
  }
  function reset() { search.value = ''; update({}); }
  return {element, update, reset};
}

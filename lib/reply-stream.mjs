// Streaming replies. Ollama sends a plain-text chat reply as NDJSON; the text
// grows in place in the chat while the Device job runs. What the person sees
// while it streams is a preview only: the saved reply is still the full
// response, validated and post-processed exactly as before.
//
// The preview lives in this process's memory, never in the durable job record,
// so private chats leave no partial text behind and a restart mid-reply shows
// the interrupted job, not half an answer.

const decoderOptions = { fatal: false };
const maxLineBytes = 1024 * 1024;

// One JSON value per line. Chunks can split a line, or a multi-byte character,
// anywhere. Blank lines are skipped; a line that is not JSON is an error,
// because skipping it would silently drop part of the reply.
export async function* ndjsonValues(body) {
  const decoder = new TextDecoder('utf-8', decoderOptions);
  let buffered = '';
  const parse = line => {
    try { return JSON.parse(line); }
    catch { throw Error('The local model returned an unreadable response. Retry the request.'); }
  };
  for await (const chunk of body) {
    buffered += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let end;
    while ((end = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, end).trim();
      buffered = buffered.slice(end + 1);
      if (line) yield parse(line);
    }
    if (buffered.length > maxLineBytes) throw Error('The local model returned an unreadable response. Retry the request.');
  }
  buffered += decoder.decode();
  if (buffered.trim()) yield parse(buffered.trim());
}

// Reads an Ollama /api/chat stream. Returns the same shape as the
// non-streaming response (message.content is the whole reply), so callers
// validate and save exactly what they did before.
export async function readChatStream(body, onText) {
  let content = '';
  const show = (text, done) => { try { onText?.(text, { done }); } catch { /* A preview must not stop the reply. */ } };
  for await (const item of ndjsonValues(body)) {
    if (item?.error) throw Error(String(item.error));
    const piece = item?.message?.content;
    if (typeof piece === 'string' && piece) {
      content += piece;
      show(content, false);
    }
    if (item?.done === true) {
      show(content, true);
      return { ...item, message: { ...item.message, role: item.message?.role ?? 'assistant', content } };
    }
  }
  throw Error('The local model did not finish its response (stream ended).');
}

// Live previews by job ID. Only conversation turns publish one.
const live = new Map();

export function liveReply(jobId) {
  return live.get(jobId) ?? null;
}

// Adds `live` to a running job that has a preview. Other jobs are unchanged.
export function withLiveReply(job) {
  const preview = job?.status === 'running' ? live.get(job.id) : null;
  return preview ? { ...job, live: { ...preview } } : job;
}

// Throttled, size-bounded publisher for one job. push() takes the whole text
// so far; at most one update per interval reaches the shared preview, and the
// newest text is always the one published. clear() removes the preview at
// once (the reply was saved, failed or was stopped).
export function liveReplyPublisher(jobId, { intervalMs = 200, maxChars = 12000, now = Date.now,
  schedule = setTimeout, cancel = clearTimeout } = {}) {
  let latest = null, last = -Infinity, timer = null, closed = false;
  const publish = () => {
    timer = null;
    if (closed || !latest) return;
    last = now();
    const truncated = latest.text.length > maxChars;
    live.set(jobId, { text: truncated ? latest.text.slice(0, maxChars) : latest.text, truncated, done: latest.done, updatedAt: last });
  };
  return {
    push(text, { done = false } = {}) {
      if (closed || typeof text !== 'string') return;
      latest = { text, done: Boolean(done) };
      // The end of one generation is shown at once, so the person never
      // waits on a throttle for the last words.
      if (done || now() - last >= intervalMs) { if (timer) cancel(timer); publish(); }
      else if (!timer) timer = schedule(publish, Math.max(0, intervalMs - (now() - last)));
    },
    clear() {
      if (timer) cancel(timer);
      timer = null; latest = null;
      live.delete(jobId);
    },
    close() {
      this.clear();
      closed = true;
    },
  };
}

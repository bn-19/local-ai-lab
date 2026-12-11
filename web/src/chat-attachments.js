// Files a person can attach to an everyday chat (docs/DOCUMENT_INPUTS.md).
// Shared by the composer (web/src/conversation.js) and the companion
// (lib/chat-attachments.mjs), so the chip and the server refuse the same
// files with the same words. CSV keeps its own analytics path.

// The companion's document upload limit (lib/documents.mjs documentLimit).
export const DOCUMENT_LIMIT_BYTES = 10 * 1024 * 1024;

// Read as UTF-8 text by the existing document reader. Nothing is executed.
export const TEXT_EXTENSIONS = Object.freeze([
  '.txt', '.md', '.markdown', '.rst', '.tex', '.log',
  '.json', '.jsonl', '.yaml', '.yml', '.toml', '.ini', '.cfg', '.conf', '.xml', '.html', '.htm', '.css', '.scss', '.tsv',
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.vue', '.svelte',
  '.py', '.ipynb', '.rb', '.go', '.rs', '.java', '.kt', '.kts', '.scala', '.swift', '.m', '.mm',
  '.c', '.h', '.cc', '.cpp', '.hpp', '.cs', '.php', '.pl', '.lua', '.r', '.dart', '.sql', '.graphql',
  '.sh', '.bash', '.zsh', '.fish', '.ps1', '.gradle',
]);
// Extracted by the existing fixed PDF/Word reader (scripts/extract-document.py).
export const DOCUMENT_EXTENSIONS = Object.freeze(['.pdf', '.docx']);
// Common source files that have no extension.
export const TEXT_NAMES = Object.freeze(['makefile', 'dockerfile', 'gemfile', 'rakefile', 'procfile', 'readme', 'license']);

export function chatFileAccept(readers = {}, csv = true) {
  return [...(csv ? ['.csv', 'text/csv'] : []), ...TEXT_EXTENSIONS,
    ...DOCUMENT_EXTENSIONS.filter(extension => readers[extension.slice(1)] === true)].join(',');
}
export const CHAT_FILE_ACCEPT = chatFileAccept({ pdf: true, docx: true });
export const UNSUPPORTED_FILE = 'This chat reads text and code files, PDFs, Word (.docx) documents and CSV files. Images, audio, video and other formats aren’t supported by the local text model.';

const extensionOf = name => {
  const base = String(name || '').split(/[\\/]/).pop().toLowerCase();
  const dot = base.lastIndexOf('.');
  return { base, extension: dot > 0 ? base.slice(dot) : '' };
};

/** 'csv', 'document' (text, code, PDF or Word) or null for a file chat cannot read. */
export function chatFileKind(name) {
  const { base, extension } = extensionOf(name);
  if (extension === '.csv') return 'csv';
  if (TEXT_EXTENSIONS.includes(extension) || DOCUMENT_EXTENSIONS.includes(extension)) return 'document';
  if (!extension && TEXT_NAMES.includes(base)) return 'document';
  return null;
}

/** The honest reason a non-CSV file cannot be attached, or null when it can. */
export function attachmentProblem(name, size, readers) {
  if (chatFileKind(name) !== 'document') return UNSUPPORTED_FILE;
  const { extension } = extensionOf(name);
  if (readers && DOCUMENT_EXTENSIONS.includes(extension) && readers[extension.slice(1)] !== true)
    return extension === '.pdf' ? 'The PDF reader is unavailable on this Mac. Attach a text export instead.'
      : 'The Word reader is unavailable on this Mac. Attach a text export instead.';
  if (size === 0) return 'This file is empty.';
  if (Number.isFinite(size) && size > DOCUMENT_LIMIT_BYTES) return 'This file is larger than 10 MB, the most a chat can read from one document on this Mac.';
  return null;
}

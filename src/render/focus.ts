export interface FocusItem {
  level: 'good' | 'warn' | 'bad' | 'info';
  text: string;
  t?: number;
  summary?: boolean;
}

/**
 * Hinweise so anzeigen, dass man beim nächsten Versuch nur auf eine Sache achten muss:
 * der wichtigste groß, alle weiteren eingeklappt.
 */
export function focusHtml(items: FocusItem[]): string {
  const rest = [...items];
  const take = (test: (f: FocusItem) => boolean) => {
    const i = rest.findIndex(test);
    return i < 0 ? undefined : rest.splice(i, 1)[0];
  };
  const summary = take((f) => !!f.summary);
  const main = take((f) => f.level === 'bad' && !f.summary) ?? take((f) => f.level === 'warn') ?? take((f) => f.level === 'good');
  return `
    ${summary ? `<ul class="feedback">${li(summary)}</ul>` : ''}
    ${
      main
        ? `<div class="focus ${main.level}"><span>${main.level === 'good' ? 'Well done' : 'Focus on this next time'}</span><p>${esc(main.text)}${jump(main)}</p></div>`
        : ''
    }
    ${
      rest.length
        ? `<details class="more"><summary>${rest.length} more ${rest.length === 1 ? 'note' : 'notes'} for later</summary><ul class="feedback">${rest
            .map(li)
            .join('')}</ul></details>`
        : ''
    }`;
}

const li = (f: FocusItem) => `<li class="${f.level}">${esc(f.text)}${jump(f)}</li>`;
const jump = (f: FocusItem) => (f.t !== undefined ? ` <button type="button" class="jump" data-t="${f.t}">▶ show</button>` : '');

export function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

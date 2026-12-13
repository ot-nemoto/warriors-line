/**
 * セグメントボタン（全選択肢を横に並べ、選んだものを強調する選択欄。#108）。
 * 編成の画面と、個性の見本で同じものを使う（#155）。見た目は style.css の .segmented。
 */

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

/** セグメントボタンの 1 つの選択肢 */
export interface Segment { value: string; label: string; title?: string; isDefault?: boolean }

/**
 * セグメントボタンの HTML。field は、押したボタンの data-field に入れる項目名。labelId は、項目名の要素の id。
 * 値がそろっていないとき（current が undefined）は、どれも選ばず「部隊ごとに異なる」と添える。
 * disabled なら、どのボタンも押せない
 */
export function segmented(labelId: string, field: string, entries: Segment[], current: string | undefined, { disabled = false } = {}): string {
  const buttons = entries.map(({ value, label, title, isDefault }, index) => {
    const checked = value === current;
    const focusable = checked || (current === undefined && index === 0);
    return `<button type="button" role="radio" class="segment${isDefault ? ' is-default' : ''}"
      data-field="${esc(field)}" data-value="${esc(value)}" aria-checked="${checked}" tabindex="${focusable ? 0 : -1}"
      ${title ? `title="${esc(title)}"` : ''}${disabled ? ' disabled' : ''}>${esc(label)}</button>`;
  }).join('');
  // 値がそろっていないことは、スクリーンリーダーにも伝える（aria-describedby）
  const mixed = current === undefined;
  return `<div class="segmented" role="radiogroup" aria-labelledby="${labelId}"${mixed ? ` aria-describedby="${labelId}-mixed"` : ''}${disabled ? ' aria-disabled="true"' : ''}>${buttons}</div>
    ${mixed ? `<span class="small segment-mixed" id="${labelId}-mixed">部隊ごとに異なる</span>` : ''}`;
}

/**
 * container の中のセグメントボタンを、矢印キーで前後の選択肢へ移って選べるようにする（ラジオボタンと同じ）。
 * select は、移った先のボタンの項目名と値を受け取って選ぶ
 */
export function enableSegmentKeys(container: HTMLElement, select: (field: string, value: string) => void): void {
  container.addEventListener('keydown', (ev) => {
    const segment = (ev.target as HTMLElement).closest<HTMLButtonElement>('[data-field][data-value]');
    // Alt＋← などのブラウザの操作は、そのままにする
    if (!segment || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const step = ({ ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 } as Record<string, number>)[ev.key];
    if (step === undefined) return;
    ev.preventDefault();
    const siblings = [...segment.parentElement!.querySelectorAll<HTMLButtonElement>('[data-value]:not(:disabled)')];
    if (!siblings.length) return;
    const next = siblings[(siblings.indexOf(segment) + step + siblings.length) % siblings.length];
    select(next.dataset.field!, next.dataset.value!);
  });
}

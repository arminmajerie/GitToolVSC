import type { JSX } from 'solid-js';

const ICONS: Record<string, string> = {
  chevronRight: '<path d="M6 4l4 4-4 4"/>',
  chevronDown: '<path d="M4 6l4 4 4-4"/>',
  left: '<path d="M10 3L5 8l5 5"/>',
  right: '<path d="M6 3l5 5-5 5"/>',
  folder: '<path d="M1.5 3.5h4.5l1.5 1.5h7v8.5h-13z"/>',
  file: '<path d="M3.5 1.5h6l3 3v10h-9z"/><path d="M9.5 1.5v3h3"/>',
  star: '<path fill="currentColor" stroke="none" d="M8 1.2l2 4.2 4.6.6-3.4 3.2.9 4.6L8 11.5l-4.1 2.3.9-4.6L1.4 6l4.6-.6z"/>',
  starOutline: '<path d="M8 1.8l1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.2l-3.7 2.1.8-4.2L2 6.2l4.2-.5z"/>',
  branch: '<circle cx="5" cy="3.5" r="1.5"/><circle cx="5" cy="12.5" r="1.5"/><circle cx="11" cy="4.5" r="1.5"/><path d="M5 5v6M11 6c0 3-6 2-6 5"/>',
  current: '<path d="M2 8.5V3h5.5l7 7-5.5 5.5z"/><circle cx="5" cy="5.8" r="1"/>',
  tag: '<path d="M2 2h5.5l7 7-5.5 5.5-7-7z"/><circle cx="5" cy="5" r="1"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  minus: '<path d="M3 8h10"/>',
  update: '<path d="M12 4L4.5 11.5M4 6v6h6"/>',
  fetch: '<path d="M12 2.5L5.5 9M5 4.5v5h5M3 14h10"/>',
  trash: '<path d="M2.5 4h11M6 4V2.5h4V4M4 4l.8 10h6.4L12 4"/>',
  compare: '<path d="M2 5h11l-3-3M14 11H3l3 3"/>',
  locate: '<circle cx="8" cy="8" r="4.5"/><circle cx="8" cy="8" r="1.2"/><path d="M8 1v2.5M8 12.5V15M1 8h2.5M12.5 8H15"/>',
  group: '<path d="M1.5 3h4l1.5 1.5h7.5V13h-13z"/><path d="M5 8h6M5 10.5h4"/>',
  expand: '<path d="M4.5 6L8 2.5 11.5 6M4.5 10L8 13.5 11.5 10"/>',
  collapse: '<path d="M4.5 2.5L8 6l3.5-3.5M4.5 13.5L8 10l3.5 3.5"/>',
  refresh: '<path d="M13.5 8A5.5 5.5 0 1 1 11.8 4"/><path d="M13 1.5V5H9.5"/>',
  eye: '<path d="M1 8s2.5-5 7-5 7 5 7 5-2.5 5-7 5-7-5-7-5z"/><circle cx="8" cy="8" r="2"/>',
  cherry: '<circle cx="4.5" cy="11.5" r="2.5"/><circle cx="11.5" cy="11.5" r="2.5"/><path d="M4.5 9C5.5 5.5 8 3 12.5 1.5M11.5 9c0-3 .5-5 1-7.5"/>',
  search: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14.5 14.5"/>',
  history: '<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/>',
  rollback: '<path d="M2.5 2.5V6.5H6.5"/><path d="M3 6.5A5.5 5.5 0 1 1 4.5 12.5"/>',
  diff: '<path d="M5 2v7M1.5 5.5h7M2 13h7M10.5 3h4v10h-4"/>',
  check: '<path d="M3 8.5l3 3 7-7"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
  repo: '<path d="M3 13V3.5A1.5 1.5 0 0 1 4.5 2H13v9H4.5A1.5 1.5 0 0 0 3 12.5 1.5 1.5 0 0 0 4.5 14H13"/>',
  shelve: '<path d="M1.5 3h13v3h-13zM2.5 6v7.5h11V6M6 9h4"/>',
  upload: '<path d="M8 13V3M4 7l4-4 4 4M3 14.5h10"/>',
  changes: '<path d="M3 2.5h7l3 3v8H3z"/><path d="M6 8h4M8 6v4"/>',
  open: '<path d="M9 2.5h4.5V7M13.5 2.5L7 9M11 9.5v4H2.5V5h4"/>'
};

export function Icon(props: { name: string; class?: string }): JSX.Element {
  return <svg viewBox="0 0 16 16" class={'icon' + (props.class ? ' ' + props.class : '')} innerHTML={ICONS[props.name] || ''} />;
}

export interface TButtonProps {
  icon?: string;
  title: string;
  onClick: (event: MouseEvent) => void;
  active?: boolean;
  disabled?: boolean;
  class?: string;
  label?: string;
}

/** Toolbar icon button. */
export function TButton(props: TButtonProps): JSX.Element {
  return (
    <button
      class={'tbtn' + (props.active ? ' active' : '') + (props.class ? ' ' + props.class : '')}
      title={props.title}
      aria-label={props.title}
      disabled={props.disabled}
      onClick={event => props.onClick(event)}
    >
      {props.icon ? <Icon name={props.icon} /> : null}
      {props.label}
    </button>
  );
}

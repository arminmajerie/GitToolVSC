import { LayoutPriority, Orientation, SplitviewSolid, type ISplitviewPanelProps, type SplitviewApi } from '@arminmajerie/dockview-solid';
import { createEffect, getOwner, onCleanup, runWithOwner, type JSX } from 'solid-js';
import '@arminmajerie/dockview-solid/styles/dockview.css';

export interface SplitPane {
  id: string;
  content: () => JSX.Element;
  /** Initial size in pixels; panes without a size share the remaining space. */
  size?: number;
  minimumSize?: number;
  maximumSize?: number;
  /** Panes with priority 'high' take up the space when the container resizes. */
  priority?: 'low' | 'normal' | 'high';
  visible?: () => boolean;
}

export interface SplitProps {
  orientation: 'horizontal' | 'vertical';
  panes: SplitPane[];
  class?: string;
  /** Called with the pane sizes after the user dragged a sash. */
  onResize?: (sizes: Record<string, number>) => void;
}

const PRIORITY = { low: LayoutPriority.Low, normal: LayoutPriority.Normal, high: LayoutPriority.High };

const components = {
  pane: (props: ISplitviewPanelProps) => <div class="split-pane">{(props.params.content as () => JSX.Element)()}</div>
};

/** Resizable panes built on the dockview splitview. */
export function Split(props: SplitProps): JSX.Element {
  const owner = getOwner();
  const vertical = props.orientation === 'vertical';
  let host: HTMLDivElement | undefined;
  let api: SplitviewApi | undefined;

  const sizes = () => {
    const out: Record<string, number> = {};
    for (const pane of props.panes) {
      const panel = api?.getPanel(pane.id);
      if (panel && panel.api.isVisible) out[pane.id] = Math.round(vertical ? panel.api.height : panel.api.width);
    }
    return out;
  };

  const onReady = (event: { api: SplitviewApi }) => {
    api = event.api;
    const total = vertical ? api.height : api.width;
    const fixed = props.panes.reduce((sum, pane) => sum + (pane.size ?? 0), 0);
    const flexible = props.panes.filter(pane => pane.size === undefined).length || 1;
    const rest = Math.max(0, total - fixed) / flexible;
    for (const pane of props.panes) {
      api.addPanel({
        id: pane.id,
        component: 'pane',
        params: { content: pane.content },
        size: Math.max(pane.minimumSize ?? 0, pane.size ?? rest),
        minimumSize: pane.minimumSize,
        maximumSize: pane.maximumSize,
        priority: PRIORITY[pane.priority ?? 'normal'],
        skipLayout: true
      });
    }
    // Lay out once with every pane present so earlier panes do not absorb the free space.
    api.layout(api.width, api.height);
    runWithOwner(owner, () => {
      for (const pane of props.panes) {
        const visible = pane.visible;
        if (visible) createEffect(() => api?.getPanel(pane.id)?.api.setVisible(visible()));
      }
    });
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!(event.target instanceof Element) || !event.target.closest('.dv-sash')) return;
    if (event.target.closest('.gt-split-host') !== host) return;
    const up = () => {
      window.removeEventListener('pointerup', up, true);
      props.onResize?.(sizes());
    };
    window.addEventListener('pointerup', up, true);
  };
  onCleanup(() => host?.removeEventListener('pointerdown', onPointerDown, true));

  return (
    <div class={'gt-split-host' + (props.class ? ' ' + props.class : '')} ref={el => { host = el; el.addEventListener('pointerdown', onPointerDown, true); }}>
      <SplitviewSolid
        class={'gt-split ' + (vertical ? 'gt-split-vertical' : 'gt-split-horizontal')}
        orientation={vertical ? Orientation.VERTICAL : Orientation.HORIZONTAL}
        proportionalLayout={false}
        components={components}
        onReady={onReady}
      />
    </div>
  );
}

import { draggable } from '@arminmajerie/pragmatic-drag-and-drop/element/adapter';
import { disableNativeDragPreview } from '@arminmajerie/pragmatic-drag-and-drop/element/disable-native-drag-preview';
import { preventUnhandled } from '@arminmajerie/pragmatic-drag-and-drop/prevent-unhandled';

export interface ResizeDragOptions {
  /** Called when the drag starts; returns the start size. */
  start: () => number;
  /** Receives the new size computed from the pointer delta. */
  move: (size: number) => void;
  done: () => void;
  /** 1 grows with the pointer moving right, -1 with the pointer moving left. */
  direction: 1 | -1;
  min: number;
}

/** Turns `handle` into a horizontal resize handle using pragmatic drag and drop. */
export function resizeDrag(handle: HTMLElement, options: ResizeDragOptions): () => void {
  let startSize = 0;
  const apply = (location: { current: { input: { clientX: number } }; initial: { input: { clientX: number } } }) => {
    const delta = (location.current.input.clientX - location.initial.input.clientX) * options.direction;
    options.move(Math.round(Math.max(options.min, startSize + delta)));
  };
  return draggable({
    element: handle,
    getInitialData: () => ({ type: 'gt-resize' }),
    onGenerateDragPreview: ({ nativeSetDragImage }) => {
      disableNativeDragPreview({ nativeSetDragImage });
      preventUnhandled.start();
    },
    onDragStart: () => {
      startSize = options.start();
      document.body.classList.add('resizing-col');
    },
    onDrag: ({ location }) => apply(location),
    onDrop: ({ location }) => {
      apply(location);
      preventUnhandled.stop();
      document.body.classList.remove('resizing-col');
      options.done();
    }
  });
}

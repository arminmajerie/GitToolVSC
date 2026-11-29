import { For, type JSX } from 'solid-js';
import { Icon } from './Icon';
import { isDir, type DirNode, type FileEntry, type TreeNode } from './util';
import { vsCtx } from './vscode';

export interface TreeOptions {
  collapsed: () => Set<string>;
  toggle: (key: string) => void;
  /** Renders a file row; the row should apply `indent(depth)` as its style. */
  renderFile: (file: FileEntry, depth: number) => JSX.Element;
  dirCtx?: (node: DirNode) => Record<string, unknown>;
  renderDirLead?: (node: DirNode) => JSX.Element;
  renderDirActions?: (node: DirNode) => JSX.Element;
}

export function indent(depth: number): JSX.CSSProperties {
  return { 'padding-left': depth * 14 + 4 + 'px' };
}

export function Tree(props: { nodes: TreeNode[]; depth: number; options: TreeOptions }): JSX.Element {
  return (
    <For each={props.nodes}>
      {node => isDir(node) ? <DirRow node={node} depth={props.depth} options={props.options} /> : props.options.renderFile(node.file, props.depth)}
    </For>
  );
}

function DirRow(props: { node: DirNode; depth: number; options: TreeOptions }): JSX.Element {
  const collapsed = () => props.options.collapsed().has(props.node.key);
  return (
    <>
      <div
        class="tree-row dir"
        title={props.node.key}
        style={indent(props.depth)}
        data-vscode-context={vsCtx(props.options.dirCtx?.(props.node))}
        onClick={() => props.options.toggle(props.node.key)}
      >
        <span class="twisty"><Icon name={collapsed() ? 'chevronRight' : 'chevronDown'} /></span>
        {props.options.renderDirLead?.(props.node)}
        <Icon name="folder" class="ic-folder" />
        <span class="name">{props.node.dir}</span>
        <span class="dim">{`${props.node.count} file${props.node.count === 1 ? '' : 's'}`}</span>
        <span class="spacer" />
        {props.options.renderDirActions?.(props.node)}
      </div>
      {!collapsed() ? <Tree nodes={props.node.children} depth={props.depth + 1} options={props.options} /> : null}
    </>
  );
}

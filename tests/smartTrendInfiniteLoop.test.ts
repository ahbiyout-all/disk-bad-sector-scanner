import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { createRoot } from 'react-dom/client';
import type { DiskDrive, ScanTelemetry } from '../src/types';
import { SmartAttributeTrendChart } from '../src/components/SmartAttributeTrendChart';
import { HealthSummaryDashboard } from '../src/components/HealthSummaryDashboard';

class MiniEventTarget {
  private listeners = new Map<string, Set<(ev: unknown) => void>>();
  addEventListener(type: string, fn: (ev: unknown) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent() {
    return true;
  }
}

class MiniNode extends MiniEventTarget {
  nodeType: number;
  tagName: string;
  nodeName: string;
  ownerDocument: MiniDocument | null;
  children: MiniNode[] = [];
  childNodes: MiniNode[];
  parentNode: MiniNode | null = null;
  attributes = new Map<string, string>();
  style = { setProperty: () => {}, removeProperty: () => {} };
  dataset: Record<string, string> = {};
  className = '';
  classList = { add: () => {}, remove: () => {}, contains: () => false, toggle: () => {} };
  _textContent = '';
  value = '';
  checked = false;
  disabled = false;
  clientWidth = 800;
  clientHeight = 600;

  constructor(tagName = 'div', ownerDocument: MiniDocument | null = null) {
    super();
    this.nodeType = tagName === '#text' ? 3 : tagName === '#comment' ? 8 : 1;
    this.tagName = tagName.toUpperCase();
    this.nodeName = this.tagName;
    this.ownerDocument = ownerDocument;
    this.childNodes = this.children;
  }
  get length() { return this.children.length; }
  get options() { return this.children; }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get nextSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.children.indexOf(this);
    return idx >= 0 ? this.parentNode.children[idx + 1] || null : null;
  }
  get previousSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.children.indexOf(this);
    return idx > 0 ? this.parentNode.children[idx - 1] || null : null;
  }
  get textContent() { return this._textContent; }
  set textContent(v: string) {
    this._textContent = String(v ?? '');
    this.children = [];
    this.childNodes = this.children;
  }
  get nodeValue() { return this._textContent; }
  set nodeValue(v: string) { this._textContent = String(v ?? ''); }
  appendChild(child: MiniNode) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  insertBefore(newNode: MiniNode, refNode: MiniNode | null) {
    if (!refNode) return this.appendChild(newNode);
    if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
    const idx = this.children.indexOf(refNode);
    newNode.parentNode = this;
    if (idx === -1) this.children.push(newNode);
    else this.children.splice(idx, 0, newNode);
    return newNode;
  }
  removeChild(child: MiniNode) {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  setAttribute(k: string, v: string) { this.attributes.set(k, String(v)); }
  getAttribute(k: string) { return this.attributes.get(k) ?? null; }
  removeAttribute(k: string) { this.attributes.delete(k); }
  hasAttribute(k: string) { return this.attributes.has(k); }
  contains(node: MiniNode | null): boolean {
    if (node === this) return true;
    return this.children.some(c => c.contains(node));
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0 };
  }
  focus() {}
  blur() {}
  scrollIntoView() {}
  closest() { return null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
}

class MiniIFrame extends MiniNode {}
class MiniSVG extends MiniNode {}

class MiniDocument extends MiniEventTarget {
  nodeType = 9;
  defaultView = globalThis;
  documentElement: MiniNode;
  head: MiniNode;
  body: MiniNode;
  activeElement: MiniNode;

  constructor() {
    super();
    this.documentElement = new MiniNode('html', this);
    this.head = new MiniNode('head', this);
    this.body = new MiniNode('body', this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }
  createElement(tag: string) { return new MiniNode(tag, this); }
  createElementNS(_ns: string, tag: string) { return new MiniSVG(tag, this); }
  createTextNode(txt: string) {
    const n = new MiniNode('#text', this);
    n._textContent = String(txt ?? '');
    return n;
  }
  createComment(txt: string) {
    const n = new MiniNode('#comment', this);
    n._textContent = String(txt ?? '');
    return n;
  }
  getElementById() { return null; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  contains(node: MiniNode | null) { return this.documentElement.contains(node); }
}

function makeDrive(): DiskDrive {
  return {
    id: 'drv-loop-guard',
    name: 'Loop Guard SSD',
    model: 'Loop Guard NVMe 1TB',
    serialNumber: 'SN-LOOP-001',
    firmware: '1.0',
    type: 'NVMe',
    capacityGb: 1000,
    totalSectors: 2048000,
    interface: 'PCIe 4.0 x4 NVMe',
    healthScore: 96,
    temperatureC: 37,
    powerOnHours: 500,
    smartAttributes: [
      {
        id: 5,
        name: 'Reallocated Sector Count',
        current: 100,
        worst: 100,
        threshold: 10,
        raw: '0',
        status: 'good',
        description: '',
      },
    ],
  };
}

function makeTelemetry(): ScanTelemetry {
  return {
    currentBlockIndex: 0,
    totalBlocks: 0,
    currentLba: 0,
    scannedPercentage: 0,
    elapsedSeconds: 0,
    remainingSeconds: 0,
    scanSpeedBlocksPerSec: 0,
    scanSpeedMbPerSec: 0,
    goodCount: 0,
    normalCount: 0,
    slowCount: 0,
    criticalCount: 0,
    badCount: 0,
    status: 'idle',
  };
}

test('SmartAttributeTrendChart and HealthSummaryDashboard mount cleanly with omitted optional props (no Maximum update depth loop)', async () => {
  const g = globalThis as Record<string, unknown>;
  const savedKeys = [
    'IS_REACT_ACT_ENVIRONMENT',
    'document',
    'window',
    'HTMLIFrameElement',
    'SVGElement',
    'Element',
    'HTMLElement',
    'Node',
    'localStorage',
  ] as const;
  const snapshots = new Map<string, unknown>(savedKeys.map(k => [k, g[k]]));
  const hadOwn = new Map<string, boolean>(savedKeys.map(k => [k, Object.prototype.hasOwnProperty.call(g, k)]));
  const origConsoleError = console.error;
  const capturedErrors: string[] = [];

  try {
    const doc = new MiniDocument();
    const storage = new Map<string, string>();
    g.IS_REACT_ACT_ENVIRONMENT = true;
    g.document = doc;
    g.window = globalThis;
    g.HTMLIFrameElement = MiniIFrame;
    g.SVGElement = MiniSVG;
    g.Element = MiniNode;
    g.HTMLElement = MiniNode;
    g.Node = MiniNode;
    g.localStorage = {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, String(v)),
      removeItem: (k: string) => storage.delete(k),
      clear: () => storage.clear(),
    };

    console.error = (...args: unknown[]) => {
      capturedErrors.push(args.map(a => String(a)).join(' '));
    };

    const rootEl = doc.createElement('div');
    doc.body.appendChild(rootEl as unknown as MiniNode);
    const root = createRoot(rootEl as unknown as Element);

    const drive = makeDrive();
    const telemetry = makeTelemetry();

    await React.act(async () => {
      root.render(React.createElement(SmartAttributeTrendChart, { drive, scanRecords: [] }));
    });

    await React.act(async () => {
      root.render(
        React.createElement(HealthSummaryDashboard, {
          drive,
          telemetry,
          calculatedHealth: 96,
          viewMode: 'health_only',
        })
      );
    });

    await React.act(async () => {
      root.render(
        React.createElement(HealthSummaryDashboard, {
          drive,
          telemetry,
          calculatedHealth: 96,
          viewMode: 'smart_only',
        })
      );
    });

    await React.act(async () => {
      root.unmount();
    });

    const maxDepthErrors = capturedErrors.filter(e => e.includes('Maximum update depth'));
    assert.deepEqual(maxDepthErrors, []);
    assert.deepEqual(capturedErrors, []);
  } finally {
    console.error = origConsoleError;
    for (const k of savedKeys) {
      if (hadOwn.get(k)) g[k] = snapshots.get(k);
      else delete g[k];
    }
  }
});

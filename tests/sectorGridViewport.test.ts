import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SectorBlock } from '../src/types';
import {
  ZOOM_SLIDER_MAX,
  buildSubBlockSlices,
  centerIndexToPanRatio,
  clampCenterIndex,
  computeMaxZoom,
  computeMinWindowSize,
  computePanBounds,
  computeViewportWindow,
  computeWindowSize,
  formatZoomFactor,
  panRatioToCenterIndex,
  sliderPositionToZoom,
  zoomToSliderPosition,
} from '../src/utils/sectorGridViewport';
import {
  SectorGridViewportBar,
  SubBlockPrecisionStrip,
} from '../src/components/SectorGridViewportBar';
import { SectorGrid } from '../src/components/SectorGrid';

function makeBlock(id: number, overrides: Partial<SectorBlock> = {}): SectorBlock {
  const startLba = id * 1024;
  return {
    id,
    lba: startLba,
    endLba: startLba + 1023,
    status: 'good',
    responseTimeMs: 4.2,
    ...overrides,
  };
}

test('computeMinWindowSize and computeMaxZoom support tight sub-cluster zoom', () => {
  assert.equal(computeMinWindowSize(0), 0);
  assert.equal(computeMinWindowSize(8), 8);
  assert.equal(computeMinWindowSize(500), 16);

  assert.equal(computeMaxZoom(0), 1);
  assert.equal(computeMaxZoom(1), 1);
  assert.equal(computeMaxZoom(512), 32);
  assert.equal(computeMaxZoom(1000), 63);
  assert.ok(computeMaxZoom(10000) >= 625);
});

test('logarithmic zoom slider round-trips cleanly across range and invalid inputs', () => {
  const maxZoom = 64;
  assert.equal(zoomToSliderPosition(1, maxZoom), 0);
  assert.equal(zoomToSliderPosition(maxZoom, maxZoom), ZOOM_SLIDER_MAX);
  assert.equal(sliderPositionToZoom(0, maxZoom), 1);
  assert.equal(sliderPositionToZoom(ZOOM_SLIDER_MAX, maxZoom), maxZoom);

  // Midpoint of logarithmic scale corresponds to geometric mean sqrt(64) = 8x
  const midPos = zoomToSliderPosition(8, maxZoom);
  assert.equal(midPos, 500);
  assert.equal(sliderPositionToZoom(500, maxZoom), 8);

  // Clamping and non-finite inputs
  assert.equal(zoomToSliderPosition(-5, maxZoom), 0);
  assert.equal(zoomToSliderPosition(9999, maxZoom), ZOOM_SLIDER_MAX);
  assert.equal(zoomToSliderPosition(Number.NaN, maxZoom), 0);
  assert.equal(sliderPositionToZoom(-100, maxZoom), 1);
  assert.equal(sliderPositionToZoom(9999, maxZoom), maxZoom);
  assert.equal(sliderPositionToZoom(Number.NaN, maxZoom), 1);
  assert.equal(zoomToSliderPosition(4, 1), 0);
  assert.equal(sliderPositionToZoom(500, 1), 1);
});

test('pan bounds, clamping, and ratio conversions hold at edges and at 1x', () => {
  const empty = computePanBounds(0, 0);
  assert.equal(empty.canPan, false);

  const full = computePanBounds(200, 200);
  assert.equal(full.canPan, false);
  assert.equal(centerIndexToPanRatio(100, 200, 200), 0);
  assert.equal(panRatioToCenterIndex(0.75, 200, 200), full.minCenter);

  const zoomed = computePanBounds(1000, 100);
  assert.equal(zoomed.canPan, true);
  assert.equal(zoomed.minCenter, 50);
  assert.equal(zoomed.maxCenter, 950);

  assert.equal(clampCenterIndex(-10, 1000, 100), 50);
  assert.equal(clampCenterIndex(1500, 1000, 100), 950);
  assert.equal(clampCenterIndex(500, 1000, 100), 500);

  assert.equal(panRatioToCenterIndex(0, 1000, 100), 50);
  assert.equal(panRatioToCenterIndex(0.5, 1000, 100), 500);
  assert.equal(panRatioToCenterIndex(1, 1000, 100), 950);
  assert.equal(centerIndexToPanRatio(500, 1000, 100), 0.5);
});

test('computeViewportWindow handles empty, 1x, zoomed center, and edge clamping', () => {
  const empty = computeViewportWindow(0, 4, 10);
  assert.equal(empty.visibleCount, 0);
  assert.equal(empty.coveragePct, 0);
  assert.equal(empty.canPan, false);

  const full = computeViewportWindow(500, 1, 250);
  assert.equal(full.windowStartIdx, 0);
  assert.equal(full.windowEndIdx, 499);
  assert.equal(full.visibleCount, 500);
  assert.equal(full.coveragePct, 100);
  assert.equal(full.canPan, false);

  const zoomedStart = computeViewportWindow(1000, 10, 0);
  assert.equal(zoomedStart.windowStartIdx, 0);
  assert.equal(zoomedStart.visibleCount, 100);
  assert.equal(zoomedStart.canPan, true);

  const zoomedEnd = computeViewportWindow(1000, 10, 9999);
  assert.equal(zoomedEnd.windowEndIdx, 999);
  assert.equal(zoomedEnd.windowStartIdx, 900);
  assert.equal(zoomedEnd.visibleCount, 100);

  const minWindow = computeWindowSize(1000, 999, 16);
  assert.equal(minWindow, 16);
  assert.equal(formatZoomFactor(1), '1x');
  assert.equal(formatZoomFactor(2.5), '2.5x');
  assert.equal(formatZoomFactor(16), '16x');
});

test('buildSubBlockSlices covers exact LBA range with zero gaps and detects pinpoints', () => {
  const badBlock = makeBlock(12, {
    lba: 10000,
    endLba: 11023,
    status: 'bad',
    pinpointedLba: 10256,
    pinpointedEndLba: 10271,
  });

  const slices = buildSubBlockSlices(badBlock, 16);
  assert.equal(slices.length, 16);
  assert.equal(slices[0].startLba, 10000);
  assert.equal(slices[15].endLba, 11023);

  let totalSectors = 0;
  for (let i = 0; i < slices.length; i++) {
    const s = slices[i];
    totalSectors += s.sectorCount;
    assert.equal(s.endLba - s.startLba + 1, s.sectorCount);
    if (i > 0) {
      assert.equal(s.startLba, slices[i - 1].endLba + 1);
    }
  }
  assert.equal(totalSectors, 1024);

  const pinpointedSlices = slices.filter((s) => s.intersectsPinpoint);
  assert.ok(pinpointedSlices.length >= 1);
  assert.ok(pinpointedSlices.every((s) => s.estimatedStatus === 'bad'));
  assert.ok(slices.some((s) => !s.intersectsPinpoint && s.estimatedStatus === 'normal'));

  // Tiny single-sector block clamps slice count to 1
  const single = buildSubBlockSlices(makeBlock(1, { lba: 42, endLba: 42, status: 'bad' }), 32);
  assert.equal(single.length, 1);
  assert.equal(single[0].startLba, 42);
  assert.equal(single[0].endLba, 42);
  assert.equal(single[0].sectorCount, 1);
});

test('SSR smoke test renders SectorGridViewportBar, SubBlockPrecisionStrip, and SectorGrid', () => {
  const barHtml = renderToStaticMarkup(
    React.createElement(SectorGridViewportBar, {
      totalBlocks: 1000,
      zoomLevel: 8,
      maxZoom: 63,
      viewCenterIndex: 420,
      windowStartIdx: 358,
      windowEndIdx: 482,
      windowSize: 125,
      visibleCount: 125,
      visibleBadCount: 4,
      followScanHead: false,
      hasSelectedOrInspectedBlock: true,
      showSubBlockStrip: false,
      locale: 'en',
      onZoomChange: () => {},
      onZoomStep: () => {},
      onCenterIndexChange: () => {},
      onPan: () => {},
      onToggleFollowScanHead: () => {},
      onToggleSubBlockStrip: () => {},
    })
  );
  assert.match(barHtml, /aria-label="Zoom level slider"/);
  assert.match(barHtml, /aria-label="Pan position slider"/);
  assert.match(barHtml, /8x/);
  assert.match(barHtml, /4 bad in view/);
  assert.match(barHtml, /Reset 1x/);

  const badBlock = makeBlock(42, {
    status: 'bad',
    errorCode: 'UNC',
    pinpointedLba: 42 * 1024 + 128,
    pinpointedEndLba: 42 * 1024 + 143,
  });

  const stripHtml = renderToStaticMarkup(
    React.createElement(SubBlockPrecisionStrip, {
      block: badBlock,
      sliceCount: 16,
      locale: 'en',
      onChangeSliceCount: () => {},
      onClose: () => {},
      onOpenHexInspector: () => {},
      onTraceLbaFile: () => {},
      onCloneLbaRange: () => {},
      onOpenRemapForBlock: () => {},
    })
  );
  assert.match(stripHtml, /Sub-Block Inspector/);
  assert.match(stripHtml, /Overlaps pinpointed defect/);
  assert.match(stripHtml, /Hex/);
  assert.match(stripHtml, /Repair/);

  const emptyGridHtml = renderToStaticMarkup(
    React.createElement(SectorGrid, {
      blocks: [],
      activeBlockIndex: -1,
      locale: 'en',
    })
  );
  assert.match(emptyGridHtml, /No blocks loaded/);

  const blocks = Array.from({ length: 120 }, (_, idx) =>
    makeBlock(idx, idx >= 40 && idx <= 44 ? { status: 'bad', errorCode: 'UNC', responseTimeMs: -1 } : {})
  );
  const gridHtml = renderToStaticMarkup(
    React.createElement(SectorGrid, {
      blocks,
      activeBlockIndex: 60,
      selectedBlock: blocks[42],
      locale: 'ko',
    })
  );
  assert.match(gridHtml, /확대 배율 슬라이더/);
  assert.match(gridHtml, /영역 이동 슬라이더/);
  assert.match(gridHtml, /배드섹터 결함 영역/);
});

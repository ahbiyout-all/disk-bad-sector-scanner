/**
 * @file wizardDeletedPresets.test.ts
 * @brief Unit tests for plain-language deleted file recovery presets and state matching.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  DELETED_FILE_PRESETS,
  matchDeletedFilePreset
} from '../src/utils/wizardDeletedPresets';
import {
  matchesCategoryFilter,
  resolveScanDepthProfile
} from '../src/utils/recovery/recoveryMediaIo';

describe('wizardDeletedPresets', () => {
  it('defines distinct everyday presets with bilingual copy and valid depth profiles', () => {
    assert.ok(DELETED_FILE_PRESETS.length >= 6);
    const seenIds = new Set<string>();
    for (const preset of DELETED_FILE_PRESETS) {
      assert.ok(!seenIds.has(preset.id), `duplicate preset id ${preset.id}`);
      seenIds.add(preset.id);
      assert.ok(preset.titleKo.trim().length > 0);
      assert.ok(preset.titleEn.trim().length > 0);
      assert.ok(preset.descKo.trim().length > 0);
      assert.ok(preset.descEn.trim().length > 0);
      assert.ok(preset.summaryKo.trim().length > 0);
      assert.ok(preset.summaryEn.trim().length > 0);

      const profile = resolveScanDepthProfile(preset.scanDepth, preset.scanDepthOverrides);
      assert.equal(profile.depth, preset.scanDepth);
      assert.ok(matchesCategoryFilter('photos', preset.fileFilterType) || preset.fileFilterType !== 'all');
    }
  });

  it('round-trips every preset via matchDeletedFilePreset and detects custom deviations', () => {
    for (const preset of DELETED_FILE_PRESETS) {
      const matched = matchDeletedFilePreset({
        fileFilterType: preset.fileFilterType,
        scanDepth: preset.scanDepth,
        includeJournalAndCarving: preset.includeJournalAndCarving,
        preserveFolderStructure: preset.preserveFolderStructure,
        scanDepthOverrides: preset.scanDepthOverrides
      });
      assert.equal(matched, preset.id);
    }

    // Default wizard values match the recommended balanced preset
    assert.equal(
      matchDeletedFilePreset({
        fileFilterType: 'all',
        scanDepth: 'deep',
        includeJournalAndCarving: true,
        preserveFolderStructure: true,
        scanDepthOverrides: {}
      }),
      'balanced_all'
    );

    // Explicitly passing the base deep carve window still matches balanced_all
    assert.equal(
      matchDeletedFilePreset({
        fileFilterType: 'all',
        scanDepth: 'deep',
        includeJournalAndCarving: true,
        preserveFolderStructure: true,
        scanDepthOverrides: { carveMaxBytes: 32 * 1024 * 1024 }
      }),
      'balanced_all'
    );

    // Deviating from preset options cleanly yields null (custom settings)
    assert.equal(
      matchDeletedFilePreset({
        fileFilterType: 'archives',
        scanDepth: 'deep',
        includeJournalAndCarving: true,
        preserveFolderStructure: true,
        scanDepthOverrides: {}
      }),
      null
    );

    assert.equal(
      matchDeletedFilePreset({
        fileFilterType: 'all',
        scanDepth: 'deep',
        includeJournalAndCarving: true,
        preserveFolderStructure: false,
        scanDepthOverrides: {}
      }),
      null
    );
  });
});

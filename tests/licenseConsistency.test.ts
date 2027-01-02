import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PROJECT_INFO } from '../src/config/projectInfo';
import { AboutModal } from '../src/components/AboutModal';

const rootDir = path.resolve(import.meta.dirname, '..');

test('License Consistency: root LICENSE, docs/LICENSE_EN.md, and docs/LICENSE_KR.md stay complete and aligned', () => {
  const rootLicense = fs.readFileSync(path.join(rootDir, 'LICENSE'), 'utf8');
  const enDoc = fs.readFileSync(path.join(rootDir, 'docs', 'LICENSE_EN.md'), 'utf8');
  const krDoc = fs.readFileSync(path.join(rootDir, 'docs', 'LICENSE_KR.md'), 'utf8');

  for (const doc of [rootLicense, enDoc]) {
    assert.match(doc, /Apache License/);
    assert.match(doc, /Version 2\.0, January 2004/);
    for (let sec = 1; sec <= 9; sec += 1) {
      assert.ok(doc.includes(`\n${sec}. `), `Expected Section ${sec} in English license text`);
    }
    assert.match(doc, /END OF TERMS AND CONDITIONS/);
    assert.match(doc, /Copyright 2026-2027 AhBiYout/);
  }

  assert.match(krDoc, /아파치 라이선스/);
  assert.match(krDoc, /제1조 내지 제9조/);
  for (let sec = 1; sec <= 9; sec += 1) {
    assert.ok(krDoc.includes(`\n${sec}. `), `Expected Korean Section ${sec} in docs/LICENSE_KR.md`);
  }
  assert.match(krDoc, /\(d\)/);
  assert.match(krDoc, /5\. 기여물의 제출/);
  assert.match(krDoc, /6\. 상표권/);
  assert.match(krDoc, /7\. 보증의 부인/);
  assert.match(krDoc, /8\. 책임의 제한/);
  assert.match(krDoc, /9\. 보증 또는 추가 책임의 수락/);
  assert.match(krDoc, /Copyright 2026-2027 AhBiYout/);
});

test('License Consistency: package.json, Cargo manifests, setup.iss, and README declare Apache-2.0', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
    license?: string;
  };
  assert.equal(pkg.license, 'Apache-2.0');

  for (const rel of [
    'src-tauri/Cargo.toml',
    'src/native/rust/Cargo.toml',
    'src/native/winpe-lite/Cargo.toml'
  ]) {
    const cargo = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    assert.match(cargo, /license\s*=\s*"Apache-2\.0"/, `Expected Apache-2.0 in ${rel}`);
  }

  const iss = fs.readFileSync(path.join(rootDir, 'setup.iss'), 'utf8');
  assert.match(iss, /SPDX-License-Identifier:\s*Apache-2\.0/);
  const licenseFileMatch = iss.match(/LicenseFile=([^\r\n]+)/);
  assert.ok(licenseFileMatch, 'Expected LicenseFile directive in setup.iss');
  const resolvedLicensePath = path.join(rootDir, licenseFileMatch[1].replace(/\\/g, '/'));
  assert.ok(fs.existsSync(resolvedLicensePath), `Missing installer LicenseFile: ${resolvedLicensePath}`);

  const readme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf8');
  assert.match(readme, /\[Apache License, Version 2\.0\]\(LICENSE\)/);
  assert.match(readme, /docs\/LICENSE_KR\.md/);
});

test('License Consistency: PROJECT_INFO and AboutModal render clean Apache-2.0 notices without inaccurate wording', () => {
  assert.equal(PROJECT_INFO.license.spdx, 'Apache-2.0');
  assert.match(PROJECT_INFO.license.copyright, /2026-2027 AhBiYout/);

  const html = renderToStaticMarkup(
    React.createElement(AboutModal, {
      isOpen: true,
      onClose: () => {},
      onCheckUpdates: () => {}
    })
  );

  assert.match(html, /라이선스 및 법적 고지 \(Apache-2\.0\)/);
  assert.match(html, /오픈소스 라이선스 \(Apache-2\.0\)/);
  assert.match(html, /서드파티 오픈소스 고지/);
  assert.match(html, /AS IS/);
  assert.doesNotMatch(html, /정품 오픈소스/);
  assert.doesNotMatch(html, /상용 툴\(CrystalDiskInfo/);
});

test('License Hygiene: no personal email addresses exist in license or UI attribution files', () => {
  const emailRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
  for (const rel of [
    'LICENSE',
    'docs/LICENSE_EN.md',
    'docs/LICENSE_KR.md',
    'README.md',
    'package.json',
    'src/config/projectInfo.ts',
    'src/components/AboutModal.tsx'
  ]) {
    const content = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    assert.equal(emailRegex.test(content), false, `Unexpected email-like string found in ${rel}`);
  }
});

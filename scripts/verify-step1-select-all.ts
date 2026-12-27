import assert from 'node:assert/strict';
import {
  ALL_DIRECTORY_SOURCES,
  ONLINEGOV_PAGE_DEFAULTS,
  VIETNAM_63_PROVINCE_MST_PREFIXES,
  formatTv247RegionDisplayName,
} from '../src/config/directory-scraper-ui';
import { buildIsolatedTurboCombos } from '../src/services/turbo-engine.service';

async function main() {
  console.log('=== 1. TV247 Region Label Display Formatter ===');
  assert.equal(
    formatTv247RegionDisplayName('Miền NamTWTP. Hồ Chí Minh6317 DN'),
    'Miền Nam - TP. Hồ Chí Minh (6.317 DN)'
  );
  assert.equal(
    formatTv247RegionDisplayName('Miền TrungĐắk Lắk484 DN'),
    'Miền Trung - Đắk Lắk (484 DN)'
  );
  assert.equal(
    formatTv247RegionDisplayName('Miền BắcNinh Bình704 DN'),
    'Miền Bắc - Ninh Bình (704 DN)'
  );
  assert.equal(formatTv247RegionDisplayName('TP. Hồ Chí Minh'), 'TP. Hồ Chí Minh');

  console.log('=== 2. Vietnam 63 Province MST Prefixes ===');
  assert.equal(VIETNAM_63_PROVINCE_MST_PREFIXES.length, 63);
  const uniquePrefixes = new Set(VIETNAM_63_PROVINCE_MST_PREFIXES.map((m) => m.prefix));
  assert.equal(uniquePrefixes.size, 63, 'All 63 MST prefixes must be unique');
  for (const m of VIETNAM_63_PROVINCE_MST_PREFIXES) {
    assert.match(m.prefix, /^\d{2}$/);
    assert.ok(m.name.length > 0);
  }

  console.log('=== 3. Master Select All Queue Builder & Deduplication ===');
  const built = buildIsolatedTurboCombos({
    mode: 'FULL_PIPELINE',
    sources: [...ALL_DIRECTORY_SOURCES],
    tvvnFindexAutoSweep: true,
    tvvnIncludePsearchEmail: true,
    onlineGovMode: 'INDEX_TIMKIEM_ALL',
    onlineGovSweepAll: true,
    onlineGovStartPage: 1,
    onlineGovEndPage: ONLINEGOV_PAGE_DEFAULTS.fullCatalogFallbackMaxPage,
    cddnScanSitemap: true,
    // Intentionally include duplicates + individual TVVN_FINDEX_* overlapping with auto-sweep
    regionCodes: [
      'ho-chi-minh',
      'ho-chi-minh',
      'ha-noi',
      'CDDN_REGION_ho-chi-minh',
      'CDDN_REGION_ho-chi-minh',
    ],
    categoryCodes: [
      'xay-dung',
      'xay-dung',
      'TVVN_FINDEX_1001',
      'TVVN_FINDEX_1002',
      'CDDN_CAT_cong-nghe',
    ],
  });

  assert.equal(built.selectedSources.length, 4);
  for (const src of ALL_DIRECTORY_SOURCES) {
    assert.ok(built.selectedSources.includes(src), `Missing source: ${src}`);
  }

  // Zero duplicate combo keys
  const seenKeys = new Set<string>();
  for (const c of built.combos) {
    const key = [
      c.source,
      c.directUrl || '',
      c.onlineGovMode || '',
      c.onlineGovKeySearch || '',
      c.provinceSlug || '',
      c.categorySlug || '',
      c.tvvnFindexAutoSweep ? '1' : '0',
    ].join('|');
    assert.equal(seenKeys.has(key), false, `Duplicate combo detected: ${key}`);
    seenKeys.add(key);
  }

  // When tvvnFindexAutoSweep is true, NO individual TVVN_FINDEX_* combo should exist
  const redundantFindex = built.combos.filter(
    (c) => c.source === 'TRANGVANGVIETNAM' && c.categorySlug?.startsWith('TVVN_FINDEX_')
  );
  assert.equal(redundantFindex.length, 0, 'Auto sweep must suppress duplicate individual /findex combos');

  // Must include TVVN auto-sweep and psearch-email exactly once each
  assert.equal(
    built.combos.filter((c) => c.source === 'TRANGVANGVIETNAM' && c.tvvnFindexAutoSweep).length,
    1
  );
  assert.equal(
    built.combos.filter(
      (c) => c.source === 'TRANGVANGVIETNAM' && c.categorySlug === 'TVVN_CAT_psearch-email'
    ).length,
    1
  );

  // ONLINEGOV combo must carry onlineGovSweepAll: true and 1 -> 2800
  const ogovCombos = built.combos.filter((c) => c.source === 'ONLINEGOV');
  assert.equal(ogovCombos.length, 1);
  assert.equal(ogovCombos[0].onlineGovSweepAll, true);
  assert.equal(ogovCombos[0].onlineGovStartPage, 1);
  assert.equal(ogovCombos[0].onlineGovEndPage, 2800);

  // TV247 should have exactly 2 unique combos (ho-chi-minh x xay-dung, ha-noi x xay-dung)
  const tv247Combos = built.combos.filter((c) => c.source === 'TRANGVANG247');
  assert.equal(tv247Combos.length, 2);

  console.log(`Built ${built.combos.length} unique combos across 4 sources with ZERO duplicates.`);
  console.log('ALL STEP 1 SELECT-ALL & DEDUP ASSERTIONS PASSED.');
}

main().catch((err) => {
  console.error('STEP 1 VERIFICATION FAILED:', err);
  process.exit(1);
});
